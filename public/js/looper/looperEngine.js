// Metronome, transport and recording. Everything is scheduled against the
// AudioContext clock, so timing holds up however busy the main thread gets.
import { FADE_SECONDS, applyFade, beatDuration, framesForBeats, nearestBeat } from './audioUtils.js'

const LOOKAHEAD = 0.25
const TICK_MS = 40
const START_DELAY = 0.1
const MIN_OVERDUB_SECONDS = 0.1
const CAPTURE_TIMEOUT_MS = 2000
const LATENCY_SAMPLES = 50

function newId() {
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`
}

function makeBuffer(samples, sampleRate) {
  const buffer = new AudioBuffer({ length: Math.max(1, samples.length), numberOfChannels: 1, sampleRate })
  buffer.copyToChannel(samples, 0)
  return buffer
}

function makeClick(sampleRate, frequency) {
  const frames = Math.round(sampleRate * 0.03)
  const samples = new Float32Array(frames)
  for (let i = 0; i < frames; i++) {
    samples[i] = Math.sin(2 * Math.PI * frequency * i / sampleRate) * (1 - i / frames) ** 2 * 0.7
  }
  return makeBuffer(samples, sampleRate)
}

// Holds incoming mic audio by frame number. Frames never received read as silence.
class CaptureBuffer {
  constructor() {
    this.keepFrom = null
    this.chunks = []
    this.latestFrame = 0
    this.waiters = []
  }

  begin(frame) {
    this.keepFrom = frame
    this.chunks = []
  }

  end() {
    this.keepFrom = null
    this.chunks = []
  }

  add(frame, samples) {
    const endFrame = frame + samples.length
    this.latestFrame = Math.max(this.latestFrame, endFrame)
    if (this.keepFrom !== null && endFrame > this.keepFrom) this.chunks.push({ frame, samples })
    this.waiters = this.waiters.filter(waiter => {
      if (this.latestFrame < waiter.frame) return true
      clearTimeout(waiter.timeout)
      waiter.resolve()
      return false
    })
  }

  read(fromFrame, toFrame) {
    const out = new Float32Array(Math.max(0, toFrame - fromFrame))
    const lowest = Math.max(fromFrame, this.keepFrom === null ? fromFrame : this.keepFrom)
    for (const { frame, samples } of this.chunks) {
      const start = Math.max(frame, lowest)
      const stop = Math.min(frame + samples.length, toFrame)
      if (stop > start) out.set(samples.subarray(start - frame, stop - frame), start - fromFrame)
    }
    return out
  }

  dropBefore(frame) {
    this.chunks = this.chunks.filter(chunk => chunk.frame + chunk.samples.length > frame)
  }

  until(frame) {
    if (this.latestFrame >= frame) return Promise.resolve()
    return new Promise(resolve => {
      const waiter = { frame, resolve }
      waiter.timeout = setTimeout(() => {
        this.waiters = this.waiters.filter(other => other !== waiter)
        resolve()
      }, CAPTURE_TIMEOUT_MS)
      this.waiters.push(waiter)
    })
  }

  flushWaiters() {
    for (const waiter of this.waiters) {
      clearTimeout(waiter.timeout)
      waiter.resolve()
    }
    this.waiters = []
  }
}

export class LooperEngine {
  constructor({ onLayer, onTransportEnd, overdubOnce = false, delayMs = null, latencyNudgeMs = 0 }) {
    this.onLayer = onLayer
    this.onTransportEnd = onTransportEnd
    this.overdubOnce = overdubOnce // stop overdubs by themselves at the end of the loop
    this.delayMs = delayMs
    this.latencyNudgeMs = latencyNudgeMs
    this.ctx = null
    this.tempo = 120
    this.beatsPerMeasure = 4
    this.clickEnabled = true
    this.capture = new CaptureBuffer()
    this.buffers = new Map()
    this.loopLayers = new Map()
    this.sources = new Set()
    this.transport = null
    this.take = null
    this.overdub = null
    this.pendingPasses = 0
    this.latencySamples = []
    this.micStream = null
    this.micNode = null
  }

  setMeter(tempo, beatsPerMeasure) {
    this.tempo = tempo
    this.beatsPerMeasure = beatsPerMeasure
  }

  // Must be first reached from a tap: browsers keep audio silent until then.
  async init() {
    if (!this.ctx) {
      this.ctx = new AudioContext({ latencyHint: 'interactive' })
      this.master = this.ctx.createGain()
      this.master.connect(this.ctx.destination)
      this.clickBus = this.ctx.createGain()
      this.clickBus.gain.value = this.clickEnabled ? 1 : 0
      this.clickBus.connect(this.master)
      this.clickHigh = makeClick(this.ctx.sampleRate, 1500)
      this.clickLow = makeClick(this.ctx.sampleRate, 1000)
    }
    if (this.ctx.state !== 'running') await this.ctx.resume()
  }

  async ensureMic() {
    await this.init()
    if (this.micStream && this.micStream.active) return
    // Browser voice processing would gate and smear music, so turn it all off.
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
    })
    if (!this.workletLoaded) {
      await this.ctx.audioWorklet.addModule(new URL('./captureWorklet.js', import.meta.url))
      this.workletLoaded = true
    }
    this.micStream = stream
    this.micSource = this.ctx.createMediaStreamSource(stream)
    this.micNode = new AudioWorkletNode(this.ctx, 'looper-capture', { numberOfOutputs: 1 })
    this.micNode.port.onmessage = ({ data }) => this.capture.add(data.frame, data.samples)
    this.micSource.connect(this.micNode)
    // Silent route to the output keeps the browser pulling audio through the worklet.
    const silent = this.ctx.createGain()
    silent.gain.value = 0
    this.micNode.connect(silent).connect(this.ctx.destination)
  }

  releaseMic() {
    if (this.micStream) this.micStream.getTracks().forEach(track => track.stop())
    if (this.micSource) this.micSource.disconnect()
    if (this.micNode) this.micNode.disconnect()
    this.micStream = this.micSource = this.micNode = null
  }

  destroy() {
    if (this.overdub) this.stopOverdub()
    this.take = null
    this._stopTransport()
    this.capture.flushWaiters()
    this.releaseMic()
    if (this.ctx) this.ctx.close().catch(() => {})
    this.ctx = null
  }

  get sampleRate() {
    return this.ctx.sampleRate
  }

  // The browser's figure jitters by several milliseconds between reads, so use
  // the median of the last couple of seconds.
  outputLatency() {
    if (this.latencySamples.length === 0) return this._readOutputLatency()
    const sorted = [...this.latencySamples].sort((a, b) => a - b)
    return sorted[sorted.length >> 1]
  }

  _readOutputLatency() {
    return (this.ctx.baseLatency || 0) + (this.ctx.outputLatency || 0)
  }

  autoLatencyMs() {
    if (!this.ctx) return 0
    const track = this.micStream && this.micStream.getAudioTracks()[0]
    const input = track && track.getSettings ? track.getSettings().latency || 0 : 0
    return (this.outputLatency() + input) * 1000
  }

  // How far behind the click a player's sound arrives: heard through the
  // output, then played back in through the mic. Browsers guess low on many
  // phones, so a delay found by the timing check is used instead when there is one.
  roundTripLatency() {
    if (this.delayMs !== null) return this.delayMs / 1000
    return Math.max(0, (this.autoLatencyMs() + this.latencyNudgeMs) / 1000)
  }

  setClickEnabled(enabled) {
    this.clickEnabled = enabled
    if (!this.ctx) return
    const countingIn = this.phase === 'countin'
    if (!countingIn) this.clickBus.gain.setValueAtTime(enabled ? 1 : 0, this.ctx.currentTime)
    else if (this.take) this._applyClickAt(this.take.startTime)
    else if (this.overdub) this._applyClickAt(this.overdub.passStart)
  }

  _applyClickAt(time) {
    this.clickBus.gain.cancelScheduledValues(this.ctx.currentTime)
    this.clickBus.gain.setValueAtTime(1, this.ctx.currentTime)
    this.clickBus.gain.setValueAtTime(this.clickEnabled ? 1 : 0, time)
  }

  // ----- Layers ------------------------------------------------------
  setLayer(loopId, layerId, samples, sampleRate) {
    this.buffers.set(layerId, makeBuffer(samples, sampleRate))
    const ids = this.loopLayers.get(loopId) || []
    if (!ids.includes(layerId)) ids.push(layerId)
    this.loopLayers.set(loopId, ids)
  }

  // Layers are never changed in place, so a copy can share the same audio.
  copyLayer(fromLayerId, loopId, layerId) {
    const buffer = this.buffers.get(fromLayerId)
    if (!buffer) return
    this.buffers.set(layerId, buffer)
    this.loopLayers.set(loopId, [...(this.loopLayers.get(loopId) || []), layerId])
  }

  layerBuffers(loopId) {
    return (this.loopLayers.get(loopId) || []).map(id => this.buffers.get(id)).filter(Boolean)
  }

  removeLayer(loopId, layerId) {
    for (const source of [...this.sources]) {
      if (source.layerId !== layerId) continue
      try { source.node.stop() } catch { /* never started */ }
      this.sources.delete(source)
    }
    this.buffers.delete(layerId)
    const ids = this.loopLayers.get(loopId) || []
    this.loopLayers.set(loopId, ids.filter(id => id !== layerId))
  }

  // ----- State -------------------------------------------------------
  get heardTime() {
    return this.ctx.currentTime - this.outputLatency()
  }

  get phase() {
    if (!this.ctx) return 'idle'
    if (this.take) return this.heardTime < this.take.startTime ? 'countin' : 'recording'
    if (this.overdub) return this.heardTime < this.overdub.startedAt ? 'countin' : 'overdub'
    return this.transport ? 'playing' : 'idle'
  }

  // Where the listener is right now, for drawing the playhead and counters.
  position() {
    if (!this.ctx || !this.transport) return null
    const heard = this.heardTime
    const beat = beatDuration(this.tempo)
    if (this.take && heard >= this.take.startTime) {
      return { recording: true, beats: (heard - this.take.startTime) / beat }
    }
    const cycle = this.transport.cycles.find(c => heard >= c.start && heard < c.end)
      || (heard < this.transport.t0 ? this.transport.cycles[0] : null)
    if (!cycle) return null
    return {
      loopId: cycle.item.loopId,
      intro: cycle.intro,
      item: cycle.item,
      beats: Math.max(0, (heard - cycle.start) / beat),
      totalBeats: cycle.item.beats,
    }
  }

  // ----- Transport ---------------------------------------------------
  _startTransport({ intro = [], items, repeat, t0, onEnd = null }) {
    this._clearTransport()
    this.transport = { intro: [...intro], items, repeat, t0, cursor: 0, index: 0, cycles: [], done: false, onEnd }
    this.timer = setInterval(() => this._tick(), TICK_MS)
    this._tick()
  }

  _clearTransport() {
    clearInterval(this.timer)
    this.timer = null
    for (const source of this.sources) {
      try { source.node.stop() } catch { /* never started */ }
    }
    this.sources.clear()
    this.transport = null
  }

  _stopTransport() {
    this._clearTransport()
    if (this.ctx) this.clickBus.gain.cancelScheduledValues(this.ctx.currentTime)
    if (this.ctx) this.clickBus.gain.setValueAtTime(this.clickEnabled ? 1 : 0, this.ctx.currentTime)
  }

  _nextItem() {
    const tr = this.transport
    if (tr.intro.length > 0) return { item: tr.intro.shift(), intro: true }
    if (tr.repeat) return { item: tr.items[tr.index++ % tr.items.length], intro: false }
    if (tr.index < tr.items.length) return { item: tr.items[tr.index++], intro: false }
    return null
  }

  _tick() {
    const tr = this.transport
    if (!tr) return
    this.latencySamples.push(this._readOutputLatency())
    if (this.latencySamples.length > LATENCY_SAMPLES) this.latencySamples.shift()
    const now = this.ctx.currentTime
    const horizon = now + LOOKAHEAD
    const beat = beatDuration(this.tempo)
    this._advanceOverdub(horizon)
    while (!tr.done) {
      const start = tr.t0 + tr.cursor * beat
      if (start >= horizon) break
      const next = this._nextItem()
      if (!next) {
        tr.done = true
        break
      }
      this._scheduleCycle(next, start)
      tr.cursor += next.item.beats
    }
    tr.cycles = tr.cycles.filter(c => c.end >= this.heardTime - 0.05)
    if (tr.done && tr.cycles.length === 0) {
      const onEnd = tr.onEnd
      this._stopTransport()
      if (onEnd) onEnd()
    }
  }

  _scheduleCycle({ item, intro }, start) {
    const now = this.ctx.currentTime
    const beat = beatDuration(this.tempo)
    const cycle = { item, intro, start, end: start + item.beats * beat }
    this.transport.cycles.push(cycle)
    for (let i = 0; i < item.beats; i++) {
      const at = start + i * beat
      if (at >= now) this._click(at, i % this.beatsPerMeasure === 0)
    }
    if (cycle.end <= now || !item.loopId) return
    for (const layerId of this.loopLayers.get(item.loopId) || []) {
      this._playInCycle(layerId, cycle, Math.max(start, now + 0.01))
    }
  }

  _click(at, accent) {
    const node = this.ctx.createBufferSource()
    node.buffer = accent ? this.clickHigh : this.clickLow
    node.connect(this.clickBus)
    this._track(node, null)
    node.start(at)
  }

  _playInCycle(layerId, cycle, at) {
    const buffer = this.buffers.get(layerId)
    if (!buffer || at >= cycle.end) return
    const node = this.ctx.createBufferSource()
    node.buffer = buffer
    this._track(node, layerId)
    node.start(at, Math.max(0, at - cycle.start))
    if (buffer.duration <= cycle.end - cycle.start + 0.001) {
      node.connect(this.master)
      return
    }
    // The loop has been trimmed shorter than this layer, so end it with the loop.
    const gain = this.ctx.createGain()
    gain.gain.setValueAtTime(1, Math.max(at, cycle.end - FADE_SECONDS))
    gain.gain.linearRampToValueAtTime(0, cycle.end)
    node.connect(gain).connect(this.master)
    node.stop(cycle.end)
  }

  _track(node, layerId) {
    const source = { node, layerId }
    this.sources.add(source)
    node.onended = () => this.sources.delete(source)
  }

  // Bring a just-added layer into cycles that are already scheduled or sounding.
  _playLive(loopId, layerId, at) {
    if (!this.transport) return
    for (const cycle of this.transport.cycles) {
      if (cycle.item.loopId === loopId && cycle.end > at) {
        this._playInCycle(layerId, cycle, Math.max(cycle.start, at))
      }
    }
  }

  // Plays the metronome on its own, or a loop on repeat.
  play(loopId, beats) {
    const items = loopId && beats ? [{ loopId, beats }] : [{ loopId: null, beats: this.beatsPerMeasure }]
    this._startTransport({ items, repeat: true, t0: this.ctx.currentTime + START_DELAY })
  }

  playSong(items) {
    this._startTransport({
      items,
      repeat: false,
      t0: this.ctx.currentTime + START_DELAY,
      onEnd: () => this.onTransportEnd && this.onTransportEnd(),
    })
  }

  stop() {
    if (this.overdub) this.stopOverdub()
    this.take = null
    this._stopTransport()
    this._releaseCaptureIfIdle()
  }

  // ----- First take --------------------------------------------------
  // One measure of count-in, then record until stopTake.
  startTake(loopId) {
    const measure = { loopId: null, beats: this.beatsPerMeasure }
    const t0 = this.ctx.currentTime + START_DELAY
    const startTime = t0 + this.beatsPerMeasure * beatDuration(this.tempo)
    this.take = { loopId, startTime }
    this.capture.begin(Math.floor(startTime * this.sampleRate))
    this._startTransport({ intro: [measure], items: [measure], repeat: true, t0 })
    this._applyClickAt(startTime)
  }

  cancelTake() {
    this.take = null
    this._stopTransport()
    this._releaseCaptureIfIdle()
  }

  // Cuts the take to the nearest beat and starts looping it without a gap.
  // Returns the loop's length in beats.
  stopTake() {
    const { loopId, startTime } = this.take
    const latency = this.roundTripLatency()
    const beat = beatDuration(this.tempo)
    const beats = nearestBeat(this.heardTime - startTime, this.tempo)
    const loopStart = startTime + beats * beat
    this.take = null
    this._closePass({
      loopId,
      beats,
      passStart: startTime,
      passEnd: loopStart,
      latency,
      preview: true,
      fadeInAt: 0,
      fadeOut: true,
    })
    this._startTransport({ items: [{ loopId, beats }], repeat: true, t0: loopStart })
    return beats
  }

  // ----- Overdub -----------------------------------------------------
  // While the loop plays, recording starts straight away. From a stop it
  // counts in one measure first, then plays the loop from the top.
  startOverdub(loopId, beats) {
    const beat = beatDuration(this.tempo)
    const position = this.transport && this.transport.cycles.find(c => {
      const now = this.ctx.currentTime
      return c.item.loopId === loopId && now >= c.start && now < c.end
    })
    if (position) {
      const startedAt = this.ctx.currentTime
      this.capture.begin(Math.floor(startedAt * this.sampleRate))
      // Pressed just ahead of the top, a single pass means the one coming up,
      // not the sliver that's left of this one.
      const waitForTop = this.overdubOnce && beats > 1 && position.end - startedAt < beat
      const passStart = waitForTop ? position.end : position.start
      this.overdub = {
        loopId, beats, startedAt, latency: null,
        passStart,
        passEnd: passStart + beats * beat,
        fadeInFrom: waitForTop ? null : startedAt,
      }
      return
    }
    const measure = { loopId: null, beats: this.beatsPerMeasure }
    const t0 = this.ctx.currentTime + START_DELAY
    const startTime = t0 + this.beatsPerMeasure * beat
    this.capture.begin(Math.floor(startTime * this.sampleRate))
    this.overdub = {
      loopId, beats, latency: null,
      startedAt: startTime,
      passStart: startTime,
      passEnd: startTime + beats * beat,
      fadeInFrom: null,
    }
    this._startTransport({ intro: [measure], items: [{ loopId, beats }], repeat: true, t0 })
    this._applyClickAt(startTime)
  }

  // Browsers under-report output latency until audio has been running a moment,
  // so it's read when the first pass closes, then held so passes join exactly.
  _settleLatency(od) {
    if (od.latency === null) od.latency = this.roundTripLatency()
  }

  // Each pass around the loop becomes its own layer, so you hear what you just
  // played on the next time round while still recording.
  _advanceOverdub(horizon) {
    const od = this.overdub
    if (!od) return
    while (!od.finished && od.passEnd < horizon) {
      this._settleLatency(od)
      od.finished = this.overdubOnce
      this._closePass({
        loopId: od.loopId,
        beats: od.beats,
        passStart: od.passStart,
        passEnd: od.passEnd,
        latency: od.latency,
        preview: true,
        fadeInAt: od.fadeInFrom,
        fadeOut: od.finished,
      })
      if (od.finished) break
      od.passStart = od.passEnd
      od.passEnd = od.passStart + od.beats * beatDuration(this.tempo)
      od.fadeInFrom = null
    }
    // The last pass is closed a little early. It's over once the player hears the end.
    if (od.finished && this.heardTime >= od.passEnd) this.stopOverdub()
  }

  stopOverdub() {
    const od = this.overdub
    if (!od) return
    this.overdub = null
    if (od.finished) {
      this._releaseCaptureIfIdle()
      return
    }
    this._settleLatency(od)
    const end = Math.min(this.heardTime, od.passEnd)
    const recordedFrom = Math.max(od.passStart, od.startedAt)
    if (end - recordedFrom >= MIN_OVERDUB_SECONDS) {
      this._closePass({
        loopId: od.loopId,
        beats: od.beats,
        passStart: od.passStart,
        passEnd: end,
        latency: od.latency,
        preview: false,
        fadeInAt: od.fadeInFrom,
        fadeOut: true,
      })
    }
    this._releaseCaptureIfIdle()
  }

  // Turns a stretch of the capture into a layer.
  //
  // The tail of a pass isn't in the capture until a latency after the pass
  // ends, but its start must already sound by then. With `preview`, what's been
  // captured so far is playing straight away, then swapped for the complete
  // audio the moment it arrives. The two are identical where they overlap.
  _closePass({ loopId, beats, passStart, passEnd, latency, preview, fadeInAt, fadeOut }) {
    const rate = this.sampleRate
    const loopFrames = framesForBeats(beats, this.tempo, rate)
    const startFrame = Math.round((passStart + latency) * rate)
    const endFrame = Math.min(startFrame + loopFrames, Math.round((passEnd + latency) * rate))
    const layerId = newId()
    const fadeFrames = Math.round(rate * FADE_SECONDS)

    if (preview) {
      this.setLayer(loopId, layerId, this.capture.read(startFrame, startFrame + loopFrames), rate)
      this._playLive(loopId, layerId, this.ctx.currentTime + 0.01)
    }
    this.pendingPasses++
    this.capture.until(endFrame).then(() => {
      const samples = new Float32Array(loopFrames)
      samples.set(this.capture.read(startFrame, endFrame))
      if (fadeInAt !== null) {
        const index = fadeInAt === 0 ? 0 : Math.max(0, Math.round(fadeInAt * rate) - startFrame)
        applyFade(samples, index, fadeFrames, 'in')
      }
      if (fadeOut) applyFade(samples, endFrame - startFrame, fadeFrames, 'out')

      this.capture.dropBefore(endFrame)
      this.pendingPasses--
      this._releaseCaptureIfIdle()

      this._swapLayer(loopId, layerId, samples, rate)
      this.onLayer({ loopId, layerId, samples, sampleRate: rate, beats })
    })
  }

  _swapLayer(loopId, layerId, samples, sampleRate) {
    const live = this.ctx && this.ctx.state !== 'closed'
    const at = live ? this.ctx.currentTime + 0.03 : 0
    for (const source of [...this.sources]) {
      if (source.layerId !== layerId) continue
      try { source.node.stop(at) } catch { /* never started */ }
    }
    this.setLayer(loopId, layerId, samples, sampleRate)
    if (live) this._playLive(loopId, layerId, at)
  }

  _releaseCaptureIfIdle() {
    if (!this.take && !this.overdub && this.pendingPasses === 0) this.capture.end()
  }
}

// Finds how late this device's recordings arrive: either by playing chirps and
// listening for them, or by recording someone counting along with the click.
import { findDelay, makeChirp, steadyDelay } from './audioUtils.js'

const SETTLE_SECONDS = 0.7
const CHIRPS = 8
const CHIRP_GAP = 0.75
const CHIRP_VOLUME = 1

export const MAX_DELAY_MS = 600
export const COUNT_BEATS = 4
const COUNT_BEAT_SECONDS = 0.6
// Shown before the first beat, so a sound that's early can still be seen.
const LEAD_SECONDS = 0.3

function bufferOf(samples, sampleRate) {
  const buffer = new AudioBuffer({ length: samples.length, numberOfChannels: 1, sampleRate })
  buffer.copyToChannel(samples, 0)
  return buffer
}

export class TimingCheck {
  constructor(engine) {
    this.engine = engine
    this.run = 0
    this.sources = new Set()
    this.player = null
    this.count = null
  }

  // Also makes anything still waiting give up and return null.
  stop() {
    this.run++
    this.stopPlaying()
    for (const node of this.sources) node.stop()
    this.sources.clear()
    this.engine.capture.end()
  }

  _play(buffer, at, volume = 1) {
    const { ctx, master } = this.engine
    const node = ctx.createBufferSource()
    const gain = ctx.createGain()
    gain.gain.value = volume
    node.buffer = buffer
    node.connect(gain).connect(master)
    node.onended = () => {
      this.sources.delete(node)
      gain.disconnect()
    }
    this.sources.add(node)
    node.start(at)
  }

  // False if the check was stopped meanwhile.
  async _waitUntil(time, run, onTime) {
    while (run === this.run && this.engine.ctx && this.engine.ctx.currentTime < time) {
      if (onTime) onTime(this.engine.heardTime)
      await new Promise(resolve => setTimeout(resolve, 30))
    }
    return run === this.run && Boolean(this.engine.ctx)
  }

  async _begin() {
    this.stop()
    const { run } = this
    await this.engine.ensureMic()
    return run === this.run && this.engine.ctx ? run : null
  }

  // Resolves to { ms }, with ms null if the chirps weren't clearly heard, or to
  // null if stopped. Both ends are timed on the audio clock, so the answer is
  // the whole trip: out of the speaker and back in through the mic.
  async measure(onProgress) {
    const run = await this._begin()
    if (run === null) return null
    const { ctx, capture, sampleRate } = this.engine
    const chirp = makeChirp(sampleRate)
    const chirpBuffer = bufferOf(chirp, sampleRate)
    const first = Math.round((ctx.currentTime + SETTLE_SECONDS) * sampleRate)
    const gap = Math.round(CHIRP_GAP * sampleRate)
    const listen = Math.round(MAX_DELAY_MS / 1000 * sampleRate) + chirp.length
    capture.begin(first)
    for (let i = 0; i < CHIRPS; i++) this._play(chirpBuffer, (first + i * gap) / sampleRate, CHIRP_VOLUME)

    const found = []
    for (let i = 0; i < CHIRPS; i++) {
      const start = first + i * gap
      onProgress((i + 1) / CHIRPS)
      if (!await this._waitUntil((start + listen) / sampleRate, run)) return null
      await capture.until(start + listen)
      if (run !== this.run) return null
      const frames = findDelay(capture.read(start, start + listen), chirp)
      if (frames !== null) found.push(frames / sampleRate * 1000)
    }
    capture.end()
    return { ms: steadyDelay(found, CHIRPS) }
  }

  // Four clicks to listen to, then four to count along with. Calls onBeat with
  // -4..-1 for the first four and 1..4 for the rest. Resolves to true once
  // there's a recording to line up.
  async recordCount(onBeat) {
    this.count = null
    const run = await this._begin()
    if (run === null) return false
    const { ctx, capture, sampleRate, clickHigh, clickLow } = this.engine
    const t0 = ctx.currentTime + SETTLE_SECONDS
    const start = t0 + COUNT_BEATS * COUNT_BEAT_SECONDS
    const end = start + COUNT_BEATS * COUNT_BEAT_SECONDS
    const fromFrame = Math.round((start - LEAD_SECONDS) * sampleRate)
    const toFrame = Math.round((end + MAX_DELAY_MS / 1000) * sampleRate)
    capture.begin(fromFrame)
    for (let i = 0; i < COUNT_BEATS * 2; i++) {
      this._play(i % COUNT_BEATS === 0 ? clickHigh : clickLow, t0 + i * COUNT_BEAT_SECONDS)
    }
    const finished = await this._waitUntil(toFrame / sampleRate, run, heard => {
      const beat = Math.floor((heard - t0) / COUNT_BEAT_SECONDS)
      if (beat < 0 || beat >= COUNT_BEATS * 2) return
      onBeat(beat < COUNT_BEATS ? beat - COUNT_BEATS : beat - COUNT_BEATS + 1)
    })
    if (!finished) return false
    await capture.until(toFrame)
    if (run !== this.run) return false
    const samples = capture.read(fromFrame, toFrame)
    capture.end()
    let peak = 0
    for (const value of samples) peak = Math.max(peak, Math.abs(value))
    // Phone mics are quiet with their processing off, so bring it up to the click.
    if (peak > 0) for (let i = 0; i < samples.length; i++) samples[i] *= 0.8 / peak
    this.count = { samples, sampleRate, peak }
    return true
  }

  // ----- Lining up the count -----------------------------------------
  get windowSeconds() {
    return LEAD_SECONDS + COUNT_BEATS * COUNT_BEAT_SECONDS
  }

  beatPosition(beat) {
    return (LEAD_SECONDS + beat * COUNT_BEAT_SECONDS) / this.windowSeconds
  }

  // Loudest point in each of `width` columns, with the recording moved earlier by delayMs.
  peaks(width, delayMs) {
    const { samples, sampleRate } = this.count
    const shift = delayMs / 1000 * sampleRate
    const step = this.windowSeconds * sampleRate / width
    return Float32Array.from({ length: width }, (_, x) => {
      let peak = 0
      const stop = Math.min(samples.length, Math.ceil(shift + (x + 1) * step))
      for (let i = Math.floor(shift + x * step); i < stop; i++) peak = Math.max(peak, Math.abs(samples[i]))
      return peak
    })
  }

  get playing() {
    return Boolean(this.player)
  }

  stopPlaying() {
    if (!this.player) return
    this.player.node.stop()
    this.player = null
  }

  // Loops the count against the click. The two are mixed into one buffer, so
  // what you hear together really is together. Calling it again while playing
  // carries on from the same spot with the new delay.
  async playCount(delayMs) {
    const { run } = this
    await this.engine.init()
    if (run !== this.run || !this.count) return
    const { ctx, master, clickHigh, clickLow } = this.engine
    const { samples, sampleRate } = this.count
    const mix = new Float32Array(Math.round(COUNT_BEATS * COUNT_BEAT_SECONDS * sampleRate))
    const from = Math.round((LEAD_SECONDS + delayMs / 1000) * sampleRate)
    for (let i = 0; i < mix.length; i++) mix[i] = (samples[from + i] || 0) * 0.6
    for (let beat = 0; beat < COUNT_BEATS; beat++) {
      const click = (beat === 0 ? clickHigh : clickLow).getChannelData(0)
      const at = Math.round(beat * COUNT_BEAT_SECONDS * sampleRate)
      for (let i = 0; i < click.length && at + i < mix.length; i++) mix[at + i] += click[i] * 0.5
    }
    const at = ctx.currentTime + 0.03
    const startedAt = this.player ? this.player.startedAt : at
    const node = ctx.createBufferSource()
    node.buffer = bufferOf(mix, sampleRate)
    node.loop = true
    node.connect(master)
    if (this.player) this.player.node.stop(at)
    node.start(at, (at - startedAt) % node.buffer.duration)
    this.player = { node, startedAt }
  }
}

// Pure audio helpers for the looper: no DOM or Web Audio, so they run anywhere.

export function beatDuration(tempo) {
  return 60 / tempo
}

// Cut a take to the nearest beat. Never shorter than one beat.
export function nearestBeat(elapsedSeconds, tempo) {
  return Math.max(1, Math.round(elapsedSeconds / beatDuration(tempo)))
}

export function framesForBeats(beats, tempo, sampleRate) {
  return Math.round(beats * beatDuration(tempo) * sampleRate)
}

export function applyFade(samples, index, frames, direction) {
  const start = direction === 'in' ? index : index - frames
  for (let i = 0; i < frames; i++) {
    const pos = start + i
    if (pos < 0 || pos >= samples.length) continue
    samples[pos] *= direction === 'in' ? i / frames : 1 - i / frames
  }
}

// ----- Finding the recording delay -----------------------------------
// A short rising tone: unlike a click, it can be picked out of a noisy room.
export function makeChirp(sampleRate) {
  const seconds = 0.04
  const [low, high] = [1500, 6000]
  return Float32Array.from({ length: Math.round(seconds * sampleRate) }, (_, i) => {
    const t = i / sampleRate
    const fade = Math.sin(Math.PI * t / seconds) ** 2
    return fade * Math.sin(2 * Math.PI * (low * t + (high - low) * t * t / (2 * seconds)))
  })
}

// Where the chirp starts in a recording, in frames, or null if it isn't clearly there.
export function findDelay(recording, chirp) {
  const count = recording.length - chirp.length
  if (count <= 0) return null
  const match = new Float32Array(count)
  let best = 0
  let energy = 0
  for (let lag = 0; lag < count; lag++) {
    let sum = 0
    for (let i = 0; i < chirp.length; i++) sum += recording[lag + i] * chirp[i]
    match[lag] = Math.abs(sum)
    best = Math.max(best, match[lag])
    energy += sum * sum
  }
  if (best === 0 || best < 7 * Math.sqrt(energy / count)) return null
  // An echo can be louder than the sound itself, so take the first strong match.
  let at = match.findIndex(value => value >= best * 0.6)
  const stop = Math.min(count, at + (chirp.length >> 4))
  for (let i = at; i < stop; i++) if (match[i] > match[at]) at = i
  return at
}

// The delay most chirps agree on, or null if they don't.
export function steadyDelay(delaysMs, expected) {
  if (delaysMs.length === 0) return null
  const sorted = [...delaysMs].sort((a, b) => a - b)
  const middle = sorted[sorted.length >> 1]
  const agreeing = sorted.filter(ms => Math.abs(ms - middle) <= 4)
  if (agreeing.length < expected * 0.6) return null
  return Math.round(agreeing.reduce((sum, ms) => sum + ms, 0) / agreeing.length)
}

export const FADE_SECONDS = 0.005

// Trims a layer to the loop's length, or pads it with silence. Takes and
// returns plain samples and leaves the original alone.
export function fitToLength(samples, frames, sampleRate) {
  if (samples.length === frames) return samples
  const out = new Float32Array(frames)
  out.set(samples.subarray(0, frames))
  if (samples.length > frames) applyFade(out, frames, Math.round(FADE_SECONDS * sampleRate), 'out')
  return out
}

function writeString(view, offset, text) {
  for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i))
}

// Mono 24-bit PCM: imports into every DAW and leaves headroom for phone mics.
export function encodeWav(samples, sampleRate) {
  const dataSize = samples.length * 3
  const buffer = new ArrayBuffer(44 + dataSize)
  const view = new DataView(buffer)
  writeString(view, 0, 'RIFF')
  view.setUint32(4, 36 + dataSize, true)
  writeString(view, 8, 'WAVE')
  writeString(view, 12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * 3, true)
  view.setUint16(32, 3, true)
  view.setUint16(34, 24, true)
  writeString(view, 36, 'data')
  view.setUint32(40, dataSize, true)
  const bytes = new Uint8Array(buffer)
  let offset = 44
  for (let i = 0; i < samples.length; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i]))
    const value = Math.round(clamped < 0 ? clamped * 8388608 : clamped * 8388607)
    bytes[offset++] = value & 0xff
    bytes[offset++] = (value >> 8) & 0xff
    bytes[offset++] = (value >> 16) & 0xff
  }
  return buffer
}

// Reads the files encodeWav writes (mono 24-bit PCM).
export function decodeWav(arrayBuffer) {
  const view = new DataView(arrayBuffer)
  const sampleRate = view.getUint32(24, true)
  const dataSize = view.getUint32(40, true)
  const count = Math.floor(dataSize / 3)
  const bytes = new Uint8Array(arrayBuffer, 44, count * 3)
  const samples = new Float32Array(count)
  for (let i = 0; i < count; i++) {
    const at = i * 3
    let value = bytes[at] | (bytes[at + 1] << 8) | (bytes[at + 2] << 16)
    if (value & 0x800000) value -= 0x1000000
    samples[i] = value < 0 ? value / 8388608 : value / 8388607
  }
  return { samples, sampleRate }
}

// Bluetooth mics can change the device rate between takes, so a song's layers
// may not all share one sample rate.
function resample(samples, fromRate, toRate) {
  if (fromRate === toRate) return samples
  const out = new Float32Array(Math.round(samples.length * toRate / fromRate))
  const ratio = fromRate / toRate
  for (let i = 0; i < out.length; i++) {
    const pos = i * ratio
    const low = Math.floor(pos)
    const high = Math.min(low + 1, samples.length - 1)
    out[i] = samples[low] + (samples[high] - samples[low]) * (pos - low)
  }
  return out
}

export function songDurationBeats(song) {
  return song.loops.reduce((sum, loop) => sum + (loop.beats ? loop.beats * loop.repeats : 0), 0)
}

// The playable arrangement: each recorded loop, one entry per loop, in order.
export function arrangement(song) {
  return song.loops
    .filter(loop => loop.beats && loop.layers.length > 0)
    .map(loop => ({ loopId: loop.id, beats: loop.beats, repeats: loop.repeats }))
}

// One entry per pass through a loop, which is what the transport plays.
export function expandArrangement(song) {
  const items = []
  for (const entry of arrangement(song)) {
    for (let i = 0; i < entry.repeats; i++) {
      items.push({ loopId: entry.loopId, beats: entry.beats, repeat: i })
    }
  }
  return items
}

// Bounce the whole song to one mono track, scaled down only if it would clip.
// layerAudio maps layer id to { samples, sampleRate }.
export function renderSong(song, layerAudio, sampleRate) {
  const beat = beatDuration(song.tempo)
  const total = framesForBeats(songDurationBeats(song), song.tempo, sampleRate)
  const mix = new Float32Array(total)
  let beatCursor = 0
  for (const loop of song.loops) {
    if (!loop.beats || loop.layers.length === 0) continue
    const passFrames = framesForBeats(loop.beats, song.tempo, sampleRate)
    const layers = loop.layers
      .map(layer => layerAudio.get(layer.id))
      .filter(Boolean)
      .map(audio => resample(audio.samples, audio.sampleRate, sampleRate))
      .map(samples => fitToLength(samples, passFrames, sampleRate))
    for (let pass = 0; pass < loop.repeats; pass++) {
      const offset = Math.round(beatCursor * beat * sampleRate)
      for (const samples of layers) {
        const count = Math.min(samples.length, passFrames, total - offset)
        for (let i = 0; i < count; i++) mix[offset + i] += samples[i]
      }
      beatCursor += loop.beats
    }
  }
  let peak = 0
  for (let i = 0; i < mix.length; i++) peak = Math.max(peak, Math.abs(mix[i]))
  if (peak > 1) {
    for (let i = 0; i < mix.length; i++) mix[i] /= peak
  }
  return mix
}

// Sends a song to <folder>/<song name>/ when the user taps Upload. Progress is
// saved after every file, so tapping Upload again after a dropped connection
// picks up where it stopped.
import * as api from '../api.js'
import * as store from './looperStore.js'
import { decodeWav, encodeWav, fitToLength, framesForBeats, renderSong } from './audioUtils.js'

export function safeName(name) {
  const cleaned = String(name).replace(/[/\\:*?"<>|\x00-\x1f]/g, ' ').replace(/\s+/g, ' ').trim().replace(/^\.+/, '')
  return cleaned || 'Untitled'
}

export function targetFolder(folder, song) {
  return `${folder.replace(/\/+$/, '')}/${safeName(song.name)}`
}

function layerPath(loop, layer) {
  return `Loop ${loop.number}/Loop ${loop.number} - Layer ${layer.number}.wav`
}

// Whether the loop was trimmed or lengthened since this layer was recorded.
function resized(loop, layer) {
  return layer.beats !== undefined && layer.beats !== loop.beats
}

// What an uploaded layer file holds: which recording, cut to what length.
function layerVersion(loop, layer) {
  return resized(loop, layer) ? `${layer.id}@${loop.beats}` : layer.id
}

// Files match the loop's length, so they line up when dropped into a DAW.
async function layerFile(song, loop, layer, blob) {
  if (!resized(loop, layer)) return blob
  const { samples, sampleRate } = decodeWav(await blob.arrayBuffer())
  const frames = framesForBeats(loop.beats, song.tempo, sampleRate)
  return new Blob([encodeWav(fitToLength(samples, frames, sampleRate), sampleRate)], { type: 'audio/wav' })
}

function songManifest(song) {
  const manifest = {
    name: song.name,
    tempo: song.tempo,
    timeSignature: `${song.beatsPerMeasure}/${song.beatUnit}`,
    loops: song.loops.filter(loop => loop.layers.length > 0).map(loop => ({
      name: `Loop ${loop.number}`,
      beats: loop.beats,
      repeats: loop.repeats,
      layers: loop.layers.map(layer => layerPath(loop, layer)),
    })),
  }
  return new Blob([JSON.stringify(manifest, null, 2)], { type: 'application/json' })
}

async function songMix(song) {
  const audio = new Map()
  let sampleRate = 0
  for (const loop of song.loops) {
    for (const layer of loop.layers) {
      const blob = await store.getAudio(layer.id)
      if (!blob) continue
      const decoded = decodeWav(await blob.arrayBuffer())
      audio.set(layer.id, decoded)
      sampleRate = Math.max(sampleRate, decoded.sampleRate)
    }
  }
  return new Blob([encodeWav(renderSong(song, audio, sampleRate), sampleRate)], { type: 'audio/wav' })
}

async function removeRemote(path) {
  try {
    await api.deleteItem(path, false)
  } catch (err) {
    if (!/not found/i.test(err.message)) throw err
  }
}

// True if the song's destination holds something this song didn't put there.
export async function targetConflicts(song, folder, state) {
  const target = targetFolder(folder, song)
  if (state.target === target) return false
  try {
    const { files } = await api.listFiles(folder)
    return files.some(file => file.path === target)
  } catch {
    return false // the chosen folder doesn't exist yet
  }
}

export async function uploadSong(song, folder, onProgress) {
  const state = await store.getSyncState(song.id)
  const target = targetFolder(folder, song)
  // A new destination is a fresh copy. The old one is left alone.
  if (state.target !== target) {
    state.target = target
    state.uploaded = {}
  }
  state.folder = folder

  const revision = song.revision
  const layers = []
  for (const loop of song.loops) {
    for (const layer of loop.layers) layers.push({ path: `${target}/${layerPath(loop, layer)}`, loop, layer, version: layerVersion(loop, layer) })
  }
  const generated = [
    { path: `${target}/song.json`, build: () => songManifest(song) },
    { path: `${target}/${safeName(song.name)} - ${song.tempo}bpm - full song.wav`, build: () => songMix(song) },
  ]
  const expected = new Set([...layers, ...generated].map(file => file.path))

  const stale = Object.keys(state.uploaded).filter(path => !expected.has(path))
  // Compared by recording and length, since a re-recorded loop reuses the old file names.
  const newLayers = layers.filter(file => state.uploaded[file.path] !== file.version)
  const newGenerated = generated.filter(file => state.uploaded[file.path] !== revision)
  const total = newLayers.length + newGenerated.length
  let finished = 0

  // Layers deleted since the last upload shouldn't linger on the server.
  for (const path of stale) {
    await removeRemote(path)
    delete state.uploaded[path]
    await store.saveSyncState(state)
  }
  for (const { path, loop, layer, version } of newLayers) {
    const blob = await store.getAudio(layer.id)
    if (!blob) throw new Error(`Audio missing for ${path.split('/').pop()}`)
    onProgress(finished, total)
    await api.uploadFile(path, await layerFile(song, loop, layer, blob))
    state.uploaded[path] = version
    await store.saveSyncState(state)
    finished++
  }
  for (const { path, build } of newGenerated) {
    onProgress(finished, total)
    await api.uploadFile(path, await build())
    state.uploaded[path] = revision
    await store.saveSyncState(state)
    finished++
  }
  state.syncedRevision = revision
  await store.saveSyncState(state)
  return target
}

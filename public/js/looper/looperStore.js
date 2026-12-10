// Device storage for looper songs. Separate from the file cache because takes
// are stored as Blobs: the offline file queue holds base64 strings, which is
// too costly for audio.
const DB_NAME = 'pdrive_looper'
const DB_VERSION = 1

let dbPromise = null

function openDB() {
  if (dbPromise) return dbPromise
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION)
    req.onupgradeneeded = () => {
      const db = req.result
      db.createObjectStore('songs', { keyPath: 'id' })
      const audio = db.createObjectStore('audio', { keyPath: 'id' })
      audio.createIndex('songId', 'songId', { unique: false })
      db.createObjectStore('syncState', { keyPath: 'songId' })
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => {
      dbPromise = null
      reject(req.error)
    }
  })
  return dbPromise
}

function done(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error)
    tx.onabort = () => reject(tx.error)
  })
}

function result(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

// Asks the browser not to evict recordings that haven't been uploaded yet.
export function requestPersistence() {
  if (navigator.storage && navigator.storage.persist) {
    navigator.storage.persist().catch(() => {})
  }
}

export async function listSongs() {
  const db = await openDB()
  const songs = await result(db.transaction('songs').objectStore('songs').getAll())
  return songs.sort((a, b) => b.createdAt - a.createdAt)
}

export async function getSong(id) {
  const db = await openDB()
  return result(db.transaction('songs').objectStore('songs').get(id))
}

// Every saved change bumps the revision, which is what marks a song as needing upload.
export async function saveSong(song) {
  song.revision = (song.revision || 0) + 1
  const db = await openDB()
  const tx = db.transaction('songs', 'readwrite')
  tx.objectStore('songs').put(song)
  return done(tx)
}

// Saved in one transaction so a song never lists a layer with no audio.
export async function saveLayer(song, layerId, blob) {
  song.revision = (song.revision || 0) + 1
  const db = await openDB()
  const tx = db.transaction(['songs', 'audio'], 'readwrite')
  tx.objectStore('audio').put({ id: layerId, songId: song.id, blob })
  tx.objectStore('songs').put(song)
  return done(tx)
}

// copies: [{ id, blob }], the audio for a loop already added to the song.
export async function saveLoopCopy(song, copies) {
  song.revision = (song.revision || 0) + 1
  const db = await openDB()
  const tx = db.transaction(['songs', 'audio'], 'readwrite')
  for (const { id, blob } of copies) tx.objectStore('audio').put({ id, songId: song.id, blob })
  tx.objectStore('songs').put(song)
  return done(tx)
}

export async function deleteLayers(song, layerIds) {
  song.revision = (song.revision || 0) + 1
  const db = await openDB()
  const tx = db.transaction(['songs', 'audio'], 'readwrite')
  for (const id of layerIds) tx.objectStore('audio').delete(id)
  tx.objectStore('songs').put(song)
  return done(tx)
}

export async function getAudio(layerId) {
  const db = await openDB()
  const record = await result(db.transaction('audio').objectStore('audio').get(layerId))
  return record ? record.blob : null
}

export async function deleteSong(songId) {
  const db = await openDB()
  const tx = db.transaction(['songs', 'audio', 'syncState'], 'readwrite')
  tx.objectStore('songs').delete(songId)
  tx.objectStore('syncState').delete(songId)
  const audio = tx.objectStore('audio')
  const keys = await result(audio.index('songId').getAllKeys(songId))
  for (const key of keys) audio.delete(key)
  return done(tx)
}

export async function getSyncState(songId) {
  const db = await openDB()
  const state = await result(db.transaction('syncState').objectStore('syncState').get(songId))
  return state || { songId, folder: null, target: null, syncedRevision: 0, uploaded: {} }
}

export async function saveSyncState(state) {
  const db = await openDB()
  const tx = db.transaction('syncState', 'readwrite')
  tx.objectStore('syncState').put(state)
  return done(tx)
}

// 'empty' | 'new' (never uploaded) | 'changed' (edited since upload) | 'uploaded'
export function uploadStatus(song, state) {
  if (!song.loops.some(loop => loop.layers.length > 0)) return 'empty'
  if (!state.target) return 'new'
  return state.syncedRevision >= song.revision ? 'uploaded' : 'changed'
}

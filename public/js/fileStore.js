import * as api from './api.js'
import * as db from './db.js'

let onlineProvider = () => true

export function configure({ isOnline }) {
  if (typeof isOnline === 'function') onlineProvider = isOnline
}

const isOnline = () => onlineProvider()

export function base64ToArrayBuffer(b64) {
  const binary = atob(b64)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return bytes.buffer
}

export function uint8ArrayToBase64(bytes) {
  let binary = ''
  const chunkSize = 8192
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize)
    binary += String.fromCharCode.apply(null, chunk)
  }
  return btoa(binary)
}

export async function readCached(path) {
  return db.getCachedFile(path)
}

export async function isMarkedOffline(path) {
  return db.isMarkedOffline(path)
}

export async function unmarkOffline(path) {
  return db.unmarkOffline(path)
}

// Read file content, choosing server vs offline cache automatically.
// opts.fromServer forces a network read (used by sync/conflict checks).
export async function readFile(path, { fromServer = false } = {}) {
  const cached = await db.getCachedFile(path)

  if (fromServer) {
    return { ...(await api.readFile(path)), source: 'server' }
  }

  if (!isOnline()) {
    if (!cached) throw new Error('This file is not available offline')
    return toFileData(cached)
  }

  // Pending local edits win until they've synced.
  if (cached && cached.offline && !cached.synced) {
    return toFileData(cached)
  }

  const data = await api.readFile(path)
  if (cached && cached.offline && data.type !== 'too_large') {
    await refreshCache(path, cached, data)
  }
  return { ...data, source: 'server' }
}

function toFileData(cached) {
  return {
    content: cached.content,
    mime: cached.mime,
    type: cached.contentType,
    size: cached.size,
    mtime: cached.serverMtime,
    source: 'cache',
  }
}

async function refreshCache(path, cached, data) {
  const size = data.content ? data.content.length : 0
  if (size >= db.MAX_OFFLINE_SIZE) return
  await db.cacheFile(path, data.content, data.mtime, {
    mime: data.mime || cached.mime || 'text/plain',
    contentType: data.type || cached.contentType || 'text',
    size,
  })
}

// Raw download for binary viewers / Download buttons. Returns a Response so
// callers can use r.arrayBuffer()/r.blob() whether online or offline.
export async function downloadFile(path) {
  if (isOnline()) return api.downloadFile(path)
  const cached = await db.getCachedFile(path)
  if (!cached) throw new Error('This file is not available offline')
  const mime = cached.mime || 'application/octet-stream'
  let blob
  if (cached.contentType === 'binary' || cached.contentType === 'image') {
    blob = new Blob([new Uint8Array(base64ToArrayBuffer(cached.content))], { type: mime })
  } else {
    blob = new Blob([cached.content], { type: mime })
  }
  return new Response(blob, { status: 200, headers: { 'Content-Type': mime } })
}

// List a directory. Online: server listing annotated with offline markers.
// Offline: the directory's entries derived from the offline cache.
export async function listFiles(path = '/') {
  if (isOnline()) {
    const data = await api.listFiles(path)
    const markers = await getMarkers()
    const files = (data.files || []).map(f => {
      if (!f.isDirectory && markers.has(f.path)) {
        f.offline = true
        f.pendingAction = markers.get(f.path) || null
      }
      return f
    })
    return { path: data.path || path, files }
  }
  return listOfflineDir(path)
}

async function getMarkers() {
  const offlineFiles = await db.getAllOfflineFiles()
  const pending = await db.getPendingActions()
  const markers = new Map()
  for (const f of offlineFiles) markers.set(f.path, '')
  for (const a of pending) if (markers.has(a.path)) markers.set(a.path, a.type)
  return markers
}

async function listOfflineDir(path) {
  const offlineFiles = await db.getAllOfflineFiles()
  const pending = await db.getPendingActions()
  const pendingMap = {}
  const madeDirs = new Set()
  for (const a of pending) {
    if (a.path) pendingMap[a.path] = a.type
    // Folders created offline have no cached files to derive them from, so
    // remember them explicitly and surface them in the listing below.
    if (a.type === 'mkdir' && a.path) madeDirs.add(a.path)
  }

  const prefix = path === '/' ? '' : path
  const entries = new Map()

  const ensureDir = (name, fullPath) => {
    if (entries.has(name)) return
    entries.set(name, {
      name,
      path: fullPath,
      isDirectory: true,
      size: 0,
      mtime: null,
      offline: true,
      pendingAction: pendingMap[fullPath] || null,
    })
  }

  for (const f of offlineFiles) {
    if (!f.path.startsWith(prefix + '/')) continue
    const rest = f.path.slice(prefix.length).replace(/^\/+/, '')
    const parts = rest.split('/')
    const name = parts[0]
    if (parts.length === 1) {
      if (!entries.has(name)) {
        entries.set(name, {
          name,
          path: f.path,
          isDirectory: false,
          size: f.size || 0,
          mtime: f.serverMtime || 0,
          offline: true,
          pendingAction: pendingMap[f.path] || null,
        })
      }
    } else {
      ensureDir(name, prefix ? prefix + '/' + name : '/' + name)
    }
  }

  for (const full of madeDirs) {
    if (!full.startsWith(prefix + '/')) continue
    const rest = full.slice(prefix.length).replace(/^\/+/, '')
    const parts = rest.split('/')
    const name = parts[0]
    ensureDir(name, parts.length === 1 ? full : (prefix ? prefix + '/' + name : '/' + name))
  }

  return { path, files: [...entries.values()] }
}

// Content type and mime for a file that only exists in the offline store,
// mirroring the server's guess_type() so viewers/editors behave the same.
const IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'gif', 'svg', 'webp', 'ico', 'bmp'])
const IMAGE_MIMES = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif',
  svg: 'image/svg+xml', webp: 'image/webp', ico: 'image/x-icon', bmp: 'image/bmp',
}

function offlineMeta(path, encoding) {
  const ext = String(path).split('.').pop().toLowerCase()
  if (encoding === 'base64') {
    if (IMAGE_EXTS.has(ext)) return { contentType: 'image', mime: IMAGE_MIMES[ext] || 'image/png' }
    return { contentType: 'binary', mime: 'application/octet-stream' }
  }
  return { contentType: 'text', mime: 'text/plain; charset=utf-8' }
}

// Save file content. Online: push to server and refresh the offline cache if
// marked. Offline: store it locally and queue an upload for reconnect. A file
// that isn't cached yet is a *create* — it needs a cache entry so it shows up
// in the offline tree and can be reopened before it syncs.
export async function writeFile(path, content, encoding) {
  if (isOnline()) {
    await api.writeFile(path, content, encoding)
    const cached = await db.getCachedFile(path)
    if (cached && cached.offline) {
      await db.cacheFile(path, content, cached.serverMtime, {
        mime: cached.mime || 'text/plain',
        contentType: cached.contentType || 'text',
        size: content ? content.length : 0,
      })
    }
    return { queued: false }
  }

  const existing = await db.getCachedFile(path)
  if (existing) {
    await db.updateCachedContent(path, content)
    const pending = await db.getPendingActions()
    // Keep treating a never-uploaded file as a create so sync doesn't try to
    // conflict-check against a server copy that doesn't exist yet.
    const isNew = pending.some(a => a.path === path && a.type === 'create')
    await db.replacePendingAction(path, { type: isNew ? 'create' : 'update', path, content, encoding })
    return { queued: true }
  }

  const meta = offlineMeta(path, encoding)
  await db.cacheFile(path, content, 0, {
    ...meta,
    size: content ? content.length : 0,
    offline: true,
    synced: false,
    pendingAction: 'create',
  })
  await db.replacePendingAction(path, { type: 'create', path, content, encoding })
  return { queued: true }
}

// Create a folder. Online: hit the server. Offline: queue it and remember the
// path so the folder appears in the offline tree before it syncs.
export async function createFolder(path) {
  if (isOnline()) {
    await api.createFolder(path)
    return { queued: false }
  }
  await db.replacePendingAction(path, { type: 'mkdir', path })
  return { queued: true }
}

// Delete a file/folder. Online: hit the server. Offline: queue a pending delete —
// unless the item was itself created offline and never uploaded, in which case
// the queued create/mkdir is simply discarded.
export async function deleteFile(path, isDir) {
  if (isOnline()) {
    await api.deleteItem(path, isDir)
    return { queued: false }
  }

  const pending = await db.getPendingActions()
  const isUnderPath = p => p === path || (isDir && String(p).startsWith(path + '/'))
  const neverUploaded = pending.some(a =>
    (a.type === 'create' || a.type === 'mkdir') && isUnderPath(a.path))

  if (neverUploaded) {
    await db.clearPendingActions(path, { includeChildren: isDir })
    const cached = await db.getAllOfflineFiles()
    for (const f of cached) if (isUnderPath(f.path)) await db.unmarkOffline(f.path)
    return { queued: false, local: true }
  }

  await db.addPendingAction({ type: 'delete', path })
  await db.unmarkOffline(path)
  return { queued: true }
}

// Cache a file for offline use. Requires a connection.
export async function markOffline(path) {
  if (!isOnline()) {
    throw new Error('Cannot mark files for offline while offline — connect to the server first')
  }
  const data = await api.readFile(path)
  if (data.type === 'too_large') {
    throw new Error('File too large for offline caching')
  }
  const size = data.content ? data.content.length : 0
  if (size > db.MAX_OFFLINE_SIZE) {
    throw new Error('File too large for offline caching')
  }
  await db.cacheFile(path, data.content, data.mtime, {
    mime: data.mime || 'text/plain',
    contentType: data.type || 'text',
    size,
  })
}

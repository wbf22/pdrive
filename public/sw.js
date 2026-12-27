const VERSION = 'pdrive-v71'
const CACHE_NAME = `pdrive-${VERSION}`

// How long to wait for the server before falling back to the cache. The server
// is on the local network, so it answers in milliseconds when it's reachable.
// Keeping this short means a phone that still looks online (e.g. wifi off but
// mobile data on) can't reach the LAN server and hang on the app shell.
const NETWORK_TIMEOUT = 1500

// App shell precached on install so the first offline load works.
// New app files don't need to be added here — they're cached on first use.
const APP_SHELL = [
  '/',
  '/index.html',
  '/styles.css',
  '/manifest.json',
  '/lib/pdf.min.js',
  '/lib/pdf.worker.min.js',
  '/lib/pdf-lib.min.js',
  '/lib/mammoth.browser.min.js',
  '/fonts/archivo.woff2',
  '/js/theme.js',
  '/js/icons.js',
  '/js/fileKinds.js',
  '/js/browserView.js',
  '/js/api.js',
  '/js/app.js',
  '/js/db.js',
  '/js/fileStore.js',
  '/js/lazyLoad.js',
  '/js/treeView.js',
  '/js/pinchZoom.js',
  '/js/fullscreen.js',
  '/js/editors/wrapToggle.js',
  '/js/editors/textEditor.js',
  '/js/editors/imageViewer.js',
  '/js/editors/imageEditor.js',
  '/js/editors/markdownEditor.js',
  '/js/editors/csvEditor.js',
  '/js/editors/chartRenderer.js',
  '/js/editors/pdfViewer.js',
  '/js/editors/pdfEditor.js',
  '/js/editors/docxViewer.js',
  '/js/editors/audioViewer.js',
  '/js/looper/audioUtils.js',
  '/js/looper/captureWorklet.js',
  '/js/looper/looperEngine.js',
  '/js/looper/looperPage.js',
  '/js/looper/looperStore.js',
  '/js/looper/looperUpload.js',
  '/js/looper/timingCheck.js',
  '/icons/android-chrome-192x192.png',
  '/icons/android-chrome-512x512.png',
  '/icons/apple-touch-icon.png',
  '/icons/favicon-16x16.png',
  '/icons/favicon-32x32.png',
  '/icons/favicon.ico',
]

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then(cache => Promise.allSettled(APP_SHELL.map(url => cache.add(url))))
      .then(() => self.skipWaiting())
  )
})

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys()
    // A leftover cache from an older build means this is an update rather than
    // a first install.
    const isUpdate = keys.some(k => k !== CACHE_NAME)
    await Promise.all(keys.filter(k => k !== CACHE_NAME).map(k => caches.delete(k)))
    await self.clients.claim()
    if (!isUpdate) return
    // An open page is still running the code it loaded a moment ago. Reload it
    // so it picks up the freshly cached build instead of the stale one.
    const clients = await self.clients.matchAll({ type: 'window' })
    for (const client of clients) {
      client.navigate(client.url).catch(() => {})
    }
  })())
})

const isSameOrigin = (url) => url.startsWith(self.location.origin)
const isApiRequest = (url) => url.includes('/api/')

// fetch() transparently decompresses gzip responses but keeps the
// Content-Encoding header. Storing that Response in the Cache API would make
// the browser decompress the (already decompressed) body again when served,
// corrupting cached assets. Strip the encoding headers so the cache holds
// plain data. cache.add() in the install handler is unaffected — it stores
// the raw wire bytes, which is correct.
function toCacheable(response) {
  if (!response.headers.has('Content-Encoding')) return response
  const headers = new Headers(response.headers)
  headers.delete('Content-Encoding')
  headers.delete('Content-Length')
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  })
}

// Wait for a network request, but only up to timeoutMs. Rejects once the
// timeout elapses so an unreachable server can't leave a request (and, for a
// script, the whole app) hanging until the browser gives up. The request is
// left to finish in the background; the result is simply ignored.
function fetchBounded(request, timeoutMs) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Network timeout')), timeoutMs)
    fetch(request).then(
      (response) => { clearTimeout(timer); resolve(response) },
      (error) => { clearTimeout(timer); reject(error) },
    )
  })
}

// Remember when the server last looked unreachable. While it does, app-shell
// requests are served straight from the cache, so an offline launch only pays
// the timeout once (on the navigation) instead of once per script and style.
let serverLooksDownUntil = 0
const markServerDown = () => { serverLooksDownUntil = Date.now() + 15000 }
const serverLooksDown = () => Date.now() < serverLooksDownUntil

// Store a successful response for later offline use. The caller checks the
// status/type; the copy is made here so the returned response stays readable.
function cacheCopy(request, response) {
  const copy = response.clone()
  caches.open(CACHE_NAME).then(cache => cache.put(request, toCacheable(copy)))
  return response
}

self.addEventListener('fetch', (event) => {
  const { request } = event
  if (request.method !== 'GET' || !isSameOrigin(request.url)) return
  // API calls are dynamic and token-scoped — never cache, always network.
  if (isApiRequest(request.url)) return

  // Page navigations: network-first, cached fallback.
  // Opens the app online → always gets the latest HTML.
  // Bounded by a timeout so a slow/unreachable server never leaves the user
  // staring at a blank page — the cached shell is shown instead.
  if (request.mode === 'navigate') {
    const cached = caches.match(request).then(r => r || caches.match('/index.html'))
    event.respondWith((async () => {
      // The OS already knows there's no network — don't burn the timeout.
      if (serverLooksDown() || self.navigator.onLine === false) return cached
      try {
        const response = await fetchBounded(request, NETWORK_TIMEOUT)
        serverLooksDownUntil = 0
        if (response && response.status === 200) cacheCopy(request, response)
        return response
      } catch {
        markServerDown()
        return cached
      }
    })())
    return
  }

  // Static assets: network-first while online, cache fallback when offline.
  // Serving the cached script ahead of the network would let a freshly fetched
  // index.html pair with a stale app.js — new controls appear but do nothing,
  // because the handler that would run them isn't in the loaded build. So the
  // HTML and the scripts it references must always come from the same build.
  // The fetch is bounded, and once the server has proven unreachable the cached
  // asset is served immediately, so the app opens instantly offline.
  event.respondWith((async () => {
    const cached = await caches.match(request)
    // Serve from cache immediately when offline is already known.
    if (cached && (serverLooksDown() || self.navigator.onLine === false)) return cached
    try {
      const response = await fetchBounded(request, NETWORK_TIMEOUT)
      serverLooksDownUntil = 0
      if (response && response.status === 200 && response.type === 'basic') {
        cacheCopy(request, response)
      }
      return response
    } catch {
      markServerDown()
      return cached || Response.error()
    }
  })())
})

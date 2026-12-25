/* 衣序 service worker: opens the app when the network or the computer that serves it is not there.
 *
 * Privacy rule: only the public files of the app itself are stored. Anything under /api/ (wardrobe media, try-on
 * results, job data) and the admin console are never stored or intercepted, and photos stay in IndexedDB.
 *
 * The build rewrites the next two lines (offlineFiles.ts): FILES becomes every file of that build, VERSION a
 * fingerprint of their contents. One cache therefore always holds one complete build, never parts of two.
 */
const VERSION = 'yixu-shell-source'
const FILES = ['/']

// Away from home the computer's address often just never answers. After this long the stored copy opens instead.
const PATIENCE = 3000

// All or nothing: if one file cannot be fetched, nothing is stored and the previous version keeps working.
const store = () => caches.open(VERSION).then((cache) => cache.addAll(FILES.map((path) => new Request(path, { cache: 'no-cache' }))))
const stored = (path) => caches.match(path, { cacheName: VERSION })

self.addEventListener('install', (event) => {
  event.waitUntil(store().then(() => self.skipWaiting()))
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((key) => key.startsWith('yixu-') && key !== VERSION).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  )
})

async function complete() {
  const paths = (await (await caches.open(VERSION)).keys()).map((request) => new URL(request.url).pathname)
  return FILES.every((path) => paths.includes(path))
}

// The page asks before it tells anyone that the app opens offline. Files that got lost are fetched again first.
// A page that stayed open while a newer build was stored asks whether it still runs this build. It names the scripts and styles it
// loaded: their names carry a fingerprint of their content, so a page of another build names files that are not in FILES.
self.addEventListener('message', (event) => {
  const question = event.data
  if (question && question.ask === 'same-build?' && Array.isArray(question.files)) {
    event.ports[0].postMessage(question.files.every((path) => FILES.includes(path)))
    return
  }
  if (question !== 'stored-for-offline?') return
  event.waitUntil(
    complete()
      .then((ready) => ready || store().then(complete))
      .catch(() => false)
      .then((ready) => event.ports[0].postMessage(ready)),
  )
})

/** The page from the computer, so a new build is picked up at once; the stored one when the computer is off, slow or broken. */
async function openApp(request) {
  let timer
  try {
    const network = fetch(request)
    const response = await Promise.race([network, new Promise((resolve) => { timer = setTimeout(resolve, PATIENCE) })])
    if (response && response.status < 500) return response
    return (await stored('/')) || response || await network
  } catch {
    return (await stored('/')) || Response.error()
  } finally {
    clearTimeout(timer)
  }
}

self.addEventListener('fetch', (event) => {
  const request = event.request
  if (request.method !== 'GET') return
  const url = new URL(request.url)
  if (url.origin !== self.location.origin) return
  if (request.mode === 'navigate') {
    if (url.pathname === '/' || url.pathname === '/index.html') event.respondWith(openApp(request))
    return
  }
  // Only files of this build; everything else (the API, the admin console, files of a newer build) goes straight to the network.
  if (FILES.includes(url.pathname)) event.respondWith(stored(url.pathname).then((copy) => copy || fetch(request)))
})

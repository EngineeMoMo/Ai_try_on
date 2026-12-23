/* 衣序 service worker: lets the installed app open offline.
 *
 * Privacy rule: only same-origin GET requests for the public app shell are cached. Anything under /api/
 * (wardrobe media, try-on results, job data) is never cached or intercepted, and photos stay in IndexedDB.
 */
const VERSION = 'yixu-shell-v2'
const SHELL = ['/', '/manifest.webmanifest', '/icons/icon-192.png', '/icons/icon-512.png', '/icons/apple-touch-icon.png']

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(VERSION).then((cache) => cache.addAll(SHELL)).then(() => self.skipWaiting()))
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((key) => key.startsWith('yixu-') && key !== VERSION).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  )
})

self.addEventListener('fetch', (event) => {
  const request = event.request
  if (request.method !== 'GET') return
  const url = new URL(request.url)
  if (url.origin !== self.location.origin || url.pathname.startsWith('/api/') || url.pathname === '/api' || url.pathname === '/admin' || url.pathname.startsWith('/admin/')) return

  if (request.mode === 'navigate') {
    if (url.pathname !== '/' && url.pathname !== '/index.html') return
    // Always try the network first so a new build is picked up; fall back to the cached shell when offline.
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response.ok && !response.redirected && response.headers.get('content-type')?.includes('text/html')) { const copy = response.clone(); event.waitUntil(caches.open(VERSION).then((cache) => cache.put('/', copy))) }
          return response
        })
        .catch(() => caches.match('/').then((cached) => cached || Response.error())),
    )
    return
  }

  // Hashed bundles and bundled artwork never change under the same name, so cache-first is safe.
  if (!SHELL.includes(url.pathname) && !/^\/assets\/[^/]+-[A-Za-z0-9_-]{8,}\.[A-Za-z0-9.]+$/.test(url.pathname) && !url.pathname.startsWith('/static/')) return
  event.respondWith(
    caches.match(request).then((cached) => cached || fetch(request).then((response) => {
      if (response.ok && response.type === 'basic' && !response.redirected) { const copy = response.clone(); event.waitUntil(caches.open(VERSION).then((cache) => cache.put(request, copy))) }
      return response
    })),
  )
})

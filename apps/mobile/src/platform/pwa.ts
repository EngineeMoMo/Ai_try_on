/**
 * Progressive-web-app support for the browser (H5) build: install prompt, standalone detection,
 * persistent storage, and service-worker registration. All of it is a no-op in the App-Plus build.
 */
import { reactive } from 'vue'
import { inShell } from './shell'

interface InstallPromptEvent extends Event { prompt(): Promise<void>, userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }> }

export const pwa = reactive({
  secure: false,
  standalone: false,
  installable: false,
  installed: false,
  ios: false,
  persisted: null as boolean | null,
  offlineReady: false,
  /** A newer build is stored on this device, and this page still runs the one before it. Loading the page again brings the new one. */
  update: false,
  /** How often the worker of another build has taken over since the page was opened. From then on it hands out the files of that build. */
  takeovers: 0,
})
let deferred: InstallPromptEvent | null = null

export function isStandalone(): boolean {
  if (typeof window === 'undefined') return false
  return (typeof window.matchMedia === 'function' && window.matchMedia('(display-mode: standalone)').matches) || (navigator as Navigator & { standalone?: boolean }).standalone === true
}

/** One question to the service worker. `null` when it stays silent: one from an older build does not know the question. */
function ask(worker: Pick<ServiceWorker, 'postMessage'>, question: unknown, patience: number): Promise<unknown> {
  return new Promise((resolve) => {
    const { port1, port2 } = new MessageChannel()
    const answer = (value: unknown) => { clearTimeout(timer); port1.close(); resolve(value) }
    const timer = setTimeout(() => answer(null), patience)
    port1.onmessage = (event) => answer(event.data)
    worker.postMessage(question, [port2])
  })
}

/** Ask the service worker whether every file of the app is stored on this device. One from an older build does not know the question and stays silent. */
export function storedForOffline(worker: Pick<ServiceWorker, 'postMessage'>, patience = 30_000): Promise<boolean> {
  return ask(worker, 'stored-for-offline?', patience).then((answer) => answer === true)
}

/**
 * Whether the build that the worker has stored is the one this page runs, told by the scripts and styles the page loaded. Only a plain
 * "no" counts: without an answer nobody is asked to load the page again for nothing.
 */
export function runsStoredBuild(worker: Pick<ServiceWorker, 'postMessage'>, files: string[], patience = 10_000): Promise<boolean> {
  return ask(worker, { ask: 'same-build?', files }, patience).then((answer) => answer !== false)
}

/** The scripts and styles this page was started with or has loaded since, as the worker lists them. */
function pageFiles(): string[] {
  return Array.from(document.querySelectorAll('script[src], link[rel="stylesheet"][href], link[rel="modulepreload"][href]'))
    .map((element) => new URL(element.getAttribute('src') ?? element.getAttribute('href') ?? '', window.location.href))
    .filter((url) => url.origin === window.location.origin)
    .map((url) => url.pathname)
}

/** A worker of a newer build has taken over while this page was open: say so, and let the person choose the moment to load it. */
async function checkBuild(): Promise<void> {
  const worker = navigator.serviceWorker.controller
  if (worker && !(await runsStoredBuild(worker, pageFiles()))) pwa.update = true
}

/** Load the page again, which brings the newer build. Whatever was typed and not saved is lost, so this is only done when asked. */
export function loadUpdate(): void { window.location.reload() }

/**
 * A page that stays open, as one on the home screen does for days, never looks for a newer build by itself: the browser only does that
 * when a page is opened. So it looks when it comes back to the front, but not more often than this.
 */
const LOOK_EVERY = 10 * 60_000

let asked = 0
/** Only the latest answer counts: a silent older worker must not overrule the one that has just replaced it. */
async function checkOffline(): Promise<void> {
  const turn = ++asked
  const worker = (await navigator.serviceWorker.ready).active
  const ready = !!worker && await storedForOffline(worker)
  if (turn === asked) pwa.offlineReady = ready
}

export function initPwa(): void {
  // #ifdef H5
  if (typeof window === 'undefined') return
  // The Android app has its files in its package: nothing is stored for the time without a network, nothing is put on the home screen,
  // and the phone does not clear an app's data the way a browser clears that of a site. Everything here stays as it is at the start.
  if (inShell()) return
  pwa.secure = window.isSecureContext
  pwa.standalone = isStandalone()
  pwa.ios = /iphone|ipad|ipod/i.test(navigator.userAgent)
  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault()
    deferred = event as InstallPromptEvent
    pwa.installable = true
  })
  window.addEventListener('appinstalled', () => { deferred = null; pwa.installable = false; pwa.installed = true })
  void refreshPersisted()
  // The dev server must never be cached; only the built app registers the worker.
  if (import.meta.env.PROD && pwa.secure && 'serviceWorker' in navigator) {
    navigator.serviceWorker.addEventListener('controllerchange', () => { pwa.takeovers++; checkOffline().catch(() => undefined); checkBuild().catch(() => undefined) })
    navigator.serviceWorker.register('/sw.js', { scope: '/' }).then((registration) => {
      let looked = Date.now()
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState !== 'visible' || Date.now() - looked < LOOK_EVERY) return
        looked = Date.now()
        // The computer that serves the app is often off or out of reach. Where workers are switched off, there may be nothing to ask at all.
        try { void registration.update().catch(() => undefined) } catch { /* Nothing was registered. */ }
      })
      return checkOffline()
    }).catch(() => undefined)
  }
  // #endif
}

export async function promptInstall(): Promise<'accepted' | 'dismissed' | 'unavailable'> {
  if (!deferred) return 'unavailable'
  const event = deferred
  deferred = null
  pwa.installable = false
  await event.prompt()
  const choice = await event.userChoice
  if (choice.outcome === 'accepted') void requestPersistence()
  return choice.outcome
}

export async function refreshPersisted(): Promise<void> {
  try { pwa.persisted = navigator.storage?.persisted ? await navigator.storage.persisted() : null } catch { pwa.persisted = null }
}

/** Ask the browser not to evict wardrobe photos when the device runs low on space. The browser may still refuse. */
export async function requestPersistence(): Promise<boolean> {
  try {
    if (!navigator.storage?.persist) return false
    const granted = (await navigator.storage.persisted()) || (await navigator.storage.persist())
    pwa.persisted = granted
    return granted
  } catch { return false }
}

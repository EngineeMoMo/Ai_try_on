/**
 * Progressive-web-app support for the browser (H5) build: install prompt, standalone detection,
 * persistent storage, and service-worker registration. All of it is a no-op in the App-Plus build.
 */
import { reactive } from 'vue'

interface InstallPromptEvent extends Event { prompt(): Promise<void>, userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }> }

export const pwa = reactive({
  secure: false,
  standalone: false,
  installable: false,
  installed: false,
  ios: false,
  persisted: null as boolean | null,
  offlineReady: false,
})
let deferred: InstallPromptEvent | null = null

export function isStandalone(): boolean {
  if (typeof window === 'undefined') return false
  return (typeof window.matchMedia === 'function' && window.matchMedia('(display-mode: standalone)').matches) || (navigator as Navigator & { standalone?: boolean }).standalone === true
}

export function initPwa(): void {
  // #ifdef H5
  if (typeof window === 'undefined') return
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
    navigator.serviceWorker.register('/sw.js', { scope: '/' })
      .then(() => navigator.serviceWorker.ready)
      .then(() => { pwa.offlineReady = true })
      .catch(() => undefined)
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

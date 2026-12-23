import { reactive } from 'vue'

/**
 * Whether this device has a network connection right now. The wardrobe, outfits and plans never need one; try-on and cloud sync do.
 * (A browser can only say "definitely offline"; "online" just means it is not known to be offline.)
 */
export const network = reactive({ online: typeof navigator === 'undefined' ? true : navigator.onLine !== false })
export const OFFLINE_TEXT = '当前没有网络连接。衣橱、搭配和计划照常使用；试穿和云同步需要联网，联网后再试。'

let started = false
export function watchNetwork(): void {
  if (started || typeof window === 'undefined') return
  started = true
  window.addEventListener('online', () => { network.online = true })
  window.addEventListener('offline', () => { network.online = false })
  network.online = navigator.onLine !== false
}

/** Turn what a failed network call throws into a sentence a person can act on. Server answers (ApiError) are left as they are. */
export function friendlyNetworkError(error: unknown, unreachable = '连接失败或超时。请确认电脑服务已启动、地址可达；手机上的localhost指手机自身。'): Error {
  if (error instanceof Error && typeof (error as { status?: unknown }).status === 'number') return error // an answer from the server (ApiError)
  const knownOffline = typeof navigator !== 'undefined' && navigator.onLine === false
  if (knownOffline) return new Error(OFFLINE_TEXT)
  if (error instanceof Error && error.name === 'AbortError') return new Error('等待太久，已放弃。请检查网络或稍后重试。')
  if (error instanceof TypeError) return new Error(unreachable) // what fetch() throws when the server cannot be reached
  return error instanceof Error ? error : new Error(unreachable)
}

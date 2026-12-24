import { isApp } from './media'
import { productLink } from '../domain/shops'

/**
 * Leave the app for a shop. Only ever called from a tap. The page opens in its own window (in the App: in the phone's browser), is not told
 * where the visitor came from, and gets no hold on this window.
 */
export function openLink(address: string): void {
  const url = productLink(address)
  if (!url) throw new Error('这个链接打不开，请检查它是不是完整的网址。')
  if (isApp()) { plus.runtime.openURL(url, () => uni.showToast({ title: '打不开这个链接', icon: 'none' })); return }
  window.open(url, '_blank', 'noopener,noreferrer')
}

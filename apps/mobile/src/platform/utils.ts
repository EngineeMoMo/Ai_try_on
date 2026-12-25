import { PALETTE, type Tone } from '../styles/palette'
import { holdBack } from './back'

export function makeId(prefix = 'item'): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return `${prefix}-${crypto.randomUUID()}`
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`
}

export function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message
  if (typeof error === 'object' && error && 'errMsg' in error) return String(error.errMsg)
  return '没有完成，请重试。'
}

/** In the browser a colour by its name, so a question reads well by day and by night. The App draws its questions itself and needs the number. */
function tint(tone: Tone): string {
  // #ifdef H5
  if (typeof document !== 'undefined') return `var(--${tone})`
  // #endif
  return PALETTE[tone]
}

const answerNo = () => { if (typeof document !== 'undefined') document.querySelector<HTMLElement>('uni-modal .uni-modal__btn_default')?.click() }
/** Asks before something that cannot be taken back. What takes something away is red. The back button of a phone answers no. */
export async function confirmAction(title: string, content: string, confirmText = '确认'): Promise<boolean> {
  const removes = /删除|替换|清理|放弃|保留/.test(confirmText)
  const release = holdBack(answerNo)
  return new Promise<boolean>((resolve) => uni.showModal({ title, content, confirmText, cancelText: '取消', confirmColor: tint(removes ? 'brand' : 'ink'), cancelColor: tint('muted'), success: (result) => resolve(result.confirm), fail: () => resolve(false) })).finally(release)
}

/** A short message that goes away by itself. One sentence needs no full stop there. */
export function notify(message: string): void { uni.showToast({ title: /。./.test(message) ? message : message.replace(/。$/, ''), icon: 'none', duration: 2400 }) }

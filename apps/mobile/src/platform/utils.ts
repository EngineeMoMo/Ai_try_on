export function makeId(prefix = 'item'): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return `${prefix}-${crypto.randomUUID()}`
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`
}

export function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message
  if (typeof error === 'object' && error && 'errMsg' in error) return String(error.errMsg)
  return '操作未完成，请重试。'
}

export async function confirmAction(title: string, content: string, confirmText = '确认'): Promise<boolean> {
  return new Promise((resolve) => uni.showModal({ title, content, confirmText, cancelText: '取消', success: (result) => resolve(result.confirm), fail: () => resolve(false) }))
}

export function notify(message: string): void { uni.showToast({ title: message, icon: 'none', duration: 2400 }) }

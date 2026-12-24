import { reactive } from 'vue'
import { messageOf, notify } from './utils'

/** What was just taken away, and the way to get it back. Shown for a few seconds; the next removal takes its place. */
export const undoOffer = reactive({ text: '', at: 0 })
const SECONDS = 6
let back: (() => void) | null = null
let timer: ReturnType<typeof setTimeout> | undefined

export function offerUndo(text: string, restore: () => void): void {
  clearTimeout(timer)
  back = restore; undoOffer.text = text; undoOffer.at = Date.now()
  timer = setTimeout(dropUndo, SECONDS * 1000)
}
/** With the mouse or the keyboard focus on it the bar stays, and its time starts again when both have left. */
export function holdUndo(on: boolean): void { clearTimeout(timer); if (!on && back) timer = setTimeout(dropUndo, SECONDS * 1000) }
export function dropUndo(): void { clearTimeout(timer); back = null; undoOffer.text = '' }
export function undo(): void {
  const restore = back
  dropUndo()
  if (!restore) return
  try { restore(); notify('已恢复') } catch (e) { notify(messageOf(e)) }
}

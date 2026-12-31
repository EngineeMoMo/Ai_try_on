import { reactive } from 'vue'
import { messageOf, notify } from './utils'

/** What was just taken away or got in the way, and one thing to do about it: usually to get it back. Shown for a few seconds; the next one takes its place. */
export const undoOffer = reactive({ text: '', label: '', at: 0 })
const SECONDS = 6
let act: (() => void) | null = null
let timer: ReturnType<typeof setTimeout> | undefined

/** Says something at the bottom of the page, with a button. What comes back takes the offer away again, unless another one is shown by then. */
export function offer(text: string, label: string, action: () => void): () => void {
  clearTimeout(timer)
  act = action; undoOffer.text = text; undoOffer.label = label; undoOffer.at = Date.now()
  timer = setTimeout(dropUndo, SECONDS * 1000)
  return () => { if (act === action) dropUndo() }
}
const UNDO = '撤销'
export const offerUndo = (text: string, restore: () => void): (() => void) => offer(text, UNDO, () => { restore(); notify('已恢复') })
/** Whether the button on show takes something back. That is what Ctrl+Z is for, and nothing else. */
export const canUndo = (): boolean => !!undoOffer.text && undoOffer.label === UNDO
/** With the mouse or the keyboard focus on it the bar stays, and its time starts again when both have left. */
export function holdUndo(on: boolean): void { clearTimeout(timer); if (!on && act) timer = setTimeout(dropUndo, SECONDS * 1000) }
export function dropUndo(): void { clearTimeout(timer); act = null; undoOffer.text = '' }
/** What the button on the bar does. */
export function takeOffer(): void {
  const action = act
  dropUndo()
  try { action?.() } catch (e) { notify(messageOf(e)) }
}

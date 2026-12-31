/**
 * The way back. On a phone the back button (or the swipe from the edge) closes what was opened last, a sheet or a page one step further in,
 * instead of leaving the app. In the browser there is one extra entry in the history as long as anything is open; going back uses it up.
 * The App asks closeTop() from its own back key.
 */
type Close = () => void
const open: Close[] = []
/** `guard`: the extra entry is there. `stepping`: it is being taken away again, and the browser has not answered yet. */
let guard = false, stepping = false

const inBrowser = () => typeof window !== 'undefined' && typeof history !== 'undefined' && typeof plus === 'undefined'

/** Brings the history in line with what is open. Never adds an entry while a step back is under way: the browser would then go back one too far. */
function settle(): void {
  if (!inBrowser() || stepping) return
  if (open.length && !guard) { guard = true; history.pushState({ ...history.state, over: true }, '') }
  else if (!open.length && guard) { stepping = true; history.back() }
}

/** The wheel of a system picker lies above everything the app opened itself. */
function closeWheel(): boolean {
  const cancel = document.querySelector<HTMLElement>('.uni-picker-toggle .uni-picker-action-cancel')
  cancel?.click()
  return !!cancel
}

export function closeTop(): boolean {
  const close = open.pop()
  close?.()
  return !!close
}

if (inBrowser()) {
  // The pages look after their own places (pages/index). Left to itself, the browser scrolls whenever the extra entry is used up: to where
  // the page was before it was loaded again, or to where one began to choose several pieces.
  history.scrollRestoration = 'manual'
  window.addEventListener('popstate', () => {
    guard = false
    if (stepping) stepping = false; else if (!closeWheel()) closeTop()
    settle()
  })
  // The page was loaded again while something was open: that entry leads nowhere now.
  if (history.state?.over) { guard = true; settle() }
}

/** Call when something opens; the result is called when it is gone, however it was closed. */
export function holdBack(close: Close): () => void {
  open.push(close)
  settle()
  return () => {
    const at = open.lastIndexOf(close)
    if (at < 0) return // Closed by going back.
    open.splice(at, 1)
    setTimeout(settle, 60) // Often the next thing opens in the same moment, and keeps the entry.
  }
}

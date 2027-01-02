import { type Page } from 'playwright-core'

const rule = (grown: number) => `html, body, body * { -webkit-text-size-adjust: ${grown * 100}% !important; text-size-adjust: ${grown * 100}% !important }`
/**
 * Letters so many times as large as written, on every page that is opened from now on, as a web view shows them where the phone is set to larger ones.
 * They are that large before the app starts: one that finds them larger afterwards only heeds it with the next picture on the screen. A browser does
 * this with text-size-adjust, which it only heeds on a phone.
 */
export async function enlarge(page: Page, grown: number): Promise<void> {
  await page.addInitScript((size) => {
    const add = () => { if (document.head) { const style = document.createElement('style'); style.id = 'letters'; style.textContent = size; document.head.append(style) } return !!document.head }
    if (!add()) new MutationObserver((_, watch) => { if (add()) watch.disconnect() }).observe(document, { childList: true, subtree: true })
  }, rule(grown))
}
/** The letters are set to another size while the app is open. */
export const resize = (page: Page, grown: number): Promise<void> => page.evaluate((size) => { document.getElementById('letters')!.textContent = size }, rule(grown))

/**
 * What does not fit on the screen as it is now, one line for every fault, and nothing when all is well: words that are cut off, that stand over each other,
 * outside their button or beyond the edge of the screen, short words broken in two, and a page that is wider than the screen.
 * What can be scrolled to is not cut off, and a long name may end in dots; a word of four letters or less may not (“上装…” says nothing that “上装” does not).
 */
export const misfits = (page: Page): Promise<string[]> => page.evaluate(() => {
  interface Box { left: number, top: number, right: number, bottom: number }
  const width = document.documentElement.clientWidth, height = innerHeight, faults = new Set<string>(), seen: { el: Element, text: string, parts: Box[] }[] = []
  const common = (a: Box, b: Box): Box => ({ left: Math.max(a.left, b.left), top: Math.max(a.top, b.top), right: Math.min(a.right, b.right), bottom: Math.min(a.bottom, b.bottom) })
  const long = document.documentElement.scrollWidth
  if (long > width + 1) faults.add(`页面宽 ${long}，屏幕宽 ${width}`)

  for (const el of document.querySelectorAll<HTMLElement>('body *')) {
    const own = [...el.childNodes].filter((node) => node.nodeType === Node.TEXT_NODE && node.textContent!.trim()), style = getComputedStyle(el)
    if (!own.length || style.visibility === 'hidden' || style.opacity === '0' || style.clipPath !== 'none') continue
    const lines = own.flatMap((node) => { const range = document.createRange(); range.selectNodeContents(node); return [...range.getClientRects()] }).filter((line) => line.width > 1)
    if (!lines.length) continue
    const words: Box = { left: Math.min(...lines.map((line) => line.left)), top: Math.min(...lines.map((line) => line.top)), right: Math.max(...lines.map((line) => line.right)), bottom: Math.max(...lines.map((line) => line.bottom)) }
    const text = own.map((node) => node.textContent).join('').trim(), name = `“${text.slice(0, 16)}”`
    // The boxes around it that let nothing out. What is beyond all of one of them is not there to be seen, such as a hint that found no room, or the next card of a row.
    let room: Box = { left: 0, top: 0, right: width, bottom: height }, cut = false, scrolls = false, away = false
    for (let box: HTMLElement | null = el; box && box !== document.body && !away; box = box.parentElement) {
      const { overflowX, overflowY } = getComputedStyle(box)
      if (overflowX === 'visible' && overflowY === 'visible') continue
      const edge = box.getBoundingClientRect()
      room = common(room, edge)
      away = words.left >= edge.right - 1 || words.top >= edge.bottom - 1 || words.right <= edge.left + 1 || words.bottom <= edge.top + 1
      if (/auto|scroll/.test(overflowX + overflowY)) scrolls = true
      // A line is a little higher than its letters, so a few px more or less at the top and the bottom cut nothing.
      else if (!scrolls && (words.right > edge.right + 2 || words.left < edge.left - 2 || words.bottom > edge.bottom + 3 || words.top < edge.top - 3)) cut = true
    }
    if (away) continue
    const dots = (getComputedStyle(el.closest('uni-text') ?? el).textOverflow + style.textOverflow).includes('ellipsis'), short = text.length <= 4 && !/\s/.test(text)
    if (cut && !dots) faults.add(`被切掉：${name}`)
    if (cut && dots && short) faults.add(`短词也成了省略号：${name}`)
    if (short && new Set(lines.map((line) => Math.round(line.top / 4))).size > 1) faults.add(`短词断成两行：${name}`)
    if (!scrolls && !dots) {
      if (words.right > width + 2 && words.left < width) faults.add(`伸出屏幕：${name}`)
      const button = el.closest('uni-button')?.getBoundingClientRect()
      if (button && (words.right > button.right + 3 || words.left < button.left - 3 || words.bottom > button.bottom + 3 || words.top < button.top - 3)) faults.add(`伸出按钮：${name}`)
    }
    // Only what can really be seen counts as standing over something, not what lies under an open sheet.
    const parts = lines.map((line) => common(line, room)).filter((part) => {
      if (part.right - part.left < 4 || part.bottom - part.top < 6) return false
      const top = document.elementFromPoint((part.left + part.right) / 2, (part.top + part.bottom) / 2)
      return !!top && (el.contains(top) || top.contains(el))
    })
    if (parts.length) seen.push({ el, text: name, parts })
  }

  /** The bar it stands in that stays while the page scrolls. The page slides under such a bar, and that is no fault. */
  const bar = (el: Element): Element | null => { for (let box: Element | null = el; box; box = box.parentElement) if (/sticky|fixed/.test(getComputedStyle(box).position)) return box; return null }
  for (const [at, one] of seen.entries()) for (const other of seen.slice(at + 1)) {
    if (one.el.contains(other.el) || other.el.contains(one.el) || bar(one.el) !== bar(other.el)) continue
    for (const a of one.parts) for (const b of other.parts) {
      const both = common(a, b)
      if (both.right - both.left > 3 && both.bottom - both.top > 6) faults.add(`叠在一起：${one.text}和${other.text}`)
    }
  }
  return [...faults]
})

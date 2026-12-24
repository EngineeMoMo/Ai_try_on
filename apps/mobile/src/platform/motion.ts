/** People who ask their device for less motion get jumps instead of rides. */
export const calm = (): boolean => typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches
export const ride = (): ScrollBehavior => calm() ? 'auto' : 'smooth'

/** After another choice in a row that stays in sight while the page scrolls: its list begins right below it again, and the row does not move. */
export function toListStart(row: string): void {
  if (typeof document === 'undefined') { uni.pageScrollTo({ scrollTop: 0, duration: 0 }); return }
  const choices = document.querySelector(row), list = choices?.nextElementSibling
  if (!choices || !list) return
  const covered = Math.max(...[...document.querySelectorAll(`.page-bar, ${row}`)].map((bar) => bar.getBoundingClientRect().bottom)) + Number.parseFloat(getComputedStyle(choices).marginBottom), top = list.getBoundingClientRect().top
  if (top < covered) window.scrollBy(0, top - covered)
}

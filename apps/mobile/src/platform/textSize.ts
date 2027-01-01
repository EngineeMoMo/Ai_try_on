/**
 * In the Android App letters come out larger than written: a web view enlarges them by the font size the phone is set to, up to 1.3 times on
 * older phones and up to twice since Android 14. It enlarges the letters and the height of their lines and nothing else, so a length in px or
 * em that letters have to fit into must be told. Two numbers on the page tell the style sheets; tokens.css says what each of them is for.
 * A browser shows letters as large as they are written, and both stay 1.
 */

/** Letters that stand in a given place, in a bar or on the stage, grow this far: as large as they could be on any phone until Android 13. */
export const BAR_LIMIT = 1.3

/** What the style sheets are told where letters are `grown` times as large as written. Smaller ones do not take room away. */
export function textNumbers(grown: number): { '--text': string, '--bar-text': string } {
  const text = Math.max(1, grown)
  return { '--text': String(text), '--bar-text': String(Math.round(Math.min(1, BAR_LIMIT / text) * 10_000) / 10_000) }
}

/** Measures how much larger than written the letters are, now and whenever that changes: the font size can be set while the App is open. */
export function watchTextSize(): void {
  if (typeof document === 'undefined') return
  // An empty line nobody sees, written 100 px high.
  const line = document.createElement('div')
  line.style.cssText = 'position:absolute;left:0;top:0;width:0;visibility:hidden;font-size:100px;line-height:1'
  line.append(document.createElement('br'))
  document.body.append(line)
  let known = 0
  const measure = () => {
    const grown = Math.round(line.getBoundingClientRect().height) / 100
    if (!grown || grown === known) return
    known = grown
    for (const [name, value] of Object.entries(textNumbers(grown))) document.documentElement.style.setProperty(name, value)
  }
  measure()
  if (typeof ResizeObserver !== 'undefined') new ResizeObserver(measure).observe(line)
}

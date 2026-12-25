/**
 * The sheets that are open, the one opened last on top. Every sheet listens for keys on the whole document, so one press of Esc used to close
 * all of them at once, and Tab was pulled into the sheet underneath. A key press belongs to the top sheet only, and to one sheet only.
 */
const open: symbol[] = []
let taken: object | null = null

export interface OpenSheet {
  /** Whether this key press is for this sheet. Asking takes the press: no other sheet gets it afterwards. */
  mine(event: object): boolean
  /** Call when the sheet begins to close, so that the next press reaches the sheet below. Calling it again changes nothing. */
  leave(): void
}

export function openSheet(): OpenSheet {
  const id = Symbol('sheet')
  open.push(id)
  return {
    mine(event) {
      if (taken === event || open[open.length - 1] !== id) return false
      taken = event
      return true
    },
    leave() { const at = open.indexOf(id); if (at >= 0) open.splice(at, 1) },
  }
}

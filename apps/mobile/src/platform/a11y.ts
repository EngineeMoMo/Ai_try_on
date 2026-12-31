/**
 * Keyboard and screen-reader support for the web build.
 *
 * uni-app draws its own elements (<uni-button>, <uni-checkbox>, <uni-input> …) instead of real buttons and form fields. Left alone they
 * cannot be reached with the Tab key, have no role, announce no state, and their text boxes have no accessible name. This adds what the
 * browser would give a real control: a role, a place in the tab order, Enter/Space to press, a name for every text box, disabled and
 * checked state, and a live region for the pop-up messages. It runs only in the browser; the native App has its own accessibility layer.
 */
import { canUndo, takeOffer } from './undo'

const PRESSABLE = 'uni-button, .uni-modal__btn'
/** The page's structure, so a screen-reader user can jump between the header, the menu, the main content and the headings. */
const STRUCTURE = '.side, .side .main-nav, .bottom-nav, .workspace > .main, .demo-banner, .title, .section-title, .modal-title, .empty-title'
/** The browser's own date field that uni-app lays over a date picker on a computer. */
const DATE_FIELD = '.uni-picker-system_input'
const WATCHED = `${PRESSABLE}, ${DATE_FIELD}, uni-checkbox, uni-input, uni-textarea, uni-image, uni-toast, uni-modal, ${STRUCTURE}`

const isDisabled = (el: Element) => el.hasAttribute('disabled') && el.getAttribute('disabled') !== 'false'
/** uni-app keeps a closed confirmation in the page (hidden), so "is there a confirmation" must look at what is shown. */
export function openConfirmation(): Element | null {
  for (const modal of Array.from(document.querySelectorAll('uni-modal'))) {
    const style = getComputedStyle(modal)
    if (modal.getClientRects().length && style.display !== 'none' && style.visibility !== 'hidden' && !Array.from(modal.classList).some((c) => c.includes('leave'))) return modal // fading out counts as closed
  }
  return null
}
const textOf = (el: Element | null | undefined) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim()

function enhancePressable(el: Element): void {
  if (!el.hasAttribute('role')) el.setAttribute('role', 'button')
  const disabled = isDisabled(el)
  el.setAttribute('tabindex', disabled ? '-1' : '0')
  if (disabled) el.setAttribute('aria-disabled', 'true'); else el.removeAttribute('aria-disabled')
}

function enhanceCheckbox(el: Element): void {
  el.setAttribute('role', 'checkbox')
  el.setAttribute('tabindex', isDisabled(el) ? '-1' : '0')
  el.setAttribute('aria-checked', el.querySelector('.uni-checkbox-input-checked') ? 'true' : 'false')
  const named = el.closest('label')
  if (named && !el.hasAttribute('aria-label')) el.setAttribute('aria-label', textOf(named))
}

/** The text box inside a <uni-input> gets the name that was put on the wrapper, or else the visible label of its form row. */
function enhanceField(host: Element): void {
  const control = host.querySelector('input, textarea')
  if (!control) return
  const name = host.getAttribute('aria-label') || textOf(host.closest('.field')?.querySelector('.field-label')) || host.getAttribute('placeholder') || ''
  if (name && !control.hasAttribute('aria-label')) control.setAttribute('aria-label', name)
}

function enhanceImage(host: Element): void {
  const label = host.getAttribute('aria-label')
  if (label && !host.hasAttribute('role')) host.setAttribute('role', 'img')
  host.querySelectorAll('img').forEach((img) => { if (!img.hasAttribute('alt')) img.setAttribute('alt', '') }) // named by the wrapper, or decorative
}

function enhanceStructure(el: Element): void {
  const set = (role: string, label?: string, level?: string) => {
    if (!el.hasAttribute('role')) el.setAttribute('role', role)
    if (label && !el.hasAttribute('aria-label')) el.setAttribute('aria-label', label)
    if (level) el.setAttribute('aria-level', level)
  }
  if (el.matches('.side')) set('banner')
  else if (el.matches('.side .main-nav')) set('navigation', '主导航')
  else if (el.matches('.bottom-nav')) set('navigation', '主导航（手机）')
  else if (el.matches('.workspace > .main')) set('main')
  else if (el.matches('.demo-banner')) set('region', '示例衣橱说明')
  else if (el.matches('.title')) set('heading', undefined, Array.from(document.querySelectorAll<HTMLElement>('.main .title')).find((title) => title.offsetParent !== null) === el ? '1' : '2')
  else if (el.matches('.section-title, .modal-title')) set('heading', undefined, '2')
  else if (el.matches('.empty-title')) set('heading', undefined, '2')
}

function enhance(el: Element): void {
  if (el.matches(STRUCTURE)) enhanceStructure(el)
  else if (el.matches(PRESSABLE)) enhancePressable(el)
  else if (el.matches('uni-checkbox')) enhanceCheckbox(el)
  else if (el.matches('uni-input, uni-textarea')) enhanceField(el)
  else if (el.matches('uni-image')) enhanceImage(el)
  else if (el.matches(DATE_FIELD)) el.setAttribute('aria-label', textOf(el.closest('uni-picker')))
  else if (el.matches('uni-toast')) { el.setAttribute('role', 'status'); el.setAttribute('aria-live', 'polite'); el.setAttribute('aria-atomic', 'true') }
  else if (el.matches('uni-modal')) {
    el.setAttribute('role', 'alertdialog'); el.setAttribute('aria-modal', 'true')
    const text = textOf(el.querySelector('.uni-modal__bd, .uni-modal__hd'))
    if (text) el.setAttribute('aria-label', text.slice(0, 120)) // the box is reused, so refresh the name each time
    el.querySelectorAll('.uni-modal__btn').forEach(enhancePressable)
    focusConfirmation(el)
  }
}

/** A confirmation takes the keyboard focus, like a real dialog. Its buttons may not exist yet, and it may still be fading in, so try for a moment. */
function focusConfirmation(modal: Element, tries = 20): void {
  const primary = modal.querySelector<HTMLElement>('.uni-modal__btn_primary') ?? modal.querySelector<HTMLElement>('.uni-modal__btn')
  if (primary && openConfirmation() === modal) { enhancePressable(primary); primary.focus(); if (document.activeElement === primary) return }
  if (tries > 0) setTimeout(() => focusConfirmation(modal, tries - 1), 40)
}

function scan(root: Element): void {
  if (root.matches(WATCHED)) enhance(root)
  root.querySelectorAll(WATCHED).forEach(enhance)
  const host = root.closest('uni-input, uni-textarea')
  if (host) enhanceField(host)
  const image = root.closest('uni-image')
  if (image) enhanceImage(image)
}

/** The pop-up list of a <picker>: exposed as a listbox, reachable with the arrow keys. Set up when it opens (its items are plain <div>s). */
let pickerOpener: HTMLElement | null = null
function openPickerList(): void {
  const list = Array.from(document.querySelectorAll<HTMLElement>('.uni-picker-select')).find((el) => el.offsetParent !== null)
  if (!list) return
  list.setAttribute('role', 'listbox'); list.setAttribute('aria-label', '请选择')
  const items = Array.from(list.querySelectorAll<HTMLElement>('.uni-picker-item'))
  items.forEach((item) => { item.setAttribute('role', 'option'); item.setAttribute('tabindex', '-1'); item.setAttribute('aria-selected', item.classList.contains('selected') ? 'true' : 'false') })
  ;(items.find((item) => item.classList.contains('selected')) ?? items[0])?.focus()
}
function closePickerList(select?: HTMLElement): void {
  if (select) select.click(); else document.querySelector<HTMLElement>('.uni-picker-action-cancel')?.click()
  const back = pickerOpener; pickerOpener = null
  setTimeout(() => back?.focus(), 60)
}

/**
 * uni-app's own confirmation box listens for the key RELEASE (Enter = confirm, Esc = cancel) on the whole document. A control activated by
 * pressing Enter would therefore open a confirmation and have its own key release confirm it at once, deleting things unasked. So the release
 * of a key this module has already acted on is not passed on.
 */
let handledKey = ''
export const handled = (event: KeyboardEvent): void => { handledKey = event.key }

function onKeydown(event: KeyboardEvent): void {
  const target = event.target
  if (!(target instanceof Element)) return
  if (handledKey && event.key !== handledKey) handledKey = ''
  // While something can be taken back, Ctrl+Z does it: the bar is far down in the tab order and does not stay for long. A text field keeps its own.
  if ((event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === 'z' && canUndo() && !target.matches('input, textarea')) { event.preventDefault(); takeOffer(); return }
  if (target.matches('.uni-picker-item')) {
    const items = Array.from(target.parentElement?.querySelectorAll<HTMLElement>('.uni-picker-item') ?? []), at = items.indexOf(target as HTMLElement)
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); items[Math.max(0, Math.min(items.length - 1, at + (event.key === 'ArrowDown' ? 1 : -1)))]?.focus() }
    else if (event.key === 'Home' || event.key === 'End') { event.preventDefault(); items[event.key === 'Home' ? 0 : items.length - 1]?.focus() }
    else if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); handled(event); closePickerList(target as HTMLElement) }
    else if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); handled(event); closePickerList() }
    return
  }
  if (target.matches('uni-button') && target.closest('uni-picker') && (event.key === 'Enter' || event.key === ' ')) {
    const date = target.closest('uni-picker')!.querySelector<HTMLInputElement>(DATE_FIELD)
    if (date) { event.preventDefault(); handled(event); try { date.showPicker() } catch { date.focus() } return } // uni-app opens it for the mouse only.
    pickerOpener = target as HTMLElement
    setTimeout(openPickerList, 120) // after the pick-list has been shown by the click below
  }
  if (target.matches(PRESSABLE) && (event.key === 'Enter' || event.key === ' ')) {
    event.preventDefault() // Space must not scroll the page
    handled(event)
    if (!isDisabled(target)) (target as HTMLElement).click()
    return
  }
  if (target.matches('uni-checkbox') && event.key === ' ') { event.preventDefault(); handled(event); if (!isDisabled(target)) (target as HTMLElement).click(); return }
  const modal = openConfirmation()
  if (modal && event.key === 'Escape') {
    const cancel = modal.querySelector<HTMLElement>('.uni-modal__btn_default')
    if (cancel) { event.preventDefault(); event.stopPropagation(); handled(event); cancel.click() }
    return
  }
  if (modal && event.key === 'Tab') { // keep Tab inside the confirmation
    const items = Array.from(modal.querySelectorAll<HTMLElement>('.uni-modal__btn')).filter((b) => !isDisabled(b))
    if (!items.length) return
    const at = items.indexOf(document.activeElement as HTMLElement), next = event.shiftKey ? (at <= 0 ? items.length - 1 : at - 1) : (at === items.length - 1 ? 0 : at + 1)
    event.preventDefault(); items[next]!.focus()
  }
}

let installed = false
export function initAccessibility(): void {
  if (installed || typeof document === 'undefined' || typeof MutationObserver === 'undefined') return
  installed = true
  const start = () => {
    scan(document.body)
    new MutationObserver((records) => {
      for (const record of records) {
        if (record.type === 'childList') record.addedNodes.forEach((node) => { if (node instanceof Element) scan(node) })
        else if (record.target instanceof Element) {
          // The same <uni-modal> is shown again and again; each time it appears it must take the focus again.
          if (record.target.tagName === 'UNI-MODAL') { if (openConfirmation() === record.target && !record.target.contains(document.activeElement)) { enhance(record.target) } continue }
          const checkbox = record.target.closest('uni-checkbox')
          if (checkbox) enhanceCheckbox(checkbox)
          else if (record.target.matches(PRESSABLE)) enhancePressable(record.target)
          else if (record.target.matches('.profile')) record.target.querySelectorAll('.title').forEach(enhanceStructure) // On a phone the list makes room for one setting, whose name is then the title of the page.
        }
      }
    }).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['disabled', 'class', 'style'] })
  }
  if (document.body) start(); else document.addEventListener('DOMContentLoaded', start, { once: true })
  document.addEventListener('keydown', onKeydown, true)
  document.addEventListener('keyup', (event) => { if (handledKey && event.key === handledKey) { handledKey = ''; event.stopPropagation() } }, true)
}

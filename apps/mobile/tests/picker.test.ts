import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { browserChoose } from '../src/platform/media'

/** The page as the picker sees it: one hidden file field, and the touches and keys that reach the window. */
function page() {
  const listeners = new Map<string, Set<() => void>>()
  const input: { files: File[], onchange?: () => void, oncancel?: () => void, onerror?: () => void, removed: boolean, clicked: boolean, [key: string]: unknown } = {
    files: [], removed: false, clicked: false, style: {},
    setAttribute: () => undefined, click() { input.clicked = true }, remove() { input.removed = true },
  }
  vi.stubGlobal('document', { createElement: () => input, body: { appendChild: () => undefined } })
  vi.stubGlobal('window', {
    addEventListener: (name: string, listener: () => void) => { if (!listeners.has(name)) listeners.set(name, new Set()); listeners.get(name)!.add(listener) },
    removeEventListener: (name: string, listener: () => void) => { listeners.get(name)?.delete(listener) },
  })
  return { input, touch: (name = 'pointerdown') => listeners.get(name)?.forEach((listener) => listener()), watched: () => [...listeners.values()].reduce((sum, set) => sum + set.size, 0) }
}
const photo = { name: 'shirt.jpg' } as File
/** What the promise has given so far; `undefined` while it is still open. */
function outcome(promise: Promise<File[]>) { const seen: { files?: File[] } = {}; void promise.then((files) => { seen.files = files }); return seen }

describe('选照片或文件', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

  it('选了：交回选中的文件，不再留意页面', async () => {
    const browser = page(), seen = outcome(browserChoose('image/jpeg', true))
    expect(browser.input.clicked).toBe(true)
    await vi.advanceTimersByTimeAsync(5000)
    browser.input.files = [photo]; browser.input.onchange!()
    await vi.advanceTimersByTimeAsync(0)
    expect(seen.files).toEqual([photo]); expect(browser.input.removed).toBe(true); expect(browser.watched()).toBe(0)
  })

  it('浏览器说了“取消”：马上结束，什么都没选', async () => {
    const browser = page(), seen = outcome(browserChoose('image/jpeg', true))
    browser.input.oncancel!()
    await vi.advanceTimersByTimeAsync(0)
    expect(seen.files).toEqual([]); expect(browser.watched()).toBe(0)
  })

  it('旧浏览器取消时什么都不说：回到页面点一下，稍后就当作没选，按钮不会一直不能用', async () => {
    const browser = page(), seen = outcome(browserChoose('image/jpeg', true))
    await vi.advanceTimersByTimeAsync(60_000) // However long the picker stays open, nothing happens by itself.
    expect(seen.files).toBeUndefined()
    browser.touch()
    await vi.advanceTimersByTimeAsync(1400); expect(seen.files).toBeUndefined()
    await vi.advanceTimersByTimeAsync(200); expect(seen.files).toEqual([])
    expect(browser.input.removed).toBe(true); expect(browser.watched()).toBe(0)
  })

  it('键盘也算：回到页面按了键，同样结束', async () => {
    const browser = page(), seen = outcome(browserChoose('.csv', false))
    await vi.advanceTimersByTimeAsync(1000)
    browser.touch('keydown')
    await vi.advanceTimersByTimeAsync(1500)
    expect(seen.files).toEqual([])
  })

  it('选好的文件比点击晚一点才到：仍然收下，不会被当成取消', async () => {
    const browser = page(), seen = outcome(browserChoose('image/jpeg', true))
    await vi.advanceTimersByTimeAsync(3000)
    browser.touch(); browser.touch()
    await vi.advanceTimersByTimeAsync(800)
    browser.input.files = [photo]; browser.input.onchange!()
    await vi.advanceTimersByTimeAsync(5000)
    expect(seen.files).toEqual([photo])
  })

  it('打开选择窗口的那一下点击（或连点）不算数', async () => {
    const browser = page(), seen = outcome(browserChoose('image/jpeg', true))
    browser.touch(); await vi.advanceTimersByTimeAsync(300); browser.touch()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(seen.files).toBeUndefined()
  })
})

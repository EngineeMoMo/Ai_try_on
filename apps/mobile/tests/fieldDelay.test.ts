import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { isFieldCode, withoutFieldDelay } from '../fieldDelay'

const require = createRequire(import.meta.url)
const MANIFEST = require.resolve('@dcloudio/uni-h5/package.json')
/** The file that the build takes for the browser. */
const FILE = join(dirname(MANIFEST), (JSON.parse(readFileSync(MANIFEST, 'utf8')) as { module: string }).module)
const SOURCE = readFileSync(FILE, 'utf8')

/** One function of the framework's file, as text. */
function part(code: string, name: string): string {
  const from = code.indexOf(`\nfunction ${name}(`), to = code.indexOf('\n}\n', from)
  if (from < 0 || to < 0) throw new Error(`The framework's file has no function ${name}.`)
  return code.slice(from, to + 3)
}
type Sync = (props: object, state: object, emit: (name: string, value: string) => void, trigger: () => void, field: object) => { triggerInput: (event: object, detail: { value: string }, force?: boolean) => void }
/** The framework's own way from a field to the page, run from its text; what the page is handed is kept in `sent`. */
function field(code: string) {
  const sent: string[] = [], mounting: Array<() => void> = []
  const quiet = Object.assign(() => undefined, { cancel() {} })
  // The text that is run here is the framework's own file from node_modules: running it is the point of the test.
  const make = new Function('debounce', 'watch', 'onBeforeMount', 'getValueString', `${part(code, 'throttle')}\n${part(code, 'useValueSync')}\nreturn useValueSync`) as (...given: unknown[]) => Sync
  const sync = make(() => quiet, () => undefined, (run: () => void) => mounting.push(run), (value: unknown) => String(value ?? ''))
  const { triggerInput } = sync({ modelValue: '', type: 'text' }, { value: '' }, (name, value) => { if (name === 'update:modelValue') sent.push(value) }, () => undefined, { value: null })
  return { sent, type: (text: string, force = false) => triggerInput({}, { value: text }, force), mount: () => mounting.forEach((run) => run()) }
}

afterEach(() => { vi.useRealTimers() })

describe('输入框的内容马上交给页面', () => {
  it('框架里只有一处在拖，构建时只改这一处', () => {
    const built = withoutFieldDelay(SOURCE)
    const before = SOURCE.split('\n'), after = built.split('\n')
    expect(after.length).toBe(before.length)
    expect(before.flatMap((line, at) => line === after[at] ? [] : [[line.trim(), after[at]!.trim()]])).toEqual([
      ['const triggerInputFn = throttle((event, detail) => {', 'const triggerInputFn = Object.assign((event, detail) => {'],
      ['}, 100);', '}, { cancel() {}, flush() {} });'],
    ])
  })

  it('框架那一段变了样就停下来，不会悄悄不改', () => {
    expect(() => withoutFieldDelay(withoutFieldDelay(SOURCE))).toThrow(/found 0 times/)
    expect(() => withoutFieldDelay('const triggerInputFn = throttle(send, 100);')).toThrow(/not as it was/)
    const twice = SOURCE + part(SOURCE, 'useValueSync')
    expect(() => withoutFieldDelay(twice)).toThrow(/found 2 times/)
  })

  it('认得出框架的那个文件', () => {
    expect(isFieldCode(FILE)).toBe(true)
    expect(isFieldCode('D:/app/node_modules/@dcloudio/uni-h5/dist/uni-h5.es.js?v=1a2b')).toBe(true)
    expect(isFieldCode('D:\\app\\node_modules\\@dcloudio\\uni-h5\\dist\\uni-h5.es.js')).toBe(true)
    expect(isFieldCode('/app/node_modules/@dcloudio/uni-h5/dist/uni-h5.cjs.js')).toBe(false)
    expect(isFieldCode('/app/node_modules/@dcloudio/uni-h5-vue/dist/vue.runtime.esm.js')).toBe(false)
    expect(isFieldCode('/app/src/pages/index/index.vue')).toBe(false)
  })

  it('框架原来的样子：100 毫秒内的第二次改动要等', () => {
    vi.useFakeTimers()
    const one = field(SOURCE)
    one.type('a'); one.type('ab')
    expect(one.sent).toEqual(['a'])
    vi.advanceTimersByTime(99)
    expect(one.sent).toEqual(['a'])
    vi.advanceTimersByTime(1)
    expect(one.sent).toEqual(['a', 'ab'])
  })

  it('构建以后：每一次改动都马上交出去，没有留着没做的', () => {
    vi.useFakeTimers()
    const one = field(withoutFieldDelay(SOURCE))
    one.mount()
    one.type('a'); one.type('ab'); one.type('abc', true)
    expect(one.sent).toEqual(['a', 'ab', 'abc'])
    expect(vi.getTimerCount()).toBe(0)
  })
})

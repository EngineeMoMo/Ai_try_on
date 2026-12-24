import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { PALETTE } from '../src/styles/palette'

const SRC = fileURLToPath(new URL('../src/', import.meta.url))
const read = (file: string) => readFileSync(SRC + file, 'utf8')
const sources = readdirSync(SRC, { recursive: true, encoding: 'utf8' }).map((file) => file.replaceAll('\\', '/')).filter((file) => /\.(vue|ts|css)$/.test(file))
const tokens = new Map([...read('styles/tokens.css').matchAll(/--([a-z-]+):\s*(#[0-9a-f]{6})\b/gi)].map((m) => [m[1]!, m[2]!.toUpperCase()]))

const channel = (value: number) => { const c = value / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4 }
const luminance = (hex: string) => [1, 3, 5].map((at) => channel(Number.parseInt(hex.slice(at, at + 2), 16))).reduce((sum, c, at) => sum + c * [0.2126, 0.7152, 0.0722][at]!, 0)
const contrast = (a: string, b: string) => { const [light, dark] = [luminance(tokens.get(a)!), luminance(tokens.get(b)!)].sort((x, y) => y - x) as [number, number]; return (light + 0.05) / (dark + 0.05) }

describe('一套颜色', () => {
  it('图标和控件用的颜色，与样式表里的一致', () => {
    for (const [name, value] of Object.entries(PALETTE)) expect(tokens.get(name), name).toBe(value.toUpperCase())
  })
  it('文字和底色的对比都够（WCAG AA，4.5 : 1）', () => {
    const pairs = [['ink', 'white'], ['ink', 'tile'], ['ink', 'tape'], ['ink', 'tape-soft'], ['muted', 'white'], ['muted', 'tile'], ['rail', 'white'], ['rail', 'tile'], ['white', 'rail'], ['danger', 'white'], ['success', 'white'], ['warn-ink', 'tape-soft']] as const
    for (const [text, ground] of pairs) expect(contrast(text, ground), `${text} on ${ground}`).toBeGreaterThanOrEqual(4.5)
  })
  it('旧版的颜色没有残留', () => {
    for (const file of sources) expect(read(file).match(/#(172337|287565|344b9b|566479|a9374b|e3e8ef|e6ebf8|f8fafc)\b/gi), file).toBeNull()
  })
})

describe('标题字体', () => {
  it('每个标题用到的字，字体文件里都有（改过标题后要重新运行 tools/assets/create-title-font.py）', () => {
    const has = new Set(read('static/fonts/yixu-title.txt'))
    // The same places as in create-title-font.py.
    const places = [/class="(?:[\w-]+ )*(?:title|empty-title|modal-title|look-title|canvas-title)(?: [\w-]+)*"[^>]*>(.*?)<\/(?:text|view)>/gs, /<ModalSheet\b[^>]*?\btitle="([^"]*)"/gs, /:title="([^"]*)"/gs]
    let titles = 0
    for (const file of sources.filter((name) => name.endsWith('.vue'))) for (const place of places) for (const [, text] of read(file).matchAll(place)) {
      titles++
      expect([...text!].filter((c) => c.codePointAt(0)! >= 0x2e80 && !has.has(c)).join(''), `${file}: ${text}`).toBe('')
    }
    expect(titles).toBeGreaterThan(20)
    for (const c of '0123456789年月日') expect(has.has(c), c).toBe(true)
  })
  it('官网和手册的标题也一样', () => {
    const site = fileURLToPath(new URL('../../../site/', import.meta.url)), has = new Set(readFileSync(`${site}assets/fonts/yixu-title.txt`, 'utf8'))
    for (const page of ['index.html', 'manual/index.html']) {
      const titles = [...readFileSync(site + page, 'utf8').matchAll(/<h[12]\b[^>]*>(.*?)<\/h[12]>/gs)].map(([, text]) => text!)
      expect(titles.length, page).toBeGreaterThan(5)
      for (const text of titles) expect([...text].filter((c) => c.codePointAt(0)! >= 0x2e80 && !has.has(c)).join(''), `${page}: ${text}`).toBe('')
    }
  })
  it('字体文件和它的许可放在一起', () => { expect(read('static/fonts/OFL.txt')).toContain('SIL OPEN FONT LICENSE') })
})

describe('文字的写法', () => {
  it('界面里不用间隔点把几样东西串起来', () => {
    for (const file of sources) expect(read(file).match(/[^\n]{0,20}·[^\n]{0,20}/g), file).toBeNull()
  })
})

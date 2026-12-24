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
    const pairs = [['ink', 'white'], ['ink', 'tile'], ['ink', 'fill'], ['ink', 'page'], ['white', 'ink'], ['muted', 'white'], ['muted', 'tile'], ['muted', 'fill'], ['muted', 'page'], ['brand', 'white'], ['brand', 'tile'], ['white', 'brand'], ['success', 'white'], ['warn-ink', 'warn-soft'], ['ink', 'error-soft']] as const
    for (const [text, ground] of pairs) expect(contrast(text, ground), `${text} on ${ground}`).toBeGreaterThanOrEqual(4.5)
  })
  it('用到的样式变量都有定义', () => {
    const known = new Set(sources.flatMap((file) => [...read(file).matchAll(/--([a-z-]+)'?:/g)].map((m) => m[1]!)))
    for (const file of sources) expect([...read(file).matchAll(/var\(--([a-z-]+)\)/g)].map((m) => m[1]!).filter((name) => !known.has(name)), file).toEqual([])
  })
  it('旧版的颜色没有残留', () => {
    for (const file of sources) expect(read(file).match(/#(172337|287565|344b9b|566479|a9374b|e3e8ef|e6ebf8|f8fafc|16243a|1d2f57|2b6e54|53627a|6b4a08|8794a8|b3293d|dfe5ea|e4eaf3|e9b73b|eef2f5|fbf3dd)\b/gi), file).toBeNull()
  })
})

describe('文字的写法', () => {
  it('界面里不用间隔点把几样东西串起来', () => {
    for (const file of sources) expect(read(file).match(/[^\n]{0,20}·[^\n]{0,20}/g), file).toBeNull()
  })
})

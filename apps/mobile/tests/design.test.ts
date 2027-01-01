import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { constants, inflateSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { PALETTE } from '../src/styles/palette'

const SRC = fileURLToPath(new URL('../src/', import.meta.url))
const read = (file: string) => readFileSync(SRC + file, 'utf8')
const sources = readdirSync(SRC, { recursive: true, encoding: 'utf8' }).map((file) => file.replaceAll('\\', '/')).filter((file) => /\.(vue|ts|css)$/.test(file))
/** tokens.css names every colour for the day, then for the night; at night what lies over the page is lighter, and clothes keep a sheet of the day. */
const [daySheet, nightSheet] = read('styles/tokens.css').split('@media (prefers-color-scheme: dark)') as [string, string]
const part = (text: string, selector: string) => { const at = text.indexOf(selector); if (at < 0) throw new Error(`tokens.css 里没有 ${selector}`); return text.slice(at, text.indexOf('}', at)) }
const colours = (text: string) => new Map([...text.matchAll(/--([a-z-]+):\s*(#[0-9a-f]{6})(?![0-9a-f])/gi)].map((m) => [m[1]!, m[2]!.toUpperCase()]))
const said = (text: string) => new Map([...text.matchAll(/--([a-z-]+):\s*([^;]+);/g)].map((m) => [m[1]!, m[2]!.trim()]))
const tokens = colours(part(daySheet, 'page, :root')), night = colours(part(nightSheet, 'page, :root')), raised = new Map([...night, ...colours(part(nightSheet, '.raised'))])

const channel = (value: number) => { const c = value / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4 }
const luminance = (hex: string) => [1, 3, 5].map((at) => channel(Number.parseInt(hex.slice(at, at + 2), 16))).reduce((sum, c, at) => sum + c * [0.2126, 0.7152, 0.0722][at]!, 0)
const contrast = (a: string, b: string, set = tokens) => { const [light, dark] = [luminance(set.get(a)!), luminance(set.get(b)!)].sort((x, y) => y - x) as [number, number]; return (light + 0.05) / (dark + 0.05) }

const PAIRS = [['ink', 'white'], ['ink', 'tile'], ['ink', 'fill'], ['ink', 'page'], ['white', 'ink'], ['white', 'ink-hover'], ['ink', 'fill-hover'], ['muted', 'white'], ['muted', 'tile'], ['muted', 'fill'], ['muted', 'page'], ['hint', 'white'], ['hint', 'tile'], ['hint', 'fill'], ['brand', 'white'], ['brand', 'tile'], ['white', 'brand'], ['brand-deep', 'fill'], ['success', 'white'], ['ok-ink', 'ok-soft'], ['warn-ink', 'warn-soft'], ['ink', 'error-soft'], ['error-ink', 'error-soft']] as const

describe('一套颜色', () => {
  it('图标和控件用的颜色，与样式表里的一致', () => {
    for (const [name, value] of Object.entries(PALETTE)) expect(tokens.get(name), name).toBe(value.toUpperCase())
  })
  it('文字和底色的对比都够（WCAG AA，4.5 : 1）', () => {
    for (const [text, ground] of PAIRS) expect(contrast(text, ground), `${text} on ${ground}`).toBeGreaterThanOrEqual(4.5)
  })
  it('深色模式下对比也够：页面上，以及盖在页面上的窗口和菜单里', () => {
    for (const [name, set] of [['页面', night], ['窗口', raised]] as const) for (const [text, ground] of PAIRS) expect(contrast(text, ground, set), `${name}：${text} on ${ground}`).toBeGreaterThanOrEqual(4.5)
  })
  it('深色模式给每种颜色都定了值；放衣服的地方保持白天的颜色', () => {
    const day = said(part(daySheet, 'page, :root')), dark = said(part(nightSheet, 'page, :root')), sheet = said(part(nightSheet, '.daylight'))
    const named = [...day.keys()].filter((name) => /^#|^0 /.test(day.get(name)!))
    expect(named.length).toBeGreaterThan(25)
    for (const name of named) { expect(dark.has(name), `深色没有 ${name}`).toBe(true); expect(sheet.get(name), `白天的 ${name}`).toBe(day.get(name)) }
    expect(dark.get('color-scheme') ?? part(nightSheet, 'page, :root')).toContain('dark')
  })
  it('深色模式只在浏览器里：App 的状态栏和系统对话框不跟着变，页面也保持浅色', () => {
    expect(daySheet.trimEnd().endsWith('/* #ifdef H5 */')).toBe(true); expect(nightSheet.trimEnd().endsWith('/* #endif */')).toBe(true)
  })
  it('高对比度下每种颜色都换成系统给的颜色，一个也不漏；白天和深色的主题都用这一份', () => {
    const at = nightSheet.indexOf('@media (forced-colors: active)'), day = said(part(daySheet, 'page, :root')), given = said(part(nightSheet.slice(at), 'page, :root'))
    expect(at).toBeGreaterThan(nightSheet.indexOf('.daylight')) // Of two rules that fit alike the later one counts, and a dark contrast theme is also a dark look.
    for (const name of [...day.keys()].filter((name) => /^#|^0 /.test(day.get(name)!))) expect(given.get(name), `高对比度没有 ${name}`).toMatch(/^(CanvasText|Canvas|GrayText|transparent|0 0 0 1px CanvasText)$/)
    expect(part(nightSheet.slice(at), 'page, :root')).toContain('forced-color-adjust: none') // Or else the browser puts its own colours over these.
  })
  it('用到的样式变量都有定义', () => {
    const known = new Set(sources.flatMap((file) => [...read(file).matchAll(/--([a-z-]+)'?:/g)].map((m) => m[1]!)))
    for (const file of sources) expect([...read(file).matchAll(/var\(--([a-z-]+)\)/g)].map((m) => m[1]!).filter((name) => !known.has(name)), file).toEqual([])
  })
  it('颜色只写在 tokens.css 里：样式里不再有写死的灰色，深色模式才换得全', () => {
    const fixed = /(?:color|background|border[a-z-]*|box-shadow|outline):[^;}]*#[0-9a-f]{3,8}\b[^;}]*/gi
    /* What stays the same by day and by night: writing and veils laid over a photo, the sheet under a cut-out, the signs of the shops. */
    const allowed = /#fff\b|#000000a6|#ffffffe6|#ffffffb3|#ffffff24|#00000030|#0000001f|#00000080|#e4e4e4|#D71A12|#DB0030|#232F3E|#C74300/i
    for (const file of sources.filter((name) => name !== 'styles/tokens.css' && !name.endsWith('.ts'))) expect((read(file).match(fixed) ?? []).filter((rule) => !allowed.test(rule)), file).toEqual([])
  })
  it('图标是镂空的，颜色跟着所在的地方走', () => {
    expect(read('components/AppIcon.vue')).toContain('var(--${tone})'); expect(read('styles/app.css')).toMatch(/\.app-icon \{[^}]*mask: var\(--icon\)/)
  })
  it('旧版的颜色没有残留', () => {
    for (const file of sources) expect(read(file).match(/#(172337|287565|344b9b|566479|a9374b|e3e8ef|e6ebf8|f8fafc|16243a|1d2f57|2b6e54|53627a|6b4a08|8794a8|b3293d|dfe5ea|e4eaf3|e9b73b|eef2f5|fbf3dd)\b/gi), file).toBeNull()
  })
})

describe('装到主屏幕以后，打开时的那一屏', () => {
  const APP = fileURLToPath(new URL('../', import.meta.url))
  const page = readFileSync(APP + 'index.html', 'utf8'), manifest = JSON.parse(readFileSync(APP + 'public/manifest.webmanifest', 'utf8')) as Record<string, unknown>
  const ground = { light: tokens.get('white')!, dark: night.get('white')! }
  /** Width, height and the colour of the first dot of a picture, without unpacking all of it. */
  function picture(file: string) {
    const data = readFileSync(file), parts: Buffer[] = []
    for (let at = 8; at < data.length;) { const length = data.readUInt32BE(at); if (data.toString('latin1', at + 4, at + 8) === 'IDAT') parts.push(data.subarray(at + 8, at + 8 + length)); at += 12 + length }
    const dots = inflateSync(Buffer.concat(parts).subarray(0, 512), { finishFlush: constants.Z_SYNC_FLUSH })
    return { width: data.readUInt32BE(16), height: data.readUInt32BE(20), first: '#' + dots.subarray(1, 4).toString('hex').toUpperCase() }
  }
  it('底色和页面一样：白天白，晚上深；浏览器顶上那一条也是', () => {
    expect(String(manifest.background_color).toUpperCase()).toBe(ground.light); expect(String(manifest.theme_color).toUpperCase()).toBe(ground.light)
    expect(manifest.color_scheme_dark).toEqual({ background_color: ground.dark, theme_color: ground.dark })
    for (const [scheme, colour] of Object.entries(ground)) expect(page).toContain(`<meta name="theme-color" content="${colour}" media="(prefers-color-scheme: ${scheme})" />`)
  })
  it('iPhone 和 iPad 的启动图：每种屏幕白天、晚上各一张，大小和屏幕一个像素不差', () => {
    const links = [...page.matchAll(/<link rel="apple-touch-startup-image" href="\/startup\/([^"]+)" media="\(device-width: (\d+)px\) and \(device-height: (\d+)px\) and \(-webkit-device-pixel-ratio: (\d)\) and \(orientation: (portrait|landscape)\) and \(prefers-color-scheme: (light|dark)\)" \/>/g)]
    expect(links.length).toBe((page.match(/apple-touch-startup-image/g) ?? []).length)
    expect(links.length).toBeGreaterThanOrEqual(40)
    const screens = new Map<string, string[]>()
    for (const [, name, width, height, density, turn, scheme] of links as unknown as [string, string, string, string, string, 'portrait' | 'landscape', 'light' | 'dark'][]) {
      const file = APP + 'public/startup/' + name
      expect(existsSync(file), name).toBe(true)
      const [across, down] = (turn === 'portrait' ? [width, height] : [height, width]).map((points) => Number(points) * Number(density))
      expect(picture(file), name).toEqual({ width: across, height: down, first: ground[scheme] })
      const screen = `${width}x${height}@${density} ${turn}`
      screens.set(screen, [...(screens.get(screen) ?? []), scheme])
    }
    for (const [screen, schemes] of screens) expect(schemes.sort(), screen).toEqual(['dark', 'light'])
    expect(readdirSync(APP + 'public/startup').length).toBe(links.length)
  })
})

describe('文字的写法', () => {
  it('界面里不用间隔点把几样东西串起来', () => {
    for (const file of sources) expect(read(file).match(/[^\n]{0,20}·[^\n]{0,20}/g), file).toBeNull()
  })
})

describe('固定在顶上的提示', () => {
  it('页面里停在顶部的部分都给它让出地方：位置里都有 --pinned', () => {
    const heads: string[] = [], forgotten: string[] = []
    for (const file of sources.filter((name) => /\.(vue|css)$/.test(name))) {
      for (const [, selector, block] of read(file).replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
        const top = block!.match(/(?:^|[;\s])top:\s*([^;]+)/)?.[1]
        // A head is what sticks to the top, or what counts its place from the bar of the page.
        if (top === undefined || !(/position:\s*sticky/.test(block!) || top.includes('var(--bar)'))) continue
        const name = `${file} ${selector!.trim()}`
        if (name.endsWith('.update-banner')) { expect(top.trim()).toBe('0'); continue }
        heads.push(name)
        if (!top.includes('var(--pinned)')) forgotten.push(name)
      }
    }
    expect(forgotten).toEqual([])
    expect(heads.length).toBeGreaterThanOrEqual(8)
  })
})

describe('旧手机也认得的样式', () => {
  /**
   * Writing a property twice lets an old browser keep the first value when it does not know the second. That only works while the
   * second has no var() or env() in it: such a value is checked when it is used, not when it is read, so the browser has thrown the
   * first one away by then and sets nothing. The outfit stage had no height that way on phones without the `dvh` unit.
   */
  it('一条规则里同一个属性写两遍时，后一遍不带 var() 和 env()：带了，旧浏览器不认后一遍，也不会退回前一遍', () => {
    const declarations = (block: string) => {
      const found: string[] = []
      let depth = 0, from = 0
      for (let at = 0; at < block.length; at++) {
        const sign = block[at]
        if (sign === '(') depth++; else if (sign === ')') depth--; else if (sign === ';' && !depth) { found.push(block.slice(from, at)); from = at + 1 }
      }
      return [...found, block.slice(from)]
    }
    const twice = (sheet: string) => [...sheet.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/\{([^{}]*)\}/g)].flatMap(([, block]) => {
      const seen = new Set<string>()
      return declarations(block!).flatMap((one) => {
        const colon = one.indexOf(':'), name = one.slice(0, colon).trim().toLowerCase()
        if (colon < 0 || !name || name.startsWith('--')) return []
        const again = seen.has(name) && /\b(var|env)\(/.test(one.slice(colon))
        seen.add(name)
        return again ? [`${name}:${one.slice(colon + 1)}`] : []
      })
    })
    expect(twice('.a { height: 100vh; height: calc(100dvh - var(--bar)); }')).toEqual(['height: calc(100dvh - var(--bar))'])
    expect(twice('.a { height: calc(100vh - var(--bar)); } @supports (height: 100dvh) { .a { height: calc(100dvh - var(--bar)); } }')).toEqual([])
    expect(twice('.a { width: 10px; width: min(10px, 2vw); --x: 1; --x: var(--y); }')).toEqual([])
    const sheets = sources.filter((file) => /\.(vue|css)$/.test(file))
    expect(sheets.length).toBeGreaterThan(40)
    for (const file of sheets) {
      const text = read(file)
      expect((file.endsWith('.css') ? [text] : [...text.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map((style) => style[1]!)).flatMap(twice), file).toEqual([])
    }
  })
})

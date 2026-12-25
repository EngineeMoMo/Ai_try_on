/**
 * Render the app's icons from the one drawing in apps/mobile/src/static/brand/icon.svg:
 *
 *     node tools/assets/create-icons.mjs
 *
 * Run it when that file changes. Uses the locally installed Edge or Chrome through playwright-core.
 * It also draws the pictures that an iPhone or iPad shows while the app starts from the home screen, and lists them in index.html.
 */
import { copyFileSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const BRAND = join(ROOT, 'apps/mobile/src/static/brand'), ICONS = join(ROOT, 'apps/mobile/public/icons'), SITE = join(ROOT, 'site/assets'), ADMIN = join(ROOT, 'services/api/app/adminui')
const STARTUP = join(ROOT, 'apps/mobile/public/startup'), INDEX = join(ROOT, 'apps/mobile/index.html')
/**
 * An iPhone or iPad shows a picture while an app from the home screen starts, and only one that fits its screen to the pixel. Without one
 * the screen is white, at night too. Width and height in points and the density, as the device itself reports them; several models share
 * a size. A model with a new size needs a line here, until then it starts on white as before.
 */
const SCREENS = [
  [320, 568, 2], [375, 667, 2], [414, 736, 3], [375, 812, 3], [414, 896, 2], [414, 896, 3], [390, 844, 3], [428, 926, 3], [393, 852, 3], [430, 932, 3], [402, 874, 3], [440, 956, 3], [420, 912, 3],
  [744, 1133, 2], [768, 1024, 2], [810, 1080, 2], [820, 1180, 2], [834, 1112, 2], [834, 1194, 2], [834, 1210, 2], [1024, 1366, 2], [1032, 1376, 2],
]
/** The page as it is before anything is on it: tokens.css, --white by day and by night. The manifest and the theme-color lines say the same. */
const GROUND = { light: '#FFFFFF', dark: '#191919' }
/** A tablet is also held on its side. */
const turns = (width) => (width >= 700 ? ['portrait', 'landscape'] : ['portrait'])
const START = '    <!-- Pictures for the start on iPhone and iPad. Written by tools/assets/create-icons.mjs; change them there. -->', END = '    <!-- End of the pictures for the start. -->'
const rounded = readFileSync(join(BRAND, 'icon.svg'), 'utf8')
/** Phones cut their own shape out of these, so the ground reaches every edge; a maskable icon also keeps the mark inside the inner 80 %. */
const square = rounded.replace(' rx="115"', '')
const maskable = square.replace('scale(.375)', 'scale(.31)')
if (square === rounded || maskable === square) throw new Error('icon.svg has changed its structure; adapt the two replacements above.')

let browser
for (const channel of ['msedge', 'chrome']) { try { browser = await chromium.launch({ channel }); break } catch { /* next */ } }
if (!browser) throw new Error('Edge or Chrome is required.')
const page = await browser.newPage()
async function render(svg, size, file) {
  await page.setViewportSize({ width: size, height: size })
  await page.setContent(`<style>*{margin:0}svg{display:block;width:${size}px;height:${size}px}</style>${svg}`)
  writeFileSync(file, await page.screenshot({ omitBackground: true }))
  console.log('wrote', file)
}
mkdirSync(ICONS, { recursive: true })
await render(rounded, 192, join(ICONS, 'icon-192.png'))
await render(rounded, 512, join(ICONS, 'icon-512.png'))
await render(maskable, 512, join(ICONS, 'icon-maskable-512.png'))
await render(square, 180, join(ICONS, 'apple-touch-icon.png'))

rmSync(STARTUP, { recursive: true, force: true }); mkdirSync(STARTUP, { recursive: true })
const links = []
for (const [width, height, density] of SCREENS) for (const turn of turns(width)) for (const [scheme, ground] of Object.entries(GROUND)) {
  const [across, down] = (turn === 'portrait' ? [width, height] : [height, width]).map((points) => points * density)
  const name = `${across}x${down}${scheme === 'dark' ? '-dark' : ''}.png`, mark = (width >= 700 ? 120 : 96) * density
  await page.setViewportSize({ width: across, height: down })
  await page.setContent(`<style>*{margin:0}body{height:100vh;display:grid;place-items:center;background:${ground}}svg{width:${mark}px;height:${mark}px}</style>${rounded}`)
  writeFileSync(join(STARTUP, name), await page.screenshot())
  links.push(`    <link rel="apple-touch-startup-image" href="/startup/${name}" media="(device-width: ${width}px) and (device-height: ${height}px) and (-webkit-device-pixel-ratio: ${density}) and (orientation: ${turn}) and (prefers-color-scheme: ${scheme})" />`)
}
console.log('wrote', readdirSync(STARTUP).length, 'pictures to', STARTUP)
const index = readFileSync(INDEX, 'utf8'), from = index.indexOf(START), to = index.indexOf(END)
if (from < 0 || to < from) throw new Error('index.html has lost the two comments between which the pictures for the start are listed.')
writeFileSync(INDEX, index.slice(0, from) + [START, ...links].join('\n') + '\n' + index.slice(to))
await browser.close()
copyFileSync(join(ICONS, 'icon-192.png'), join(SITE, 'icon.png'))
copyFileSync(join(ICONS, 'apple-touch-icon.png'), join(SITE, 'apple-touch-icon.png'))
for (const name of ['wordmark.svg', 'icon.svg']) for (const folder of [SITE, ADMIN]) copyFileSync(join(BRAND, name), join(folder, name))
/** The website and the admin pages show the logo as a picture, so a dark page needs one with light words. The app draws its own (BrandMark.vue). */
const day = readFileSync(join(BRAND, 'wordmark.svg'), 'utf8'), night = day.replaceAll('#1A1A1A', '#ECECEC').replaceAll('#D9291C', '#FB6558')
if (night === day || /#1A1A1A|#D9291C/i.test(night)) throw new Error('wordmark.svg has changed its colours; adapt the two replacements above.')
for (const folder of [SITE, ADMIN]) writeFileSync(join(folder, 'wordmark-dark.svg'), night)

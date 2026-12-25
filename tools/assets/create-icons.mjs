/**
 * Render the app's icons from the one drawing in apps/mobile/src/static/brand/icon.svg:
 *
 *     node tools/assets/create-icons.mjs
 *
 * Run it when that file changes. Uses the locally installed Edge or Chrome through playwright-core.
 */
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const BRAND = join(ROOT, 'apps/mobile/src/static/brand'), ICONS = join(ROOT, 'apps/mobile/public/icons'), SITE = join(ROOT, 'site/assets'), ADMIN = join(ROOT, 'services/api/app/adminui')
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
await browser.close()
copyFileSync(join(ICONS, 'icon-192.png'), join(SITE, 'icon.png'))
copyFileSync(join(ICONS, 'apple-touch-icon.png'), join(SITE, 'apple-touch-icon.png'))
for (const name of ['wordmark.svg', 'icon.svg']) for (const folder of [SITE, ADMIN]) copyFileSync(join(BRAND, name), join(folder, name))
/** The website and the admin pages show the logo as a picture, so a dark page needs one with light words. The app draws its own (BrandMark.vue). */
const day = readFileSync(join(BRAND, 'wordmark.svg'), 'utf8'), night = day.replaceAll('#1A1A1A', '#ECECEC').replaceAll('#D9291C', '#FB6558')
if (night === day || /#1A1A1A|#D9291C/i.test(night)) throw new Error('wordmark.svg has changed its colours; adapt the two replacements above.')
for (const folder of [SITE, ADMIN]) writeFileSync(join(folder, 'wordmark-dark.svg'), night)

/**
 * Render the project's simple garment drawings (SVG) to flat white-background PNGs for model evaluation:
 *   node tools/site/render-svg.mjs <outputDir>
 * Uses the locally installed Edge/Chrome through playwright-core. Illustrations are not photos: they only show that the
 * pipeline accepts a plain flat-lay-style image, not how real garment photos will look.
 */
import { mkdirSync, readFileSync, readdirSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const out = process.argv[2]
if (!out) throw new Error('usage: node tools/site/render-svg.mjs <outputDir>')
mkdirSync(out, { recursive: true })
let browser
for (const channel of ['msedge', 'chrome']) { try { browser = await chromium.launch({ channel }); break } catch { /* next */ } }
if (!browser) throw new Error('Edge or Chrome is required.')
const dir = join(ROOT, 'apps/mobile/e2e/fixtures/garments')
const page = await browser.newPage({ viewport: { width: 720, height: 920 } })
for (const file of readdirSync(dir).filter((f) => f.endsWith('.svg'))) {
  const svg = readFileSync(join(dir, file), 'utf8')
  await page.setContent(`<body style="margin:0;background:#fff;display:flex;align-items:center;justify-content:center;height:920px">${svg.replace('<svg ', '<svg style="width:640px;height:820px" ')}</body>`)
  await page.screenshot({ path: join(out, file.replace('.svg', '.png')) })
  console.log('rendered', file)
}
await browser.close()

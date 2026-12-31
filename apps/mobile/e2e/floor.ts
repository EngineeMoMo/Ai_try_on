import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { type Page } from 'playwright-core'
import { ROOT } from './server'

/**
 * A photo of one of the built-in pieces lying on a floor of blue-green boards, 900 x 1200, as PNG. Nothing else in the tests that use it has that colour,
 * so it shows whether any of the floor stayed on the garment or got onto a person. `bare` is the piece alone in the same place, to tell cloth from floor.
 */
export async function onFloor(page: Page, name: string, bare = false): Promise<Buffer> {
  const piece = readFileSync(join(ROOT, 'apps', 'mobile', 'src', 'static', 'catalog', `${name}-cut.webp`)).toString('base64')
  const url = await page.evaluate(async ([piece, bare]) => {
    const canvas = document.createElement('canvas'); canvas.width = 900; canvas.height = 1200
    const context = canvas.getContext('2d')!, image = new Image(); image.src = `data:image/webp;base64,${piece}`; await image.decode()
    const scale = Math.min(480 / image.naturalWidth, 1040 / image.naturalHeight), width = image.naturalWidth * scale, height = image.naturalHeight * scale
    if (!bare) {
      context.fillStyle = 'hsl(178 60% 18%)'; context.fillRect(0, 0, 900, 1200)
      for (let row = 0; row < 16; row++) for (let x = -(row % 3) * 110; x < 900; x += 330) {
        context.fillStyle = `hsl(178 55% ${31 + (row * 5 + x) % 9}%)`; context.fillRect(x, row * 76, 327, 73)
      }
      context.shadowColor = 'rgba(0, 0, 0, .4)'; context.shadowBlur = 16; context.shadowOffsetY = 6
    }
    context.drawImage(image, (900 - width) / 2, (1200 - height) / 2, width, height)
    if (!bare) {
      const photo = context.getImageData(0, 0, 900, 1200) // The grain of a phone camera, always the same.
      for (let i = 0, seed = 7; i < photo.data.length; i += 4) {
        seed = (seed * 1664525 + 1013904223) % 4294967296
        for (let c = 0; c < 3; c++) photo.data[i + c]! += (seed / 4294967296 - 0.5) * 24
      }
      context.putImageData(photo, 0, 0)
    }
    return canvas.toDataURL('image/png')
  }, [piece, bare] as const)
  return Buffer.from(url.slice(url.indexOf(',') + 1), 'base64')
}

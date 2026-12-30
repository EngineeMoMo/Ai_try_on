/**
 * Turn the pictures chosen from tools/assets/generate-pictures.py into what the app ships.
 *
 *   garments  the photo, 600 x 800, and its cut-out      apps/mobile/src/static/catalog/<name>-photo.webp and <name>-cut.webp
 *   models    704 x 1056                                 apps/mobile/src/static/models/<name>.webp
 *
 *   node tools/assets/prepare-pictures.mjs garments|models [name ...] [--from DIR] [--to DIR] [--tolerance N] [--working N] [--sheet FILE] [--marks FILE]
 *
 * Without --from the pictures are read from .cache/imagegen/chosen/<set>, one <name>.png each. The cut-out is made by the app's own
 * cut-out (apps/mobile/src/domain/cutout.ts) in a browser, in the steps of apps/mobile/src/platform/cutout.ts, so a built-in piece is
 * cut out the way a photo of one's own is, on a copy 640 wide or high (--working; the cut-out is tuned for that size and on larger
 * copies leaves backdrop between a sleeve and the body). The photo is then framed around the piece the cut-out found, so that every piece
 * fills its picture alike however large the model drew it. Prints how good each cut-out is, the garment's colour (of its lighter
 * and of its darker half) and where its shoulders begin; apps/mobile/src/domain/catalog.ts has the colour that describes the piece and,
 * for tops, dresses and coats, the shoulders. Writes a sheet of all of them (<from>/sheet.jpg, or --sheet) to look at.
 *
 * A picture that changes arrives one opening late on a device that used the app before: the first time, the service worker of the build
 * before (apps/mobile/public/sw.js) still hands out the file it stored under that name. A new file name avoids that, which is why the
 * photos are called <name>-photo.webp and not <name>.webp as the drawings before them were.
 *
 * Where the cut-out keeps something that is not the piece (the backdrop inside the loop of a scarf, a shadow under a shoe), somebody
 * would tap it away in the app. tools/assets/pictures.taps.json has those taps: under "taps", for a picture's name, the places [x, y]
 * as shares of its width and height.
 *
 * Where a sleeve hangs close to the body, the cut-out keeps the narrow end of the backdrop between them, and a tap does not help: tried
 * on the striped top and next to the cuff of the grey joggers, it took the ends of the sleeves and half a cuff with it, and no strength
 * of the cut-out removes them. Such a place is wiped by hand, which the app has no tool for. Under "wipes" the same file has, for a
 * picture's name, the places [x, y, r]: from the point x, y, whatever of the finished cut-out hangs together with it within r (a share
 * of the picture's longer side) and has its colour, a little lighter or darker. The point has to lie well inside what is to go: on its
 * edge the colour is half the garment's, and the garment goes too. x and y are shares of the picture's width and height, like a tap's;
 * the line printed for every piece says where in the picture its cut-out lies, to work them out from a place in the cut-out.
 * --marks reads the taps and wipes from another file, to try some without touching that one.
 * What is thinner than three pixels stays, or the lines between the stripes of a striped top would go as well. The thin end of a gap is
 * such a line too, and on a dark piece it shows. For a plain piece whose cloth is far from the backdrop's colour a place can have a
 * fourth number, [x, y, r, part]: then whatever hangs together with the place and is at least that part backdrop (0.35: a good third,
 * the rest cloth) goes as well, however thin.
 */
import { build } from 'esbuild'
import { chromium } from 'playwright-core'
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const args = process.argv.slice(2)
const option = (name) => { const at = args.indexOf(`--${name}`); return at < 0 ? '' : args.splice(at, 2)[1] }
const tolerance = Number(option('tolerance') || 50), working = Number(option('working') || 640), fromDir = option('from'), toDir = option('to'), sheetFile = option('sheet'), marksFile = option('marks')
const [set, ...names] = args
if (set !== 'garments' && set !== 'models') { console.error('Say which pictures: garments or models.'); process.exit(2) }
const from = resolve(fromDir || join(root, '.cache/imagegen/chosen', set))
const to = resolve(toDir || join(root, 'apps/mobile/src/static', set === 'garments' ? 'catalog' : 'models'))

/** What runs in the page: decoding, the app's cut-out, scaling and writing WebP are the browser's own, as in the app. */
const page$ = `
import { cutout, fitWithin, toLab } from ${JSON.stringify(join(root, 'apps/mobile/src/domain/cutout.ts').replaceAll('\\', '/'))}
const FINISHED_SIZE = 1200, PHOTO = [600, 800], MODEL = [704, 1056], CUT_SIDE = 720, FILL = 0.8
const blank = (width, height) => { const canvas = document.createElement('canvas'); canvas.width = width; canvas.height = height; const context = canvas.getContext('2d', { willReadFrequently: true }); context.imageSmoothingQuality = 'high'; return { canvas, context } }
const bytesOf = async (canvas, type, quality) => { const blob = await new Promise((done) => canvas.toBlob(done, type, quality)); const data = new Uint8Array(await blob.arrayBuffer()); let text = ''; for (let i = 0; i < data.length; i += 32768) text += String.fromCharCode(...data.subarray(i, i + 32768)); return btoa(text) }
const decode = (base64) => createImageBitmap(new Blob([Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))]))
/** Scaled down in halves, so that fine stripes and knits do not shimmer. */
function scaled(source, width, height) {
  let now = source, w = source.width, h = source.height
  while (w / 2 >= width && h / 2 >= height) { w = Math.round(w / 2); h = Math.round(h / 2); const step = blank(w, h); step.context.drawImage(now, 0, 0, w, h); now = step.canvas }
  const last = blank(width, height); last.context.drawImage(now, 0, 0, width, height); return last.canvas
}
function covering(bitmap, [width, height]) {
  const scale = Math.max(width / bitmap.width, height / bitmap.height), w = width / scale, h = height / scale
  return part(bitmap, (bitmap.width - w) / 2, (bitmap.height - h) / 2, w, h, [width, height])
}
function part(bitmap, x, y, w, h, [width, height]) {
  const cut = blank(Math.round(w), Math.round(h)); cut.context.drawImage(bitmap, x, y, w, h, 0, 0, cut.canvas.width, cut.canvas.height)
  return scaled(cut.canvas, width, height)
}
/**
 * The photo framed around the piece: the piece takes up to FILL of the frame's width and height, stands in the middle and a little
 * above it (the shadow lies under it), and the frame never leaves the picture.
 */
function framed(bitmap, box, [width, height]) {
  const h = Math.min(bitmap.height, bitmap.width * height / width, Math.max(box.height / FILL, box.width / FILL * height / width)), w = h * width / height
  const x = Math.min(bitmap.width - w, Math.max(0, box.x + box.width / 2 - w / 2)), y = Math.min(bitmap.height - h, Math.max(0, box.y + box.height / 2 - h * 0.48))
  return part(bitmap, x, y, w, h, [width, height])
}
/**
 * The cut-out at the size of the picture. Its outline was found on a small copy and would show the steps of that when enlarged, so the
 * enlarged outline is blurred a little and made crisp again, which leaves a smooth line. Inside it the picture itself is used; along the
 * edge the colours of the small cut-out, from which the cut-out has already taken the backdrop's tint.
 */
function enlarged(bitmap, result, soft, larger, scale) {
  const W = Math.round(result.width * scale), H = Math.round(result.height * scale)
  const low = blank(W, H); low.context.drawImage(soft, 0, 0, W, H)
  const mask = blank(W, H); mask.context.filter = 'blur(' + (scale * 0.6).toFixed(2) + 'px)'; mask.context.drawImage(soft, 0, 0, W, H)
  const fine = blank(W, H); fine.context.drawImage(bitmap, result.x * larger, result.y * larger, result.width * larger, result.height * larger, 0, 0, W, H)
  const blurred = mask.context.getImageData(0, 0, W, H).data, edge = low.context.getImageData(0, 0, W, H).data, picture = fine.context.getImageData(0, 0, W, H), out = picture.data
  const alpha = new Float32Array(W * H)
  for (let i = 0; i < W * H; i++) alpha[i] = Math.min(1, Math.max(0, (blurred[i * 4 + 3] / 255 - 0.3) / 0.4))
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = y * W + x, inside = alpha[i] === 1 && x > 0 && alpha[i - 1] === 1 && x < W - 1 && alpha[i + 1] === 1 && y > 0 && alpha[i - W] === 1 && y < H - 1 && alpha[i + W] === 1
    if (!inside && edge[i * 4 + 3] > 24) { out[i * 4] = edge[i * 4]; out[i * 4 + 1] = edge[i * 4 + 1]; out[i * 4 + 2] = edge[i * 4 + 2] }
    out[i * 4 + 3] = Math.round(alpha[i] * 255)
  }
  fine.context.putImageData(picture, 0, 0)
  return fine.canvas
}
/**
 * Wipes from the finished cut-out what hangs together with each place and has its colour: the same tint (HUE apart at most, in Lab)
 * and not much darker or lighter. A line of that colour which merely runs past (where two stripes meet, the rim of a button) is
 * thinner than three pixels and stays; the pixels along the edge of what goes are part backdrop and go with it.
 *
 * A place with a part also takes what is a mixture: between the place's colour and the cloth's (the middle colour of what is kept
 * around the place and is not of its colour), at least that part of the way to the place's, and no more than ASIDE off the line between
 * the two. That is the thin end of a gap, where no pixel is backdrop alone. The cloth has to be APART from the backdrop for that.
 *
 * The places are given in the cut-out's own pixels: [x, y, how far, part]. Returns how many pixels went.
 */
const HUE = 5, DARKER = 20, LIGHTER = 25, APART = 25, ASIDE = 12
function wipe(canvas, places) {
  const { width, height } = canvas, context = canvas.getContext('2d'), picture = context.getImageData(0, 0, width, height), data = picture.data, total = width * height
  const lab = (i) => toLab(data[i * 4], data[i * 4 + 1], data[i * 4 + 2]), kept = (i) => data[i * 4 + 3] > 0
  const near = (i, test) => { const x = i % width, y = (i - x) / width; return [x > 0 ? i - 1 : -1, x < width - 1 ? i + 1 : -1, y > 0 ? i - width : -1, y < height - 1 ? i + width : -1].map((j) => j >= 0 && test[j]) }
  const alike = new Uint8Array(total), partly = new Uint8Array(total)
  for (const [px, py, far, part] of places) {
    const cx = Math.floor(px), cy = Math.floor(py), start = cy * width + cx
    if (cx < 0 || cx >= width || cy < 0 || cy >= height || !kept(start)) continue // The cut-out has let go of this place by itself, as it may after the picture was made anew.
    const [L, A, B] = lab(start)
    const spread = (test) => {
      const reached = new Uint8Array(total), todo = [start]
      reached[start] = 1
      while (todo.length) {
        const i = todo.pop(), x = i % width, y = (i - x) / width
        for (const [xx, yy] of [[x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]]) {
          const j = yy * width + xx
          if (xx < 0 || xx >= width || yy < 0 || yy >= height || reached[j] || !kept(j) || Math.hypot(xx - cx, yy - cy) > far || !test(lab(j))) continue
          reached[j] = 1; todo.push(j)
        }
      }
      return reached
    }
    const own = spread(([l, a, b]) => Math.hypot(a - A, b - B) <= HUE && l >= L - DARKER && l <= L + LIGHTER)
    for (let i = 0; i < total; i++) if (own[i]) alike[i] = 1
    if (!part) continue
    const cloth = [[], [], []]
    for (let y = Math.max(0, Math.floor(cy - far)); y <= Math.min(height - 1, Math.ceil(cy + far)); y++) for (let x = Math.max(0, Math.floor(cx - far)); x <= Math.min(width - 1, Math.ceil(cx + far)); x++) {
      const i = y * width + x
      if (own[i] || data[i * 4 + 3] < 255 || Math.hypot(x - cx, y - cy) > far) continue
      lab(i).forEach((value, at) => cloth[at].push(value))
    }
    const [l0, a0, b0] = cloth.map((values) => values.sort((p, q) => p - q)[values.length >> 1] ?? 0), d = [L - l0, A - a0, B - b0], apart = Math.hypot(...d)
    if (apart < APART) throw new Error('A place with a part needs cloth that is far from the backdrop in colour; here they are only ' + apart.toFixed(0) + ' apart.')
    const mixed = spread(([l, a, b]) => { const p = [l - l0, a - a0, b - b0], t = (p[0] * d[0] + p[1] * d[1] + p[2] * d[2]) / (apart * apart); return t >= part && Math.hypot(p[0] - t * d[0], p[1] - t * d[1], p[2] - t * d[2]) <= ASIDE })
    for (let i = 0; i < total; i++) if (mixed[i]) partly[i] = 1
  }
  const core = alike.map((v, i) => v && near(i, alike).every(Boolean) ? 1 : 0), thick = core.map((v, i) => v || (alike[i] && near(i, core).some(Boolean)) ? 1 : 0)
  let gone = 0
  for (let i = 0; i < total; i++) if (kept(i) && (partly[i] || thick[i] || near(i, thick).some(Boolean))) { data[i * 4 + 3] = 0; gone++ }
  if (gone) context.putImageData(picture, 0, 0)
  return gone
}
window.model = async (base64) => bytesOf(covering(await decode(base64), MODEL), 'image/webp', 0.9)
window.garment = async (base64, tolerance, working, marks, wipes) => {
  const bitmap = await decode(base64)
  const { width, height } = fitWithin(bitmap.width, bitmap.height, working), small = blank(width, height)
  small.context.drawImage(bitmap, 0, 0, width, height)
  const image = { data: small.context.getImageData(0, 0, width, height).data, width, height }, result = cutout(image, { tolerance, marks })
  const soft = blank(result.width, result.height)
  soft.context.putImageData(new ImageData(result.rgba.slice(), result.width, result.height), 0, 0)
  const larger = bitmap.width / image.width, scale = Math.min(larger, FINISHED_SIZE / Math.max(result.width, result.height))
  const finished = scale > 1 ? enlarged(bitmap, result, soft.canvas, larger, scale) : soft.canvas
  const size = fitWithin(finished.width, finished.height, CUT_SIDE), cut = finished.width > size.width ? scaled(finished, size.width, size.height) : finished
  // What is wiped by hand, on the finished cut-out: a narrow gap is wider there than on the small copy, and its colours are the photo's.
  const across = cut.width / result.width, wiped = wipes.length ? wipe(cut, wipes.map(([x, y, r, part]) => [(x * width - result.x) * across, (y * height - result.y) * cut.height / result.height, r * Math.max(width, height) * across, part])) : -1
  // Its colour: the average of the lighter half of it, which is the cloth where the light falls on it and not its folds, buttons and
  // shadows; and of the darker half, which is the colour to go by when the piece is striped or printed on a pale ground.
  const dots = cut.getContext('2d').getImageData(0, 0, cut.width, cut.height).data, light = (i) => dots[i] * 0.299 + dots[i + 1] * 0.587 + dots[i + 2] * 0.114, solid = []
  for (let i = 0; i < dots.length; i += 4) if (dots[i + 3] > 230) solid.push(i)
  const middle = solid.map(light).sort((a, b) => a - b)[solid.length >> 1] ?? 0
  const average = (half) => { const sum = [0, 0, 0]; for (const i of half) { sum[0] += dots[i]; sum[1] += dots[i + 1]; sum[2] += dots[i + 2] } return '#' + sum.map((value) => Math.round(value / Math.max(1, half.length)).toString(16).padStart(2, '0')).join('').toUpperCase() }
  const colour = average(solid.filter((i) => light(i) >= middle)) + ' / ' + average(solid.filter((i) => light(i) < middle))
  // Where its shoulders begin, as a share of the cut-out's height: the first row that is 65 % as wide as the widest of the upper third.
  // Above it is the collar, a hood, or next to nothing where straps or a round neck begin.
  const spans = Array.from({ length: cut.height }, (_, y) => { let first = -1, last = -1; for (let x = 0; x < cut.width; x++) if (dots[(y * cut.width + x) * 4 + 3] > 127) { if (first < 0) first = x; last = x } return first < 0 ? 0 : last - first + 1 })
  const widest = Math.max(...spans.slice(0, Math.ceil(cut.height * 0.3))), shoulders = spans.findIndex((span) => span >= widest * 0.65) / cut.height
  const box = { x: result.x * larger, y: result.y * larger, width: result.width * larger, height: result.height * larger }
  return { photo: await bytesOf(framed(bitmap, box, PHOTO), 'image/webp', 0.9), cut: await bytesOf(cut, 'image/webp', 0.88), width: cut.width, height: cut.height, quality: result.quality, reason: result.reason, kept: result.foreground - Math.max(0, wiped) / (cut.width * cut.height) * (result.width * result.height) / (width * height), wiped, colour, shoulders, place: [result.x, result.y, result.width, result.height, width, height] }
}
/** All of them side by side, each cut-out on the grey of a tile next to its photo. */
window.sheet = async (entries, across) => {
  const cell = [300, 232], page = blank(cell[0] * Math.min(across, entries.length), cell[1] * Math.ceil(entries.length / across))
  page.context.fillStyle = '#fff'; page.context.fillRect(0, 0, page.canvas.width, page.canvas.height)
  for (const [index, entry] of entries.entries()) {
    const left = (index % across) * cell[0], top = Math.floor(index / across) * cell[1]
    const pictures = await Promise.all(entry.pictures.map(decode))
    pictures.forEach((picture, at) => {
      const box = [left + 4 + at * 148, top + 18, 144, 192], fit = Math.min(box[2] / picture.width, box[3] / picture.height)
      page.context.fillStyle = '#F2F2F2'; page.context.fillRect(...box)
      page.context.drawImage(picture, box[0] + (box[2] - picture.width * fit) / 2, box[1] + (box[3] - picture.height * fit) / 2, picture.width * fit, picture.height * fit)
    })
    page.context.fillStyle = '#000'; page.context.font = '12px sans-serif'; page.context.fillText(entry.label, left + 4, top + 13)
  }
  return bytesOf(page.canvas, 'image/jpeg', 0.88)
}
`

/** What somebody would tap in the app to tell the cut-out "this is backdrop" (the hole in a looped scarf, the shadow under a shoe), and what is wiped by hand. */
const marked = JSON.parse(await readFile(marksFile ? resolve(marksFile) : join(root, 'tools/assets/pictures.taps.json'), 'utf8')), wipes = marked.wipes ?? {}
const taps = Object.fromEntries(Object.entries(marked.taps ?? {}).map(([name, places]) => [name, places.map(([x, y]) => ({ x, y, keep: false }))]))
const bundle = await build({ stdin: { contents: page$, resolveDir: root, loader: 'ts' }, bundle: true, format: 'iife', write: false, target: 'es2022', logLevel: 'error' })
let browser
for (const channel of ['msedge', 'chrome', undefined]) { try { browser = await chromium.launch({ channel }); break } catch { /* The next one. */ } }
if (!browser) { console.error('No browser to run in: install Edge or Chrome, or npx playwright-core install chromium.'); process.exit(1) }
try {
  const page = await browser.newPage()
  await page.setContent('<!doctype html><title>pictures</title>')
  await page.addScriptTag({ content: bundle.outputFiles[0].text })
  const files = (await readdir(from)).filter((file) => file.endsWith('.png')).map((file) => file.slice(0, -4)).filter((name) => !names.length || names.includes(name)).sort()
  if (!files.length) { console.error(`No pictures in ${from}.`); process.exit(1) }
  await mkdir(to, { recursive: true })
  const entries = []
  for (const name of files) {
    const source = (await readFile(join(from, `${name}.png`))).toString('base64')
    if (set === 'models') {
      const picture = await page.evaluate((data) => window.model(data), source)
      await writeFile(join(to, `${name}.webp`), Buffer.from(picture, 'base64'))
      entries.push({ label: name, pictures: [picture] })
      console.log(`${name}  ${Math.round(picture.length * 0.75 / 1024)} KB`)
    } else {
      const made = await page.evaluate(([data, level, size, taps, wipes]) => window.garment(data, level, size, taps, wipes), [source, tolerance, working, taps[name] ?? [], wipes[name] ?? []])
      await writeFile(join(to, `${name}-photo.webp`), Buffer.from(made.photo, 'base64'))
      await writeFile(join(to, `${name}-cut.webp`), Buffer.from(made.cut, 'base64'))
      entries.push({ label: `${name} ${made.quality}`, pictures: [made.photo, made.cut] })
      console.log(`${name}  photo ${Math.round(made.photo.length * 0.75 / 1024)} KB, cut-out ${made.width}x${made.height} ${Math.round(made.cut.length * 0.75 / 1024)} KB (${made.place[2]}x${made.place[3]} at ${made.place[0]},${made.place[1]} of the ${made.place[4]}x${made.place[5]} it was found on), ${made.quality}${made.reason ? ` (${made.reason})` : ''}, kept ${(made.kept * 100).toFixed(0)}%${made.wiped < 0 ? '' : `, wiped ${made.wiped} pixels by hand`}, colour ${made.colour}, shoulders ${made.shoulders.toFixed(2)}`)
    }
  }
  const sheet = await page.evaluate(([list, across]) => window.sheet(list, across), [entries, set === 'models' ? 8 : 5])
  const sheetAt = sheetFile ? resolve(sheetFile) : join(from, 'sheet.jpg')
  await writeFile(sheetAt, Buffer.from(sheet, 'base64'))
  console.log(sheetAt)
} finally { await browser.close() }

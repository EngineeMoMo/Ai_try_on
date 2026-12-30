import type { Category, MediaAsset } from '../domain/schema'
import { PICTURE, fitInside, placePieces, type Rect } from '../domain/lookPicture'
import { PALETTE } from '../styles/palette'
import { downloadBlob } from './files'
import { isApp, readBlob } from './media'
import { inShell, shareInShell } from './shell'

/** One piece of an outfit: its picture, and whether that is a photo with its backdrop. Such a photo is laid on the board so that a white backdrop disappears. */
export interface LookPiece { category: Category, name: string, picture?: MediaAsset, photo: boolean }

/** The fonts of the page (tokens.css): a canvas does not take them over by itself. */
const FONT = "-apple-system, BlinkMacSystemFont, 'PingFang SC', 'HarmonyOS Sans SC', 'MiSans', 'Noto Sans SC', 'Microsoft YaHei', sans-serif"
/** A piece whose photo is missing or cannot be read is named, so that the picture still says what belongs to the outfit. */
function nameInstead(context: CanvasRenderingContext2D, name: string, box: Rect): void {
  context.font = `30px ${FONT}`; context.fillStyle = PALETTE.muted; context.textAlign = 'center'; context.textBaseline = 'middle'
  let text = name
  while (text.length > 1 && context.measureText(text).width > box.width) text = `${Array.from(text.replace(/…$/, '')).slice(0, -1).join('')}…`
  context.fillText(text, box.x + box.width / 2, box.y + box.height / 2)
}

/** The picture of a piece, unpacked; null when there is none or it cannot be read. */
async function unpack(piece: LookPiece): Promise<ImageBitmap | null> {
  try { return piece.picture ? await createImageBitmap(await readBlob(piece.picture)) : null } catch { return null }
}

/**
 * The outfit as a picture: the board of the screen with its light ground, every piece in its place. Photos are read one after the other;
 * a dozen of them unpacked at the same time is more than a phone has room for.
 */
export async function drawLook(pieces: LookPiece[]): Promise<Blob> {
  if (isApp()) throw new Error('App 里还不能导出图片，请用浏览器版。')
  const canvas = document.createElement('canvas')
  canvas.width = PICTURE.width; canvas.height = PICTURE.height
  const context = canvas.getContext('2d')
  if (!context) throw new Error('此浏览器无法处理图片。')
  context.fillStyle = PALETTE.tile; context.fillRect(0, 0, canvas.width, canvas.height)
  context.imageSmoothingQuality = 'high'
  const boxes = placePieces(pieces.map((piece) => piece.category))
  for (const [index, piece] of pieces.entries()) {
    const box = boxes[index]!, image = await unpack(piece)
    if (!image) { nameInstead(context, piece.name, box); continue }
    try {
      const at = fitInside(box, image.width, image.height)
      context.globalCompositeOperation = piece.photo ? 'multiply' : 'source-over'
      context.drawImage(image, at.x, at.y, at.width, at.height)
    } finally { context.globalCompositeOperation = 'source-over'; image.close() }
  }
  return new Promise<Blob>((resolve, reject) => canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error('图片处理失败。')), 'image/jpeg', 0.92))
}

/**
 * Whether this browser hands a picture to other apps through the system's own sheet. It does so only on a page that came over HTTPS,
 * and not every browser can. The Android app always can.
 */
export function canSharePicture(): boolean {
  if (inShell()) return true
  if (isApp() || typeof navigator === 'undefined' || typeof File === 'undefined' || typeof navigator.share !== 'function' || typeof navigator.canShare !== 'function') return false
  try { return navigator.canShare({ files: [new File([new Uint8Array(1)], 'look.jpg', { type: 'image/jpeg' })] }) } catch { return false }
}

/**
 * Opens the system's sheet with the picture. False when it was closed without a choice. Call it straight from the tap: a browser opens
 * the sheet for nothing else. The Android app is not told what was done in the sheet, so it always says false there.
 */
export async function sharePicture(picture: Blob, fileName: string, title: string): Promise<boolean> {
  if (inShell()) { await shareInShell(fileName, picture, title); return false }
  try { await navigator.share({ files: [new File([picture], fileName, { type: picture.type })], title }); return true }
  catch (error) {
    if ((error as { name?: string } | null)?.name === 'AbortError') return false
    throw new Error('没有分享出去，请再试一次。', { cause: error })
  }
}

/** Into the downloads of the browser; in the Android app among the phone's photos. Says where it is when the screen does not show that (see downloadBlob). */
export function savePicture(picture: Blob, fileName: string): Promise<string> { return downloadBlob(fileName, picture) }

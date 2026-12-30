/**
 * The first name of a garment that came in as a photo. A person who named the file meant something by it, and the garment takes that
 * name. A camera and a phone's picker name files by counting or by the clock (IMG_20261229_230512, 1000000025, a row of random
 * signs): such a name says nothing, and the garment is called 新衣服 until it gets a name of its own.
 */
export const NEW_GARMENT = '新衣服'
/** What cameras, phones and chat apps put in front of their numbers, and what a browser calls a picture that has no name. */
const MACHINE_WORDS = new Set(['img', 'dsc', 'dscn', 'dscf', 'pxl', 'mvimg', 'jpeg', 'image', 'photo', 'pic', 'picture', 'mmexport', 'wxcamera', '微信图片', '图片', '照片'])

export function nameFromFile(fileName: string): string {
  const stem = fileName.replace(/\.[^.]+$/, '').trim()
  const words = stem.replace(/[\d\s._\-()~]/g, '').toLowerCase()
  const machine = !words || MACHINE_WORDS.has(words) || /^[0-9a-f-]{16,}$/i.test(stem)
  return machine ? NEW_GARMENT : stem.slice(0, 80)
}

import { isApp, browserChoose } from './media'
import { MAX_IMPORT_BYTES } from '../domain/csvImport'
import { inShell, keepInShell } from './shell'

/**
 * Hand a file to the person. A browser takes it into its downloads and shows that itself. The Android app puts a picture or a video
 * among the phone's photos and anything else into its 下载 folder, and nothing on the screen shows that: so the answer is the sentence
 * that says where the file is. In a browser the answer is empty.
 */
export async function downloadBlob(filename: string, blob: Blob): Promise<string> {
  if (isApp()) throw new Error('App 里还不能导出文件，请用浏览器版。')
  if (inShell()) return keepInShell(filename, blob)
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.appendChild(link)
  link.click()
  link.remove()
  // A backup with many photos is large, and the browser has to have begun to read it before the address is taken back.
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
  return ''
}
export function downloadText(filename: string, text: string, mime = 'text/csv;charset=utf-8'): Promise<string> { return downloadBlob(filename, new Blob([text], { type: mime })) }

/** Let the person pick a spreadsheet file and give back its bytes (decoding is the caller's job: Excel may have saved it as GBK). */
export async function chooseSpreadsheet(): Promise<{ name: string, bytes: Uint8Array } | null> {
  if (isApp()) throw new Error('App 里还不能导入文件，请用浏览器版。')
  const file = (await browserChoose('.csv,text/csv,text/plain,application/vnd.ms-excel', false))[0]
  if (!file) return null
  if (file.size > MAX_IMPORT_BYTES) throw new Error(`文件太大（${Math.round(file.size / 1024 / 1024)}MB），一次最多导入 ${MAX_IMPORT_BYTES / 1024 / 1024}MB 的表格。`)
  return { name: file.name, bytes: new Uint8Array(await file.arrayBuffer()) }
}

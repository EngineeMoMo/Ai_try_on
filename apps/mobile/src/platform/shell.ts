/**
 * The Android app is this web app inside a thin shell (apps/android-shell): one window with a web view. What a browser does around a
 * page and a bare web view does not — keeping a file that the page made, the system's share sheet — the shell does, through an object
 * that it puts on the page before any script runs. A page in a browser has no such object, and `inShell()` is false there.
 *
 * The other side is apps/android-shell/java/.../Bridge.java. A file goes over as text, piece by piece: that is the one way a page can
 * hand bytes to a web view. A video over the whole screen and the back key need nothing from the page: they are MainActivity.java.
 */
interface Shell {
  /** Starts a file. Gives back the ticket under which its pieces are handed over, or nothing when the name will not do. */
  begin(title: string): string
  /** One more piece, as base64. False when it could not be kept; the file is gone then. */
  write(ticket: string, piece: string): boolean
  /** Puts the file among the photos (a picture, a video) or into the downloads, and says which. Nothing when it could not be kept. */
  save(ticket: string): string
  /** Opens the system's share sheet with the file. */
  share(ticket: string, heading: string): boolean
  /** Forgets a file that was not handed over to its end. */
  drop(ticket: string): void
  /** Puts a text on the phone's clipboard. False when the phone did not take it. */
  copy(text: string): boolean
  /** The version of the app that is installed. */
  appVersion(): string
  /** Starts to look for a newer version, or to fetch the one that was found. How that stands is told by updateState. */
  lookForUpdate(): void
  loadUpdate(): void
  /** Hands the version that was fetched to the phone's installer. False when it is not there. */
  installUpdate(): boolean
  /** How it stands with a newer version, as JSON (platform/appUpdate.ts). */
  updateState(): string
}

function shell(): Shell | null {
  const found = typeof window === 'undefined' ? undefined : (window as Window & { YixuShell?: Partial<Shell> }).YixuShell
  return found && typeof found.begin === 'function' ? found as Shell : null
}
/** Whether the page runs inside the Android app. */
export const inShell = (): boolean => shell() !== null
/** The part of the shell that brings newer versions of the app (platform/appUpdate.ts). */
export function shellUpdate(): Pick<Shell, 'appVersion' | 'lookForUpdate' | 'loadUpdate' | 'installUpdate' | 'updateState'> | null {
  const there = shell()
  return there && typeof there.updateState === 'function' ? there : null
}

/** Three bytes become four signs, so pieces of this size join to one text without a seam. One piece is over quickly enough for the page to stay alive between two of them. */
const PIECE = 3 * 128 * 1024
const NOT_KEPT = '没有保存成功，请检查手机的存储空间。'

function asText(piece: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => { const text = String(reader.result); resolve(text.slice(text.indexOf(',') + 1)) }
    reader.onerror = () => reject(new Error('文件读取不了，请再试一次。'))
    reader.readAsDataURL(piece)
  })
}

/** Hands a file over to the shell. Gives back the ticket under which the shell holds it. */
async function handOver(there: Shell, title: string, file: Blob): Promise<string> {
  const ticket = there.begin(title)
  if (!ticket) throw new Error('这个文件保存不了。')
  try {
    for (let at = 0; at < file.size; at += PIECE) if (!there.write(ticket, await asText(file.slice(at, at + PIECE)))) throw new Error(NOT_KEPT)
  } catch (error) { there.drop(ticket); throw error }
  return ticket
}

/** Keeps a file on the phone, and says where it is in the words for the person: a picture or a video among the photos, anything else in the downloads. */
export async function keepInShell(title: string, file: Blob): Promise<string> {
  const there = shell()
  if (!there) throw new Error('只有安卓应用里能这样保存。')
  const place = there.save(await handOver(there, title, file))
  if (place === 'photos') return '已保存到相册'
  if (place === 'downloads') return '已保存到“下载”文件夹'
  throw new Error(NOT_KEPT)
}

/** Opens the system's share sheet with a file. What the person does there, the page is not told. */
export async function shareInShell(title: string, file: Blob, heading: string): Promise<void> {
  const there = shell()
  if (!there || !there.share(await handOver(there, title, file), heading)) throw new Error('没有分享出去，请再试一次。')
}

/** Puts a text on the phone's clipboard; false when the phone did not take it. A web view lets a page do that itself only in its newer versions. */
export function copyInShell(text: string): boolean {
  const there = shell()
  return !!there && typeof there.copy === 'function' && there.copy(text) === true
}

export const OLD_SERVER = '这个服务的版本还不支持安卓应用。请先把电脑上的衣序更新到新版本，再来连接。'
const REFUSAL_PATIENCE = 5000
/**
 * Whether a server is there and only does not answer the app. The page of the Android app has an origin of its own, and a server
 * answers a page of another origin only when that origin is on its list; a server from before the Android app has no such entry.
 * A request that asks to read no answer still gets through to it, and that tells "not there" from "there, but does not know the app".
 *
 * A server that is there refuses at once. So the question has a short time limit, and it is not asked at all when the request that
 * failed had waited long (`waited`, in milliseconds): that one went to a place where nobody is, and the person has waited enough.
 */
export async function refusedByServer(base: string, waited = 0): Promise<boolean> {
  if (!inShell() || waited > 2 * REFUSAL_PATIENCE) return false
  const stop = new AbortController(), timer = setTimeout(() => stop.abort(), REFUSAL_PATIENCE)
  try { await fetch(`${base}/api/health`, { mode: 'no-cors', cache: 'no-store', signal: stop.signal }); return true } catch { return false } finally { clearTimeout(timer) }
}

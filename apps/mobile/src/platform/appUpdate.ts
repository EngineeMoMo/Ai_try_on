/**
 * A newer version of the Android app. The shell looks for it on GitHub, fetches it and checks it (apps/android-shell/java/.../Update.java),
 * and the phone's own installer puts it in the place of this one. Here are the steps as the page starts them and shows them. What was
 * found and fetched the shell keeps, so the page has it again when the app is opened the next time.
 *
 * In a browser there is nothing of this: its page comes from the server, and pwa.ts says when that has a newer one.
 */
import { computed, reactive } from 'vue'
import { network } from './network'
import { shellUpdate } from './shell'

type Step = '' | 'looking' | 'current' | 'found' | 'loading' | 'ready' | 'failed'
interface Report { at: Step, why?: string, version?: string, size?: number, loaded?: number, notes?: string[] }

/** The page on GitHub where the packages can be fetched with a browser as well. */
export const RELEASES = 'https://github.com/EngineeMoMo/Ai_try_on/releases/latest'
/** What the shell says in one word when something went wrong. */
const TROUBLE: Record<string, string> = {
  network: '连不上 GitHub，查不到有没有新版本。换个网络，或者过一会儿再试。',
  busy: 'GitHub 说查得太多了，过一小时再试。',
  none: '没有找到发布的安装包。',
  old: '这个新版本要更新的安卓系统，这台手机装不了。',
  foreign: '这个安装包不是从衣序的 GitHub 页面来的，不能在这里更新。',
  full: '手机的存储空间不够，清理一下再试。',
  wrong: '下载的安装包不对，已经删掉了。请再试一次。',
}
const BROKEN_OFF = '没有下载完，和 GitHub 断开了。换个网络再试，已经下载的部分不用重下。'

export const appUpdate = reactive({
  /** The version that is installed. Empty in a browser. */
  version: '',
  step: '' as Step,
  /** The newer one, as soon as one is known of. */
  next: '', size: 0, loaded: 0, notes: [] as string[],
  problem: '',
  /** The version that was put off. It stays to be seen in 我的, and the notice at the top is gone. */
  later: '',
})
/** The notice at the top of every page. */
export const updateNotice = computed(() => ['found', 'ready'].includes(appUpdate.step) && appUpdate.next !== appUpdate.later)

const LOOKED = 'yixu:update-looked', LATER = 'yixu:update-later'
const HOUR = 60 * 60_000, DAY = 24 * HOUR
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** Asks the shell how it stands. */
function ask(): Report { try { return JSON.parse(shellUpdate()!.updateState()) as Report } catch { return { at: 'failed', why: 'wrong' } } }
/** Puts on the page what it said. */
function show(said: Report): Step {
  const next = said.version ?? '', why = said.why ?? 'wrong'
  Object.assign(appUpdate, { next, size: said.size ?? 0, loaded: said.loaded ?? 0, notes: said.notes ?? [], problem: said.at !== 'failed' ? '' : next && why === 'network' ? BROKEN_OFF : TROUBLE[why] ?? TROUBLE.wrong })
  return appUpdate.step = said.at
}
/** The newer version that is known, without a word about a look that goes on or about what went wrong. */
const known = (said: Report): Report => said.version ? { ...said, at: said.at === 'loading' || said.at === 'ready' ? said.at : 'found' } : { at: '' }

/** A look that nobody asked for is only seen in what it finds. Until then the page stays as it is. */
let quiet = false
let running: Promise<Step> | null = null
async function toTheEnd(): Promise<Step> {
  for (;;) {
    const said = ask(), over = said.at !== 'looking' && said.at !== 'loading'
    if (!quiet) show(said); else if (over) show(said.at === 'failed' ? known(said) : said)
    if (over) return said.at
    await wait(300)
  }
}
/** One step of the shell, from its start to its end. Who asks for one while another is going on gets the end of that one. */
function take(start: () => void, quietly = false): Promise<Step> {
  quiet = quietly
  if (running) { show(ask()); return running }
  start()
  const end = running = toTheEnd()
  // A step can be over at once. So the place is only cleared afterwards, when the promise has been put there.
  void end.then(() => { running = null })
  return end
}

let tried = -HOUR
export async function lookForUpdate(): Promise<void> {
  const there = shellUpdate()
  if (!there) return
  tried = Date.now()
  if (await take(() => there.lookForUpdate()) !== 'failed') uni.setStorageSync(LOOKED, Date.now())
}

/** Once a day, without being asked, also when a newer version is known already: there may be a still newer one. When GitHub cannot be reached it is tried again later. */
async function lookQuietly(): Promise<void> {
  const there = shellUpdate(), now = Date.now(), ago = Math.abs(now - (Number(uni.getStorageSync(LOOKED)) || 0))
  if (!there || running || appUpdate.step === 'ready' || !network.online || document.visibilityState !== 'visible' || ago < DAY || Math.abs(now - tried) < HOUR) return
  tried = now
  if (await take(() => there.lookForUpdate(), true) !== 'failed') uni.setStorageSync(LOOKED, now)
}

let getting = false
/** Fetches the newer version and hands it to the phone's installer, which asks the person. Fetched before, it goes there at once. */
export async function getUpdate(): Promise<void> {
  const there = shellUpdate()
  if (!there || getting) return
  getting = true
  try {
    // After a failure it is asked once more which one is the newest: another may have taken the place of the one that could not be had.
    if (appUpdate.step === 'failed') { if (await take(() => there.lookForUpdate()) !== 'found') return }
    // The app is just looking by itself: that has to end first. When it comes to nothing, the version that is known will do.
    else if (running) { await take(() => undefined); if (!appUpdate.next) return }
    if (appUpdate.step !== 'ready' && await take(() => there.loadUpdate()) !== 'ready') return
    // Nothing opens by itself over another app. Who left meanwhile finds the button when they come back.
    if (document.visibilityState === 'visible' && !there.installUpdate()) show(ask())
  } finally { getting = false }
}

export function putOffUpdate(): void {
  appUpdate.later = appUpdate.next
  uni.setStorageSync(LATER, appUpdate.next)
}

/** Called once, when the app has started. */
export function watchAppUpdate(): void {
  const there = shellUpdate()
  if (!there) return
  appUpdate.version = there.appVersion()
  appUpdate.later = String(uni.getStorageSync(LATER) || '')
  // What was found before is there at once. And a page that had to be opened anew goes on with what the shell is at.
  const said = ask()
  show(known(said))
  if (said.at === 'looking' || said.at === 'loading') void take(() => undefined, said.at === 'looking')
  // The start of the app comes first.
  setTimeout(() => void lookQuietly(), 3000)
  document.addEventListener('visibilitychange', () => void lookQuietly())
}

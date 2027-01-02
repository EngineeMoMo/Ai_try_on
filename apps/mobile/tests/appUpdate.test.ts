import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/** How it stands with a newer version, as the shell of the Android app says it (apps/android-shell/java/.../Update.java). */
interface Said { at: string, why?: string, version?: string, size?: number, loaded?: number, notes?: string[] }
const FOUND: Said = { at: 'found', version: '0.3.0', size: 4_000_000, loaded: 0, notes: ['一', '二'] }

/** The shell, played: `look` and `load` are what comes of a step, one answer for every time the page asks how it stands. The last one stays. */
function fakeShell() {
  const calls: string[] = []
  let coming: Said[] = [], said: Said = { at: '' }
  const shell = {
    calls, look: [{ at: 'looking' }, { at: 'current' }] as Said[], load: [] as Said[], opens: true,
    say: (now: Said) => { said = now; coming = [] },
    begin: () => '', appVersion: () => '0.2.0',
    lookForUpdate: () => { calls.push('look'); coming = [...shell.look] },
    loadUpdate: () => { calls.push('load'); coming = [...shell.load] },
    installUpdate: () => { calls.push('install'); return shell.opens },
    updateState: () => { said = coming.shift() ?? said; return JSON.stringify(said) },
  }
  return shell
}

let shell: ReturnType<typeof fakeShell>, stored: Map<string, unknown>, page: { visibilityState: string, back: Array<() => void> }
const HOUR = 60 * 60_000

/** The app as it starts: with what was stored before, and with the shell as it is. */
async function start(there = true) {
  vi.resetModules()
  page.back = []
  vi.stubGlobal('window', there ? { YixuShell: shell } : {})
  const [update, { network }] = await Promise.all([import('../src/platform/appUpdate'), import('../src/platform/network')])
  network.online = true
  update.watchAppUpdate()
  return { ...update, network, comesBack: async () => { page.back.forEach((listener) => listener()); await vi.advanceTimersByTimeAsync(5000) } }
}

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2027-01-02T08:00:00') })
  shell = fakeShell(); stored = new Map(); page = { visibilityState: 'visible', back: [] }
  vi.stubGlobal('uni', { getStorageSync: (key: string) => stored.get(key) ?? '', setStorageSync: (key: string, value: unknown) => { stored.set(key, value) } })
  // Vue, which is loaded afresh with every start, makes an element while it is loaded.
  vi.stubGlobal('document', { createElement: () => null, get visibilityState() { return page.visibilityState }, addEventListener: (_: string, listener: () => void) => { page.back.push(listener) } })
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

describe('安卓应用的新版本：页面这一边', () => {
  it('浏览器里没有这回事：没有版本，不查，点了也没有动静', async () => {
    const { appUpdate, updateNotice, lookForUpdate, getUpdate } = await start(false)
    await vi.advanceTimersByTimeAsync(10_000)
    await lookForUpdate(); await getUpdate()
    expect(appUpdate).toMatchObject({ version: '', step: '', next: '' })
    expect(updateNotice.value).toBe(false)
    expect(page.back).toEqual([])
    // An app from before there were updates has a shell without this part.
    vi.stubGlobal('window', { YixuShell: { begin: () => '' } })
    await lookForUpdate()
    expect(appUpdate.step).toBe('')
  })

  it('打开三秒以后自己查一次，查到了就提示；一天里不再查，第二天再查', async () => {
    shell.look = [{ at: 'looking' }, { at: 'looking' }, { at: 'current' }]
    const { appUpdate, updateNotice, comesBack } = await start()
    expect(appUpdate.version).toBe('0.2.0')
    await vi.advanceTimersByTimeAsync(2900)
    expect(shell.calls).toEqual([])
    await vi.advanceTimersByTimeAsync(2000)
    expect(shell.calls).toEqual(['look'])
    expect([appUpdate.step, updateNotice.value]).toEqual(['current', false])

    await vi.advanceTimersByTimeAsync(23 * HOUR); await comesBack()
    expect((await start()).appUpdate.step).toBe('') // Opened anew, it says nothing of yesterday's look.
    await vi.advanceTimersByTimeAsync(10_000)
    expect(shell.calls).toEqual(['look'])

    shell.look = [{ at: 'looking' }, FOUND]
    await vi.advanceTimersByTimeAsync(HOUR); const next = await start(); await vi.advanceTimersByTimeAsync(5000)
    expect(shell.calls).toEqual(['look', 'look'])
    expect(next.appUpdate).toMatchObject({ step: 'found', next: '0.3.0', size: 4_000_000, notes: ['一', '二'], problem: '' })
    expect(next.updateNotice.value).toBe(true)
    // What was found stays there, and once a day it is looked whether there is a still newer one.
    await vi.advanceTimersByTimeAsync(23 * HOUR); await next.comesBack()
    expect(shell.calls).toEqual(['look', 'look'])
    shell.look = [{ ...FOUND, at: 'looking' }, { ...FOUND, version: '0.3.1' }]
    await vi.advanceTimersByTimeAsync(HOUR); await next.comesBack()
    expect(shell.calls).toEqual(['look', 'look', 'look'])
    expect(next.appUpdate).toMatchObject({ step: 'found', next: '0.3.1' })
  })

  it('以前找到过的版本，一打开就提示，不用先查；每天查的时候提示不会收起来，连不上也还在', async () => {
    shell.say({ ...FOUND, loaded: 1_000_000 }); stored.set('yixu:update-looked', Date.now() - 23 * HOUR)
    const { appUpdate, updateNotice, comesBack } = await start(), still = () => [appUpdate.step, appUpdate.next, appUpdate.loaded, appUpdate.problem, updateNotice.value]
    expect(still()).toEqual(['found', '0.3.0', 1_000_000, '', true])
    await vi.advanceTimersByTimeAsync(10_000)
    expect(shell.calls).toEqual([])

    const before = { ...FOUND, loaded: 1_000_000 }, seen: unknown[] = []
    shell.look = [{ ...before, at: 'looking' }, { ...before, at: 'looking' }, { ...before, at: 'looking' }, { ...before, at: 'failed', why: 'network' }]
    await vi.advanceTimersByTimeAsync(HOUR); page.back.forEach((listener) => listener())
    for (let n = 0; n < 10; n++) { seen.push(still()); await vi.advanceTimersByTimeAsync(150) }
    expect(shell.calls).toEqual(['look'])
    expect(new Set(seen.map(String))).toEqual(new Set([String(['found', '0.3.0', 1_000_000, '', true])]))
    // GitHub has it no more: then there is nothing to put up a notice for.
    shell.look = [{ at: 'looking' }, { at: 'failed', why: 'none' }]
    await vi.advanceTimersByTimeAsync(HOUR); await comesBack()
    expect(shell.calls).toEqual(['look', 'look'])
    expect(still()).toEqual(['', '', 0, '', false])
  })

  it('应用正好自己在查的时候点“更新”：等它查完就下载；查出来没有新版本了，就不下', async () => {
    const before = { ...FOUND, loaded: 1_000_000 }
    shell.say(before)
    shell.look = [{ ...before, at: 'looking' }, { ...before, at: 'looking' }, { ...before, at: 'failed', why: 'network' }]; shell.load = [{ ...before, at: 'loading' }, { ...before, at: 'ready' }]
    const one = await start()
    await vi.advanceTimersByTimeAsync(3000)
    expect([shell.calls, one.appUpdate.step]).toEqual([['look'], 'found'])
    const end = one.getUpdate()
    expect(one.appUpdate.step).toBe('looking')
    await vi.advanceTimersByTimeAsync(2000); await end
    expect(shell.calls).toEqual(['look', 'load', 'install'])
    expect(one.appUpdate).toMatchObject({ step: 'ready', problem: '' })

    shell.say(before); shell.calls.length = 0; shell.look = [{ ...before, at: 'looking' }, { at: 'current' }]
    const other = await start()
    await vi.advanceTimersByTimeAsync(3000)
    const nothing = other.getUpdate(); await vi.advanceTimersByTimeAsync(2000); await nothing
    expect(shell.calls).toEqual(['look'])
    expect(other.appUpdate).toMatchObject({ step: 'current', next: '' })
  })

  it('自己查的时候连不上，什么也不说，一小时以后回到应用时再试', async () => {
    shell.look = [{ at: 'looking' }, { at: 'failed', why: 'network' }]
    const { appUpdate, updateNotice, comesBack } = await start()
    await vi.advanceTimersByTimeAsync(5000)
    expect(appUpdate).toMatchObject({ step: '', problem: '', next: '' })
    expect([updateNotice.value, stored.size]).toEqual([false, 0])
    await comesBack(); await comesBack()
    expect(shell.calls).toEqual(['look'])
    await vi.advanceTimersByTimeAsync(HOUR); await comesBack()
    expect(shell.calls).toEqual(['look', 'look'])
  })

  it('没有网、应用在后台的时候不查', async () => {
    const one = await start()
    one.network.online = false
    await vi.advanceTimersByTimeAsync(5000)
    one.network.online = true; page.visibilityState = 'hidden'
    await one.comesBack()
    expect(shell.calls).toEqual([])
    page.visibilityState = 'visible'; await one.comesBack()
    expect(shell.calls).toEqual(['look'])
  })

  it('“稍后”只管这一版：提示收起来，版本还看得到；再有更新的又会提示', async () => {
    shell.look = [FOUND]
    const { appUpdate, updateNotice, putOffUpdate } = await start()
    await vi.advanceTimersByTimeAsync(5000)
    expect(updateNotice.value).toBe(true)
    putOffUpdate()
    expect([updateNotice.value, appUpdate.next]).toEqual([false, '0.3.0'])
    const again = await start() // The page was opened anew; the shell still knows what it found.
    expect([again.updateNotice.value, again.appUpdate.next]).toEqual([false, '0.3.0'])
    shell.say({ at: '' }); shell.look = [{ ...FOUND, version: '0.4.0' }]
    await vi.advanceTimersByTimeAsync(25 * HOUR); const later = await start(); await vi.advanceTimersByTimeAsync(5000)
    expect([later.updateNotice.value, later.appUpdate.next]).toEqual([true, '0.4.0'])
  })

  it('一下就完的一步不会挡住后面的：接着查，接着下', async () => {
    shell.look = [{ at: 'current' }]
    const { appUpdate, lookForUpdate, getUpdate } = await start()
    await lookForUpdate()
    expect(appUpdate.step).toBe('current')
    shell.look = [FOUND]
    await lookForUpdate()
    expect(appUpdate.step).toBe('found')
    shell.load = [{ ...FOUND, at: 'ready', loaded: 4_000_000 }]
    await getUpdate()
    expect(shell.calls).toEqual(['look', 'look', 'load', 'install'])
  })

  it('自己点了“检查更新”，查不到就说为什么', async () => {
    const { appUpdate, lookForUpdate } = await start()
    for (const [why, words] of [['network', '连不上 GitHub'], ['busy', '过一小时再试'], ['none', '没有找到'], ['old', '更新的安卓系统'], ['foreign', '不是从衣序的 GitHub 页面来的'], ['something', '不对']] as const) {
      shell.look = [{ at: 'looking' }, { at: 'failed', why }]
      const end = lookForUpdate(); await vi.advanceTimersByTimeAsync(500); await end
      expect([appUpdate.step, appUpdate.next]).toEqual(['failed', ''])
      expect(appUpdate.problem).toContain(words)
    }
    expect(stored.size).toBe(0)
    // The look that the app takes by itself after the start does not come across it: what was said stays.
    await vi.advanceTimersByTimeAsync(5000)
    expect(appUpdate.step).toBe('failed')
    expect(shell.calls).toHaveLength(6)
    // An answer that is none is a failure as well, and not an endless wait.
    shell.updateState = () => 'nothing'
    await lookForUpdate()
    expect(appUpdate.step).toBe('failed')
  })

  it('下载的时候看得到进度；点两下也只下一次；好了就交给手机安装', async () => {
    shell.look = [FOUND]
    shell.load = [{ ...FOUND, at: 'loading' }, { ...FOUND, at: 'loading', loaded: 1_000_000 }, { ...FOUND, at: 'ready', loaded: 4_000_000 }]
    const { appUpdate, updateNotice, lookForUpdate, getUpdate } = await start()
    await lookForUpdate()
    const one = getUpdate(), two = getUpdate()
    expect([appUpdate.step, updateNotice.value]).toEqual(['loading', false])
    await vi.advanceTimersByTimeAsync(300)
    expect(appUpdate.loaded).toBe(1_000_000)
    await vi.advanceTimersByTimeAsync(300); await Promise.all([one, two])
    expect(shell.calls).toEqual(['look', 'load', 'install'])
    // Who said no to the phone finds the package still there: it goes to the installer again at once.
    await getUpdate()
    expect(shell.calls).toEqual(['look', 'load', 'install', 'install'])
    // When Android has cleared it away meanwhile, the page sees that it has to be fetched again.
    shell.opens = false; shell.installUpdate = () => { shell.calls.push('install'); shell.say(FOUND); return false }
    await getUpdate()
    expect(appUpdate.step).toBe('found')
  })

  it('没有下载完的，说已经下载的部分不用重下；再试的时候先重新问哪个是最新的', async () => {
    shell.look = [FOUND]
    shell.load = [{ ...FOUND, at: 'loading', loaded: 1_000_000 }, { ...FOUND, at: 'failed', why: 'network', loaded: 1_500_000 }]
    const { appUpdate, lookForUpdate, getUpdate } = await start()
    await lookForUpdate()
    const end = getUpdate(); await vi.advanceTimersByTimeAsync(400); await end
    expect(appUpdate).toMatchObject({ step: 'failed', next: '0.3.0', loaded: 1_500_000 })
    expect(appUpdate.problem).toContain('已经下载的部分不用重下')
    shell.look = [{ ...FOUND, version: '0.3.1' }]; shell.load = [{ ...FOUND, version: '0.3.1', at: 'ready' }]
    await getUpdate()
    expect(appUpdate.next).toBe('0.3.1')
    expect(shell.calls).toEqual(['look', 'load', 'look', 'load', 'install'])
    // When that question fails, it stays there: nothing is fetched.
    shell.say({ ...FOUND, at: 'failed', why: 'wrong' }); shell.load = [{ ...FOUND, at: 'failed', why: 'wrong' }]
    const other = await start(); shell.look = [FOUND]; await other.lookForUpdate(); await other.getUpdate()
    expect(other.appUpdate.problem).toContain('已经删掉了')
    shell.look = [{ ...FOUND, at: 'failed', why: 'busy' }]; shell.calls.length = 0
    await other.getUpdate()
    expect(shell.calls).toEqual(['look'])
    expect(other.appUpdate.problem).toContain('过一小时再试')
  })

  it('下载完的时候人不在，不自己跳出安装窗口；回来以后再点', async () => {
    shell.look = [FOUND]; shell.load = [{ ...FOUND, at: 'loading' }, { ...FOUND, at: 'ready' }]
    const { appUpdate, updateNotice, lookForUpdate, getUpdate } = await start()
    await lookForUpdate()
    const end = getUpdate()
    page.visibilityState = 'hidden'; await vi.advanceTimersByTimeAsync(400); await end
    expect(shell.calls).toEqual(['look', 'load'])
    page.visibilityState = 'visible'
    expect([appUpdate.step, updateNotice.value]).toEqual(['ready', true])
    await getUpdate()
    expect(shell.calls).toEqual(['look', 'load', 'install'])
  })

  it('页面重新打开时，接上外壳正在下载的那一个；上次没成的，版本还在，不提出了什么错', async () => {
    shell.say({ ...FOUND, at: 'loading', loaded: 1 })
    const { appUpdate } = await start()
    expect(appUpdate).toMatchObject({ step: 'loading', next: '0.3.0' })
    shell.say({ ...FOUND, at: 'ready' }); await vi.advanceTimersByTimeAsync(400)
    expect(appUpdate.step).toBe('ready')
    expect(shell.calls).toEqual([])
    shell.say({ ...FOUND, at: 'failed', why: 'network', loaded: 5 })
    expect((await start()).appUpdate).toMatchObject({ step: 'found', next: '0.3.0', loaded: 5, problem: '' })
    shell.say({ at: 'failed', why: 'network' })
    expect((await start()).appUpdate).toMatchObject({ step: '', next: '', problem: '' })
    // It was looking, for what it found before: that stays, and what comes of the look is taken over.
    shell.say({ ...FOUND, at: 'looking' })
    const again = await start()
    expect(again.appUpdate).toMatchObject({ step: 'found', next: '0.3.0' })
    shell.say({ ...FOUND, version: '0.3.1' }); await vi.advanceTimersByTimeAsync(400)
    expect(again.appUpdate.next).toBe('0.3.1')
  })
})

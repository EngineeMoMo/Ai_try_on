/**
 * The Android app on a device or an emulator (see e2e/android.ts for how it is reached, and tools/android/emulator.py for a test phone).
 *
 * What is checked here is what the shell adds around the web app. The phone's own windows (the picker, the camera, the choice of an
 * app in the share sheet) are not driven from here. e2e/android-server.e2e.ts is the app with a try-on server.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { type AndroidDevice, type Page } from 'playwright-core'
import { NORMAL, ORIGIN, PACKAGE, SERIAL, WINDOW, adb, attach, fileOnDevice, freshApp, inFront, kept, night, root, sha256, sleep, until } from './android'
import { button, closeSheet, field, nav, settings, sheet, started } from './app'
import { misfits } from './fits'
import { solidPng } from './png'
import { openWardrobe } from './wardrobe'

let device: AndroidDevice, page: Page
const problems: string[] = []
const connect = async (): Promise<Page> => { ({ device, page } = await attach(problems)); return page }
const toast = (text: string) => page.getByText(text).first().waitFor({ state: 'visible', timeout: 10_000 })
const mark = () => page.evaluate(() => { (window as unknown as { samePage: boolean }).samePage = true })
const marked = () => page.evaluate(() => (window as unknown as { samePage?: boolean }).samePage === true)
/** The files that wait in the app's own cache to be handed to another app. adb may look there only in a package built for testing. */
const waitingToGoOut = (): string[] => adb('shell', 'run-as', PACKAGE, 'ls', 'cache/out').trim().split(/\s+/).filter(Boolean)

describe.skipIf(!SERIAL)('安卓应用：装在设备上的那一个', () => {
  beforeAll(async () => {
    await root(false) // One of the checks is that a stranger cannot read the app's files, and root is no stranger.
    freshApp()
    await connect()
    await started(page)
  }, 60_000)
  afterAll(async () => { await device?.close() })

  it('页面是应用自己带的，守着网页版的规矩，认得外壳，不向别处要东西', async () => {
    const facts = await page.evaluate(async () => ({
      // What counts is whether a cookie stays, not what the web view says about itself: its newer versions say "enabled" and keep none.
      origin: location.origin, secure: isSecureContext, cookies: (() => { document.cookie = 'yixu-check=1; path=/; max-age=60'; return document.cookie })(),
      shell: ['begin', 'write', 'save', 'share', 'drop', 'copy', 'appVersion', 'lookForUpdate', 'loadUpdate', 'installUpdate', 'updateState'].filter((name) => typeof (window as unknown as { YixuShell?: Record<string, unknown> }).YixuShell?.[name] !== 'function'),
      workers: (await navigator.serviceWorker.getRegistrations()).length,
      rules: (await fetch('/')).headers.get('content-security-policy'),
      missing: (await fetch('/assets/nothing-here.js')).status, outside: (await fetch('/%2e%2e/AndroidManifest.xml')).status,
    }))
    expect(facts).toEqual({
      origin: ORIGIN, secure: true, cookies: '', shell: [], workers: 0, // None of the shell's functions is missing.
      rules: expect.stringContaining("connect-src 'self' https:; "), missing: 404, outside: 404,
    })
    expect(facts.rules).toContain("script-src 'self'; ")
    // The whole start once more, watched: every file comes out of the package. (The two questions above were answered with "not there", which the page notes as an error.)
    problems.length = 0
    await page.reload()
    await started(page)
    expect(problems).toEqual([])
  })

  it('没有浏览器才有的东西：“我的”里没有“添加到主屏幕”，服务地址要自己填，备份那一页说的是手机', async () => {
    await nav(page, '我的')
    await page.locator('.profile-list .cell').first().waitFor()
    expect(await page.locator('.profile-list .cell', { hasText: '添加到主屏幕' }).count()).toBe(0)
    await settings(page, '试穿服务')
    expect(await field(page, '试穿服务地址').inputValue()).toBe('')
    await page.goBack()
    await settings(page, '备份与导出')
    await page.getByText('衣服和照片只存在这台手机上。卸载衣序或清除它的数据会把它们删掉，记得定期备份。').waitFor()
    await page.goBack()
  })

  it('搭配图保存到手机的相册，和页面里的那一张逐字节相同；分享打开系统的分享面板', async () => {
    await nav(page, '今天')
    await button(page, '看看示例').first().click()
    await nav(page, '试衣间')
    await page.locator('.mode-tabs').waitFor()
    for (const name of ['蓝灰格纹围巾', '米色风衣', '蓝色条纹衬衫']) await page.locator('.rack-item', { hasText: name }).click()
    // The figure is there to be seen. On a web view from before Chrome 108 the stage once had no height at all: the layout asked for a unit it did not know.
    const stage = await page.locator('.stage .figure-box').evaluate((el) => { const box = el.getBoundingClientRect(); return { height: Math.round(box.height), bottom: Math.round(box.bottom), screen: innerHeight } })
    expect(stage.height).toBeGreaterThan(250)
    expect(stage.bottom).toBeLessThanOrEqual(stage.screen)
    // What the page makes is kept aside, to compare with what arrives on the phone.
    await page.evaluate(() => {
      const made: Blob[] = [], original = HTMLCanvasElement.prototype.toBlob
      Object.assign(window, { madePictures: made })
      HTMLCanvasElement.prototype.toBlob = function (callback: BlobCallback, ...rest: [string?, number?]) { original.call(this, (blob) => { if (blob) made.push(blob); callback(blob) }, ...rest) }
    })
    await page.locator('.stage-tool', { hasText: '分享' }).click()
    const share = sheet(page, '分享搭配')
    await share.locator('.look-image').waitFor()
    const made = await page.evaluate(async () => Array.from(new Uint8Array(await (window as unknown as { madePictures: Blob[] }).madePictures.at(-1)!.arrayBuffer())))
    expect(made.length).toBeGreaterThan(50_000)

    await share.locator('uni-button', { hasText: '保存图片' }).click()
    await toast('已保存到相册')
    const [picture] = kept('images')
    expect(kept('images')).toHaveLength(1)
    expect(picture).toMatchObject({ folder: 'Pictures/衣序/', size: made.length, type: 'image/jpeg', pending: '0' })
    expect(picture!.name).toMatch(/^搭配-\d{4}-\d{2}-\d{2}\.jpg$/)
    expect(sha256(fileOnDevice(`/sdcard/Pictures/衣序/${picture!.name}`))).toBe(sha256(Uint8Array.from(made)))

    await share.locator('uni-button', { hasText: /^分享$/ }).click()
    await until('the share sheet of the system', () => /Chooser/i.test(inFront()))
    // The picture lies in the app's own cache under a name nobody can guess, and a program that was not handed it cannot read it.
    if (!NORMAL) {
      const waiting = waitingToGoOut()
      expect(waiting).toHaveLength(1)
      expect(waiting[0]).toMatch(/^[0-9a-f]{32}$/)
      expect(adb('shell', `content read --uri content://${PACKAGE}.files/out/${waiting[0]}/x.jpg 2>&1 || true`)).toContain('Permission Denial')
    }
    adb('shell', 'input', 'keyevent', 'KEYCODE_BACK')
    await until('the app in front again', () => inFront().includes(PACKAGE))
    // The page is not told what was done in the system's sheet, so its own sheet stays for another try.
    expect(await share.isVisible()).toBe(true)
  })

  it('返回键先关窗口，再退到桌面；回来时应用和页面都还是原来的', async () => {
    await mark()
    await sheet(page, '分享搭配').waitFor()
    adb('shell', 'input', 'keyevent', 'KEYCODE_BACK')
    await sheet(page, '分享搭配').waitFor({ state: 'detached' })
    expect(inFront()).toContain(PACKAGE)
    const process = adb('shell', 'pidof', PACKAGE).trim()
    // To the first screen, and one more: out of the app.
    for (let step = 0; step < 6 && inFront().includes(PACKAGE); step++) { adb('shell', 'input', 'keyevent', 'KEYCODE_BACK'); await sleep(700) }
    expect(inFront()).not.toContain(PACKAGE)
    expect(adb('shell', 'pidof', PACKAGE).trim()).toBe(process)
    adb('shell', 'am', 'start', '-n', WINDOW)
    await until('the app in front again', () => inFront().includes(PACKAGE))
    expect(await marked()).toBe(true)
  })

  it('手机切到深色，页面跟着变；把手机横过来；页面都没有重新打开', async () => {
    await mark()
    const dark = () => page.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches)
    expect(await dark()).toBe(false)
    night(true)
    await until('the dark look', dark)
    night(false)
    await until('the light look', async () => !(await dark()))
    const wide = () => page.evaluate(() => innerWidth > innerHeight)
    const turn = (to: '0' | '1') => adb('shell', 'settings', 'put', 'system', 'user_rotation', to)
    adb('shell', 'settings', 'put', 'system', 'accelerometer_rotation', '0')
    // A moment after the look has changed, Android itself writes this setting back. What was asked for in that moment is lost, so it is asked again.
    await until('the screen on its side', async () => { if (!(await wide())) { turn('1'); await sleep(700) } return wide() }, 30_000)
    turn('0')
    await until('the screen upright', async () => !(await wide()), 30_000)
    expect(await marked()).toBe(true)
  })

  it('在手机里把字体调到最大，页面马上跟着变，没有重新打开；几个最挤的页面没有放不下的字', async () => {
    await mark()
    const set = (scale: string) => adb('shell', 'settings', 'put', 'system', 'font_scale', scale), told = () => page.evaluate(() => document.documentElement.style.getPropertyValue('--text')), faults: string[] = []
    const look = async (place: string) => { await sleep(400); for (const fault of await misfits(page)) faults.push(`${place}：${fault}`) }
    expect(await told()).toBe('1')
    try {
      set('2.0') // Since Android 14 the settings go up to twice; before that up to 1.3, and the number is taken all the same.
      await until('letters twice as large', async () => await told() === '2')
      await nav(page, '试衣间'); await page.locator('.rack-item', { hasText: '米色风衣' }).waitFor(); await look('搭配')
      await page.locator('.mode-tabs .tab', { hasText: 'AI 试穿' }).click(); await page.locator('.fitting-item').first().waitFor(); await look('AI 试穿')
      await page.locator('.mode-tabs .tab', { hasText: '搭配' }).click()
      await nav(page, '衣橱'); await page.locator('.garment-card').first().waitFor(); await look('衣橱')
      await page.locator('.garment-card .card-open').first().click(); await page.locator('.tool').first().waitFor(); await look('一件衣服')
      const bar = await page.locator('.modal-footer').evaluate((el) => ({ bottom: Math.round(el.getBoundingClientRect().bottom), screen: innerHeight }))
      expect(bar.bottom).toBe(bar.screen)
      await closeSheet(page)
      await nav(page, '今天'); await page.locator('.to-plan').click(); await page.locator('.day').first().waitFor(); await look('计划')
    } finally { set('1.0') }
    await until('letters as before', async () => await told() === '1')
    expect(faults).toEqual([])
    expect(await marked()).toBe(true)
    await nav(page, '试衣间')
  })

  it('外壳按原样收下文件，名字里的路径去掉，不认识的票不收', async () => {
    // Five megabytes and one byte of a pattern, handed over in pieces whose ends do not fall on the seams of base64.
    const size = 5 * 1024 * 1024 + 1, expected = new Uint8Array(size)
    for (let at = 0; at < size; at++) expected[at] = (at * 31 + (at >> 8) * 7) & 255
    const answers = await page.evaluate(async (length) => {
      const shell = (window as unknown as { YixuShell: { begin(title: string): string, write(ticket: string, piece: string): boolean, save(ticket: string): string, drop(ticket: string): void } }).YixuShell
      const bytes = new Uint8Array(length)
      for (let at = 0; at < length; at++) bytes[at] = (at * 31 + (at >> 8) * 7) & 255
      const text = (part: Uint8Array) => { let signs = ''; for (let at = 0; at < part.length; at += 0x8000) signs += String.fromCharCode(...part.subarray(at, at + 0x8000)); return btoa(signs) }
      const whole = shell.begin('yixu-check.bin')
      let written = true
      for (let at = 0; at < length; at += 300_000) written = shell.write(whole, text(bytes.subarray(at, at + 300_000))) && written
      const climbing = shell.begin('../../etc/passwd')
      shell.write(climbing, btoa('harmless'))
      const dropped = shell.begin('yixu-check-dropped.bin')
      shell.write(dropped, btoa('gone'))
      shell.drop(dropped)
      return { written, whole: shell.save(whole), climbing: shell.save(climbing), dropped: shell.save(dropped), noName: shell.begin(''), onlyDots: shell.begin('..'), unknown: shell.write('0123', 'AAAA'), twice: shell.save(whole), broken: (() => { const ticket = shell.begin('yixu-check-broken.bin'); return [shell.write(ticket, 'not base64 !!!'), shell.save(ticket)] })() }
    }, size)
    expect(answers).toEqual({ written: true, whole: 'downloads', climbing: 'downloads', dropped: '', noName: '', onlyDots: '', unknown: false, twice: '', broken: [false, ''] })
    const names = kept('downloads').map((file) => `${file.folder}${file.name}`).sort()
    expect(names).toEqual(['Download/etcpasswd', 'Download/yixu-check.bin'])
    expect(sha256(fileOnDevice('/sdcard/Download/yixu-check.bin'))).toBe(sha256(expected))
    expect(fileOnDevice('/sdcard/Download/etcpasswd').toString()).toBe('harmless')
    if (!NORMAL) expect(waitingToGoOut()).toHaveLength(1) // the picture that was shared
  })

  it('页面要整个屏幕时给它，返回键收回来；复制的字到了手机的剪贴板', async () => {
    await settings(page, '试穿服务')
    const address = field(page, '试穿服务地址')
    await address.waitFor()
    await mark()
    // A video's button for the whole screen asks the same of the app as this.
    await page.evaluate(() => {
      const one = document.createElement('button')
      one.id = 'whole-screen'; one.textContent = 'whole'; one.style.cssText = 'position:fixed;left:8px;top:8px;z-index:99999;padding:12px'
      one.onclick = () => { void document.documentElement.requestFullscreen() }
      document.body.appendChild(one)
    })
    await page.locator('#whole-screen').click()
    await until('the whole screen', () => page.evaluate(() => document.fullscreenElement !== null))
    // Nobody presses back in the same instant. A phone that has not shown it yet would by now have Android's own hint about the whole screen up, which takes the keys (see freshApp).
    await sleep(2000)
    adb('shell', 'input', 'keyevent', 'KEYCODE_BACK')
    await until('the usual screen again', () => page.evaluate(() => document.fullscreenElement === null))
    await page.evaluate(() => document.getElementById('whole-screen')!.remove())
    // Back gave the screen back and did nothing more: the same page, on the same screen of it.
    expect(inFront()).toContain(PACKAGE)
    expect(await marked()).toBe(true)
    expect(await address.isVisible()).toBe(true)

    const copy = (text: string) => page.evaluate((words) => (window as unknown as { YixuShell: { copy(text: string): boolean } }).YixuShell.copy(words), text)
    expect(await copy('衣序-ABCD-1234')).toBe(true)
    await address.click()
    adb('shell', 'input', 'keyevent', 'KEYCODE_PASTE')
    await expect.poll(() => address.inputValue(), { timeout: 10_000 }).toBe('衣序-ABCD-1234')
    expect([await copy(''), await copy('x'.repeat(10_001))]).toEqual([false, false])
    await address.fill('')
    // The keyboard goes away with the field, so that the next press of back is for the app.
    await address.evaluate((input: HTMLInputElement) => input.blur())
    await until('the keyboard gone', () => !adb('shell', 'dumpsys', 'input_method').includes('mInputShown=true'))
    await page.goBack()
  })

  it('表格和备份保存到“下载”文件夹；链接走出应用，在手机的浏览器里打开', async () => {
    await openWardrobe(page, ORIGIN, [
      { name: '白衬衫', photo: solidPng(60, 80, [240, 240, 236]) },
      { name: '想买的风衣', category: 'outerwear', collection: 'wishlist', shoppingStatus: 'considering', productUrl: 'https://example.com/coat?size=m' },
    ])
    await settings(page, '备份与导出')
    await page.locator('.cell', { hasText: '导出表格' }).click()
    await toast('已保存到“下载”文件夹')
    const table = kept('downloads').find((file) => file.name.startsWith('衣序衣服清单-'))!
    expect(table).toMatchObject({ folder: 'Download/', pending: '0' })
    expect(table.name).toMatch(/^衣序衣服清单-\d{4}-\d{2}-\d{2}\.csv$/)
    expect(fileOnDevice(`/sdcard/Download/${table.name}`).toString('utf8')).toContain('白衬衫')

    await field(page, '备份密码').fill('correct-horse-battery')
    await button(page, '导出备份').click()
    await toast('已保存到“下载”文件夹，请保存好密码')
    const backup = kept('downloads').find((file) => file.name.startsWith('衣序备份-'))!
    expect(backup.name).toMatch(/^衣序备份-\d{4}-\d{2}-\d{2}\.yixu$/)
    const bytes = fileOnDevice(`/sdcard/Download/${backup.name}`)
    expect(bytes.length).toBe(backup.size)
    expect(bytes.subarray(0, 4).toString('latin1')).toBe('YXB2')

    await mark()
    await page.goBack()
    await nav(page, '衣橱')
    await page.locator('.tabs .tab', { hasText: '想买' }).click()
    await page.locator('.garment-card', { hasText: '想买的风衣' }).locator('.card-open').click()
    // The app stops this page from going there and hands the address to the browser; the tool is told not to wait for a page that never comes.
    await page.locator('.visit').click({ noWaitAfter: true })
    await until('the browser of the phone', () => !inFront().includes(PACKAGE) && inFront().includes('/'))
    expect(adb('shell', 'dumpsys', 'activity', 'activities')).toContain('dat=https://example.com/coat?size=m')
    adb('shell', 'am', 'start', '-n', WINDOW)
    await until('the app in front again', () => inFront().includes(PACKAGE))
    expect(await marked()).toBe(true)
    expect(page.url()).toContain(ORIGIN)
  })

  it('页面的进程没了，应用自己把页面重新打开', async () => {
    await sleep(10_000) // A page that dies in its first seconds is not opened again: it would die for ever.
    const process = adb('shell', 'pidof', PACKAGE).trim()
    await mark()
    await page.goto('chrome://crash').catch(() => undefined)
    await device.close()
    await sleep(2000)
    page = await connect()
    await started(page)
    expect(await marked()).toBe(false)
    expect(adb('shell', 'pidof', PACKAGE).trim()).toBe(process)
    expect(await page.evaluate(() => location.origin)).toBe(ORIGIN)
    // The wardrobe is on the phone, not in the page: it is there again.
    await nav(page, '衣橱')
    await page.locator('.garment-card', { hasText: '白衬衫' }).waitFor()
  })
})

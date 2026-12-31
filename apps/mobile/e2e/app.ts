import { type Locator, type Page } from 'playwright-core'

/** The places and words of the app that several browser tests need, so that a change of the screen is a change here. */
export const button = (page: Page, text: string): Locator => page.locator('uni-button', { hasText: text })
export const field = (page: Page, label: string): Locator => page.locator(`uni-input[aria-label="${label}"] input`)
/** The start page is on the screen. */
export const started = (page: Page): Promise<void> => page.locator('.today-look').waitFor()
/** A place in the menu: at the side of a wide screen, at the bottom of a phone. */
export const nav = (page: Page, name: string): Promise<void> => page.locator('.main-nav .nav-item:visible, .bottom-nav uni-button:visible', { hasText: name }).click()
/** One of the settings behind 我的. */
export async function settings(page: Page, name: string): Promise<void> {
  await nav(page, '我的')
  await page.locator('.profile-list .cell', { hasText: name }).click()
}
/** Connects to the address that is filled in already: the server that the app came from. Gives back what the app says about it. */
export async function connect(page: Page, token = ''): Promise<string> {
  await settings(page, '试穿服务')
  if (token) await field(page, '服务访问口令').fill(token)
  await button(page, '保存并连接').click()
  await page.locator('.connection', { hasText: '已连接' }).waitFor()
  return (await page.locator('.connection').innerText()).trim()
}
/** A sheet, by the title at its top. */
export const sheet = (page: Page, title: string): Locator => page.getByRole('dialog', { name: title, exact: true })
export async function closeSheet(page: Page): Promise<void> {
  await page.keyboard.press('Escape')
  await page.locator('.modal-backdrop').waitFor({ state: 'detached' })
  await page.waitForTimeout(150) // The step in the history that it held is given back a moment later, and opening the page anew must not cross that.
}
/** The step in the history that a sheet held is given back a moment after it closed, and the browser lets go of a page load that crosses that. */
async function stepGivenBack(page: Page): Promise<void> {
  await page.waitForTimeout(80)
  await page.waitForFunction(() => !(history.state as { over?: boolean } | null)?.over, undefined, { timeout: 2000 }).catch(() => undefined)
}
/** Loads the page again. */
export async function reload(page: Page): Promise<void> { await stepGivenBack(page); await page.reload() }
/** Opens the app anew in a page that has been used already, where a sheet may just have closed. */
export async function reopen(page: Page, url: string): Promise<void> { await stepGivenBack(page); await page.goto(url) }
export interface PickedFile { name: string, mimeType: string, buffer: Buffer }
/** Photos for the wardrobe, through the plus in the corner. The form of the first one opens. */
export async function addPhotos(page: Page, files: PickedFile[]): Promise<void> {
  await nav(page, '衣橱')
  await page.locator('uni-button[aria-label="添加衣服"]').click()
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.locator('.pop-item', { hasText: '从相册选' }).click()])
  await chooser.setFiles(files)
  await sheet(page, '编辑衣服').waitFor()
}
/** From the card of a garment to its form. */
export async function edit(page: Page, card: Locator): Promise<void> {
  await card.locator('.card-open').click()
  await page.locator('.tool', { hasText: '编辑' }).click()
  await sheet(page, '编辑衣服').waitFor()
}
/** What “调整抠图” shows as the result: the address of a picture that is made anew with every change. */
export const cutoutShown = (page: Page): Promise<string> => page.locator('.checker .photo-fill').evaluate((el) => getComputedStyle(el).backgroundImage)
/** A tap on one of the two pictures of “调整抠图”, and the wait for the new result: x and y as shares of the picture in that frame, which is `width` x `height`. */
export async function tapCutout(page: Page, where: 'original' | 'checker', x: number, y: number, width: number, height: number): Promise<void> {
  const frame = (await page.locator(`.photo-frame.${where}`).boundingBox())!, scale = Math.min(frame.width / width, frame.height / height), before = await cutoutShown(page)
  await page.mouse.click(frame.x + frame.width / 2 + (x - 0.5) * width * scale, frame.y + frame.height / 2 + (y - 0.5) * height * scale)
  await page.waitForFunction((was) => getComputedStyle(document.querySelector('.checker .photo-fill')!).backgroundImage !== was, before, { timeout: 10_000 })
}
/** Everything that slid or faded in has come to rest: colours and places are only true then. */
export const still = (page: Page) => page.waitForFunction(() => document.getAnimations().every((one) => one.playState !== 'running' || one.effect?.getComputedTiming().iterations === Infinity))
/** The clothes on the figure, each as “下装：牛仔裤”. */
export const worn = (page: Page): Promise<string[]> => page.locator('.stage .piece').evaluateAll((pieces) => pieces.map((piece) => piece.getAttribute('aria-label') ?? ''))

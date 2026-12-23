import { chromium, type Browser, type Page } from 'playwright-core'

export async function confirmAgreement(page: Page): Promise<void> {
  await page.getByRole('checkbox', { name: '我已阅读并同意《衣序用户协议》' }).click()
  await page.getByRole('button', { name: '同意并继续', exact: true }).click()
}

export async function launchBrowser(): Promise<Browser> {
  const channels = process.env.CI ? [undefined, 'chrome', 'msedge'] : ['msedge', 'chrome', undefined]
  for (const channel of channels) {
    try { return await chromium.launch({ channel }) } catch {}
  }
  throw new Error('Install a browser with: npx playwright-core install --with-deps chromium')
}

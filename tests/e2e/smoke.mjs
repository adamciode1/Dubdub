// Requires: npm i -D playwright-core  (uses system Chrome; set CHROME=/path/to/chrome if needed)
// Run against `npm run dev` on :4173 (default) or set BASE=https://dubdub-flax.vercel.app
import { chromium } from 'playwright-core'
import { mkdirSync } from 'node:fs'
mkdirSync('test-output', { recursive: true })
const PROXY_ARGS = process.env.HTTPS_PROXY ? [`--proxy-server=${process.env.HTTPS_PROXY.replace(/\/\/[^@]*@/, '//')}`, '--proxy-bypass-list=localhost;127.0.0.1'] : []
const shot = (p, n) => p.screenshot({ path: `test-output/${n}.png` })
const browser = await chromium.launch({
  executablePath: process.env.CHROME || '/usr/bin/google-chrome',
  args: [...PROXY_ARGS, '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required', '--no-sandbox'],
})
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, permissions: ['microphone'], acceptDownloads: true })
const page = await ctx.newPage()
const logs = []
page.on('console', (m) => logs.push(`[${m.type()}] ${m.text()}`))
page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`))
const t0 = Date.now()
const step = (s) => console.log(`${((Date.now() - t0) / 1000).toFixed(1)}s ${s}`)
try {
  await page.goto((process.env.BASE || 'http://localhost:4173') + '/#/browse')
  await page.waitForSelector('text=Import', { timeout: 30000 })
  step('browse loaded')
  await page.waitForTimeout(1500)
  await shot(page, '01-browse')
  await page.goto((process.env.BASE || 'http://localhost:4173') + '/#/library')
  await page.fill('input[placeholder^="Paste a GameBanana"]', 'https://gamebanana.com/mods/659152')
  await page.keyboard.press('Enter')
  step('import started')
  await page.waitForSelector('text=Dub it now', { timeout: 240000 })
  step('import done')
  await shot(page, '02-imported')
  await page.click('text=Dub it now')
  await page.waitForSelector('text=Hear', { timeout: 20000 })
  await page.waitForTimeout(2000)
  step('studio open')
  await shot(page, '03-studio')
  // record a line with fake mic
  await page.click('button[title="Record (R)"]')
  step('recording...')
  await page.waitForTimeout(1500)
  await shot(page, '04-recording')
  await page.waitForFunction(() => !document.querySelector('button[title="Record (R)"]')?.textContent?.match(/Stop|Get ready/), null, { timeout: 30000 })
  step('record finished')
  await page.waitForTimeout(800)
  await page.click('text=Line 1', { timeout: 2000 }).catch(() => {})
  await page.locator('aside button').filter({ hasText: 'Peter, what' }).first().click()
  await page.waitForTimeout(800)
  await shot(page, '05-after-take')
  await page.click('text=Pro timeline')
  await page.waitForTimeout(1200)
  await page.evaluate(() => window.scrollTo(0, 10000))
  await page.locator('main').evaluate((m) => (m.scrollTop = 10000))
  await shot(page, '06-timeline')
  await page.click('text=Watch dub')
  await page.waitForSelector('text=MP4 video')
  const dl = page.waitForEvent('download', { timeout: 180000 })
  await page.click('text=MP4 video')
  const d = await dl
  await d.saveAs('test-output/out.mp4')
  step('exported mp4')
  await shot(page, '07-export')
} catch (e) {
  console.log('ERROR', e.message)
  await shot(page, 'err')
} finally {
  console.log(logs.filter((l) => !l.includes('[debug]')).slice(-25).join('\n'))
  await browser.close()
}

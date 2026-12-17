// Requires: npm i -D playwright-core  (uses system Chrome; set CHROME=/path/to/chrome if needed)
// Run against `npm run dev` on :4173 (default) or set BASE=https://dubdub-flax.vercel.app
import { chromium } from 'playwright-core'
import { mkdirSync } from 'node:fs'
mkdirSync('test-output', { recursive: true })
const PROXY_ARGS = process.env.HTTPS_PROXY ? [`--proxy-server=${process.env.HTTPS_PROXY.replace(/\/\/[^@]*@/, '//')}`, '--proxy-bypass-list=localhost;127.0.0.1'] : []
const UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1'
const b = await chromium.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', args: [...PROXY_ARGS, '--no-sandbox'] })
const c = await b.newContext({ userAgent: UA, viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true })
const p = await c.newPage()
const t0 = Date.now(); const step = (s) => console.log(`${((Date.now() - t0) / 1000).toFixed(1)}s ${s}`)
try {
  await p.goto((process.env.BASE || 'https://dubdub-flax.vercel.app') + '/#/browse')
  await p.waitForSelector('main button:has-text("Import")', { timeout: 30000 })
  const err1 = await p.locator('text=Couldn’t reach').count()
  step('GameBanana grid loaded, error banner: ' + err1)
  await p.waitForTimeout(1500); await p.screenshot({ path: 'test-output/ios1.png' })
  await p.click('text=ChoicerVoicer.games picks')
  await p.waitForTimeout(3000)
  const imgs = await p.locator('main img').evaluateAll((a) => a.filter((i) => i.complete && i.naturalWidth > 0).length)
  step('curated: error banner ' + (await p.locator('text=Couldn’t reach').count()) + ', thumbs loaded ' + imgs)
  await p.screenshot({ path: 'test-output/ios2.png' })
  await p.locator('main button:has-text("Import")').first().click()
  await p.waitForSelector('text=Dub it now', { timeout: 240000 })
  step('imported from card')
} catch (e) { console.log('ERROR', e.message); await p.screenshot({ path: 'test-output/ioserr.png' }) } finally { await b.close() }

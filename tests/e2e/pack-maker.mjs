// Requires: npm i -D playwright-core  (uses system Chrome; set CHROME=/path/to/chrome if needed)
// Make the test clip first (12 s test pattern with 3 tone "lines"):
//   ffmpeg -f lavfi -i testsrc=size=640x360:rate=24:duration=12 -f lavfi -i sine=frequency=300:duration=12 -af "volume='if(between(t,1,2.5)+between(t,4,5.2)+between(t,7,9),1,0)':eval=frame" -c:v libx264 -pix_fmt yuv420p -c:a aac -shortest test-output/clip.mp4
// Run against `npm run dev` on :4173 (default) or set BASE=https://dubdub-flax.vercel.app
import { chromium } from 'playwright-core'
import { mkdirSync } from 'node:fs'
mkdirSync('test-output', { recursive: true })
const PROXY_ARGS = process.env.HTTPS_PROXY ? [`--proxy-server=${process.env.HTTPS_PROXY.replace(/\/\/[^@]*@/, '//')}`, '--proxy-bypass-list=localhost;127.0.0.1'] : []
const browser = await chromium.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', args: [...PROXY_ARGS, '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required', '--no-sandbox'] })
const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 }, acceptDownloads: true })
const p = await ctx.newPage()
p.on('pageerror', (e) => console.log('[pageerror]', e.message))
p.on('console', (m) => m.type() === 'error' && console.log('[err]', m.text().slice(0, 200)))
const t0 = Date.now(); const step = (s) => console.log(`${((Date.now() - t0) / 1000).toFixed(1)}s ${s}`)
try {
  await p.goto((process.env.BASE || 'http://localhost:4173') + '/#/maker')
  await p.setInputFiles('input[type=file][accept^="video"]', process.env.CLIP || 'test-output/clip.mp4')
  await p.waitForSelector('text=Auto-detect lines')
  await p.waitForFunction(() => !document.querySelector('button:has(svg) ') || ![...document.querySelectorAll('button')].find(b => b.textContent.includes('Auto-detect'))?.disabled, null, { timeout: 60000 })
  step('audio ready')
  await p.click('text=Auto-detect lines')
  await p.waitForTimeout(500)
  const n = await p.locator('input[placeholder="What do they say?"]').count()
  step('lines detected: ' + n)
  const caps = p.locator('input[placeholder="What do they say?"]')
  for (let i = 0; i < n; i++) await caps.nth(i).fill(`Test line number ${i + 1}`)
  await p.screenshot({ path: 'test-output/m1-maker.png' })
  const dl = p.waitForEvent('download', { timeout: 240000 })
  await p.click('text=Build & start dubbing')
  const d = await dl; await d.saveAs('test-output/maker-out.zip')
  step('zip built')
  await p.waitForSelector('button[title="Record (R)"]', { timeout: 120000 })
  step('opened in studio')
  await p.waitForTimeout(1500)
  await p.screenshot({ path: 'test-output/m2-studio.png' })
} catch (e) { console.log('ERROR', e.message); await p.screenshot({ path: 'test-output/merr.png' }) } finally { await browser.close() }

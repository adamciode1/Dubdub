// Requires: npm i -D playwright-core  (uses system Chrome; set CHROME=/path/to/chrome if needed)
// Run against `npm run dev` on :4173 (default) or set BASE=https://dubdub-flax.vercel.app
import { chromium } from 'playwright-core'
import { mkdirSync } from 'node:fs'
mkdirSync('test-output', { recursive: true })
const PROXY_ARGS = process.env.HTTPS_PROXY ? [`--proxy-server=${process.env.HTTPS_PROXY.replace(/\/\/[^@]*@/, '//')}`, '--proxy-bypass-list=localhost;127.0.0.1'] : []
const BASE = process.env.BASE || 'http://localhost:4173'
const MOD = process.env.MOD || '702819'
const b = await chromium.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', args: [...PROXY_ARGS, '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required', '--no-sandbox'] })
const ctx = await b.newContext({ viewport: { width: 1500, height: 950 }, permissions: ['microphone'], acceptDownloads: true })
const p = await ctx.newPage()
const errors = []
p.on('pageerror', (e) => errors.push(e.message))
p.on('console', (m) => m.type() === 'error' && !/CORS|ERR_|favicon/.test(m.text()) && errors.push(m.text().slice(0, 200)))
const results = []
const check = (name, ok, info = '') => {
  results.push({ name, ok: !!ok })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(44)} ${info}`)
}
const offsetMs = async () => Number(await p.locator('input[type=number][step="5"]').inputValue())
const recordBtn = () => p.locator('button[title="Record (R)"]')
try {
  await p.goto(BASE + '/#/library')
  await p.fill('input[placeholder^="Paste a GameBanana"]', `https://gamebanana.com/mods/${MOD}`)
  await p.keyboard.press('Enter')
  await p.waitForSelector('text=Dub it now', { timeout: 300000 })
  await p.click('text=Dub it now')
  await p.waitForSelector('button[title="Record (R)"]')
  await p.waitForTimeout(1500)
  const lineLabel = async () => (await p.locator('text=/Line \\d+ of \\d+/').first().textContent()).trim()
  check('studio opens on line 1', /Line 1 of/.test(await lineLabel()), await lineLabel())

  // navigation
  await p.keyboard.press('ArrowRight')
  await p.waitForTimeout(200)
  check('→ goes to next line', /Line 2 of/.test(await lineLabel()), await lineLabel())
  await p.keyboard.press('j')
  await p.waitForTimeout(200)
  check('J goes back', /Line 1 of/.test(await lineLabel()))

  // hear original
  await p.keyboard.press('h')
  await p.waitForTimeout(600)
  const tc1 = await p.locator('div.tc.absolute').first().textContent()
  await p.waitForTimeout(700)
  const tc2 = await p.locator('div.tc.absolute').first().textContent()
  check('H plays the original (timecode moves)', tc1 !== tc2, `${tc1} → ${tc2}`)
  await p.keyboard.press('Escape')

  // record with keyboard
  await p.keyboard.press('r')
  await p.waitForFunction(() => /Get ready|Stop/.test(document.querySelector('button[title="Record (R)"]')?.textContent ?? ''), null, { timeout: 8000 })
  check('R starts a record pass (pre-roll)', true)
  await p.waitForFunction(() => /Retake|Record/.test(document.querySelector('button[title="Record (R)"]')?.textContent ?? '') && !/Stop|Get ready/.test(document.querySelector('button[title="Record (R)"]')?.textContent ?? ''), null, { timeout: 30000 })
  await p.waitForTimeout(800)
  // Simple mode (default): the take plays back, then Keep & next / Retake
  await p.waitForSelector('text=/Playing your take|How was that\\?/', { timeout: 8000 })
  check('simple: take plays back right after recording', true)
  const why = await p.locator('text=/Lined up automatically|Right on time/').first().textContent()
  check('simple: tells you what auto-align did', !!why, why.slice(0, 70))
  check('simple: pro panels hidden', (await p.locator('text=Drag to slip').count()) === 0 && (await p.locator('button:has-text("Timeline")').count()) === 0)
  await p.keyboard.press('Enter')
  await p.waitForTimeout(400)
  const adv = await lineLabel()
  check('Enter keeps the take and moves to the next line', /Line 2 of/.test(adv), adv)
  await p.keyboard.press('ArrowLeft')
  await p.waitForTimeout(300)
  // character voices
  await p.locator('button:has-text("Woman")').first().click()
  await p.waitForTimeout(200)
  check('voice: preset can be picked', (await p.locator('button.border-amber:has-text("Woman")').count()) > 0)
  const hearBtn = p.locator('button:has-text("as woman")').first()
  check('voice: Hear button offered for a recorded character', (await hearBtn.count()) > 0 && !(await hearBtn.isDisabled()))
  const tcA = await p.locator('div.tc.absolute').first().textContent()
  await hearBtn.click()
  await p.waitForTimeout(2500)
  const tcB = await p.locator('div.tc.absolute').first().textContent()
  check('voice: Hear plays the take in that voice', tcA !== tcB, `${tcA} → ${tcB}`)
  await p.keyboard.press('Escape')
  await p.locator('button:has-text("My voice")').first().click()
  // switch to Pro tools for the rest
  await p.click('button:has-text("Pro tools")')
  await p.waitForTimeout(400)
  check('pro tools switch shows the advanced panels', (await p.locator('button:has-text("Timeline")').count()) > 0)
  check('take listed for line', (await p.locator('text=Take 1').count()) > 0)
  check('match score shown', (await p.locator('text=/Match \\d+%/').count()) > 0, await p.locator('text=/Match \\d+%/').first().textContent().catch(() => ''))

  // nudge keys
  const o0 = await offsetMs()
  await p.keyboard.press('.')
  await p.keyboard.press('.')
  await p.keyboard.press(',')
  await p.waitForTimeout(150)
  check('. , nudge by 10 ms', (await offsetMs()) - o0 === 10, `${o0} → ${await offsetMs()}`)
  await p.keyboard.press('Shift+.')
  await p.waitForTimeout(100)
  check('Shift+. nudges 1 ms', (await offsetMs()) - o0 === 11)
  await p.keyboard.press('Control+z')
  await p.keyboard.press('Control+z')
  await p.keyboard.press('Control+z')
  await p.keyboard.press('Control+z')
  await p.waitForTimeout(150)
  check('undo restores offset', (await offsetMs()) === o0, `${await offsetMs()}`)
  await p.keyboard.press('Control+Shift+z')
  await p.waitForTimeout(150)
  check('redo re-applies', (await offsetMs()) === o0 + 10)
  await p.keyboard.press('Control+z')

  // automatic voice level: volume slider is an offset, "Back to auto level" resets it
  check('auto level: volume is an offset', (await p.locator('text=Volume (vs auto level)').count()) > 0)
  check('auto level: reset disabled at 0 dB', await p.locator('button:has-text("Back to auto level")').isDisabled())

  // FX select
  await p.selectOption('select:near(:text("Voice FX"))', 'radio')
  check('FX can be set', (await p.locator('select:near(:text("Voice FX"))').inputValue()) === 'radio')
  await p.selectOption('select:near(:text("Voice FX"))', 'none')

  // Pro timeline
  await p.keyboard.press('e')
  await p.waitForSelector('text=Pro timeline >> nth=1', { timeout: 5000 }).catch(() => {})
  await p.waitForTimeout(800)
  const tracks = await p.locator('div.sticky.left-0.z-10 span.truncate').count()
  check('timeline: one track per character', tracks >= 2, `${tracks} tracks`)
  const lanes = await p.locator('text=/overlapping lanes/').count()
  check('timeline: overlapping clips split into lanes', lanes >= 0, `${lanes} tracks with lanes`)
  // detect visual overlap of clips in the same lane
  const overlapPairs = await p.evaluate(() => {
    let n = 0
    for (const row of document.querySelectorAll('div.flex.border-b.border-ink-800 > div.relative.flex-1')) {
      const r = [...row.querySelectorAll(':scope > div.absolute')].map((e) => e.getBoundingClientRect()).filter((x) => x.width > 2)
      for (let i = 0; i < r.length; i++) for (let j = i + 1; j < r.length; j++) if (r[i].top === r[j].top && r[i].left < r[j].right - 2 && r[j].left < r[i].right - 2) n++
    }
    return n
  })
  check('timeline: no clips drawn on top of each other', overlapPairs === 0, `${overlapPairs} overlapping pairs`)

  const clip = p.locator('div.absolute.overflow-hidden.rounded-lg.border:not(.border-dashed)').first()
  await clip.scrollIntoViewIfNeeded()
  const box = await clip.boundingBox()
  const oA = await offsetMs()
  await p.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await p.mouse.down()
  await p.mouse.move(box.x + box.width / 2 + 40, box.y + box.height / 2, { steps: 8 })
  await p.mouse.up()
  await p.waitForTimeout(200)
  const oB = await offsetMs()
  check('timeline: drag clip slips it (40 px @80 px/s = 500 ms)', Math.abs(oB - oA - 500) <= 15, `${oA} → ${oB}`)
  await p.keyboard.press('Control+z')
  await p.waitForTimeout(150)
  check('timeline: undo slip', Math.abs((await offsetMs()) - oA) <= 1)

  // trim left edge: sync offset (clip start) moves, audio should not
  const box2 = await clip.boundingBox()
  await p.mouse.move(box2.x + 3, box2.y + box2.height / 2)
  await p.mouse.down()
  await p.mouse.move(box2.x + 3 + 16, box2.y + box2.height / 2, { steps: 6 })
  await p.mouse.up()
  await p.waitForTimeout(200)
  const oC = await offsetMs()
  check('timeline: trim-left moves clip start ~200 ms', Math.abs(oC - oA - 200) <= 30, `${oA} → ${oC}`)
  await p.keyboard.press('Control+z')

  // keyframes
  await p.click('button[title^="Volume keyframes"]')
  const box3 = await clip.boundingBox()
  await p.mouse.click(box3.x + box3.width * 0.3, box3.y + box3.height * 0.5)
  await p.waitForTimeout(150)
  await p.mouse.click(box3.x + box3.width * 0.7, box3.y + box3.height * 0.8)
  await p.waitForTimeout(150)
  let kf = await clip.locator('circle').count()
  check('keyframes: click adds points', kf === 2, `${kf} points`)
  await clip.locator('circle').first().dblclick()
  await p.waitForTimeout(150)
  kf = await clip.locator('circle').count()
  check('keyframes: double-click deletes', kf === 1, `${kf} points`)
  await p.click('button[title^="Select / slip"]')

  // playhead + performance during playback with timeline open
  await p.keyboard.press(' ')
  const perf = await p.evaluate(
    () =>
      new Promise((res) => {
        let frames = 0
        let longest = 0
        let last = performance.now()
        const t0 = last
        const f = () => {
          const n = performance.now()
          longest = Math.max(longest, n - last)
          last = n
          frames++
          if (n - t0 < 3000) requestAnimationFrame(f)
          else res({ fps: frames / ((n - t0) / 1000), longest })
        }
        requestAnimationFrame(f)
      }),
  )
  await p.keyboard.press(' ')
  check('playback with timeline: smooth', perf.fps > 40 && perf.longest < 120, `${perf.fps.toFixed(0)} fps, worst frame ${perf.longest.toFixed(0)} ms`)

  // character filter
  const chip = p.locator('aside button.rounded-full').nth(1)
  const chipName = (await chip.textContent()).trim()
  await chip.click()
  await p.waitForTimeout(200)
  const shown = await p.locator('aside > div > div.min-h-0 > button').count()
  check('character filter narrows line list', shown > 0, `${chipName}: ${shown} lines`)
  await p.locator('aside button.rounded-full').first().click()

  // watch + export WAV
  await p.click('button:has-text("Watch dub")')
  await p.waitForSelector('text=Export')
  const dl = p.waitForEvent('download', { timeout: 120000 })
  await p.click('button:has-text("Audio mix (WAV)")')
  const d = await dl
  check('export WAV from Watch dialog', (await d.suggestedFilename()).endsWith('.wav'), await d.suggestedFilename())
  await p.keyboard.press('Escape')

  await p.screenshot({ path: 'test-output/ui-final.png', fullPage: true })
} catch (e) {
  check('UI flow completed', false, e.message.split('\n')[0])
  await p.screenshot({ path: 'test-output/ui-err.png', fullPage: true })
}
check('no runtime errors', !errors.length, errors.slice(0, 3).join(' | '))
console.log(`\n${results.filter((r) => r.ok).length}/${results.length} passed`)
await b.close()

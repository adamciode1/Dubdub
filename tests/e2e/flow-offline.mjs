// End-to-end UI flow without network: builds a synthetic pack in the page (no GameBanana), imports it,
// records a line through the real Studio button (Chrome fake mic), exports a WAV, then runs the party
// "I'm finished" → automatic premiere → download panel flow in a one-player room.
// Run against `npx vite --port 4173 --strictPort --force`:  node tests/e2e/flow-offline.mjs
import { chromium } from 'playwright-core'
import { mkdirSync } from 'node:fs'
const BASE = process.env.BASE || 'http://localhost:4173'
mkdirSync('test-output', { recursive: true })
const browser = await chromium.launch({
  executablePath: process.env.CHROME || '/usr/bin/google-chrome',
  args: ['--no-sandbox', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'],
})
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, permissions: ['microphone'], acceptDownloads: true })
const page = await ctx.newPage()
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
const results = []
// poll an async in-page predicate (waitForFunction treats the returned Promise itself as truthy)
const waitFor = async (fn, timeout = 20000) => {
  const end = Date.now() + timeout
  while (Date.now() < end) {
    const v = await page.evaluate(fn).catch(() => null)
    if (v) return v
    await page.waitForTimeout(250)
  }
  return null
}
const check = (name, ok, info = '') => {
  results.push({ name, ok: !!ok })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  ${info}`)
}

await page.goto(BASE + '/#/library')
await page.waitForTimeout(1000)
const packId = await page.evaluate(async () => {
  const { buildPackZip } = await import('/src/lib/packFormat.ts')
  const { encodeWav } = await import('/src/lib/audio.ts')
  const { useStore } = await import('/src/store.ts')
  const sr = 44100
  const tone = (sec, f) => Float32Array.from({ length: Math.floor(sec * sr) }, (_, i) => 0.25 * Math.sin((2 * Math.PI * f * i) / sr) * Math.max(0, Math.sin((Math.PI * 3 * i) / sr)))
  const wav = async (x) => new Uint8Array(await encodeWav([x], sr).arrayBuffer())
  const backing = Float32Array.from({ length: 7 * sr }, (_, i) => 0.04 * Math.sin((2 * Math.PI * 98 * i) / sr))
  const zip = buildPackZip({
    title: 'Offline Synth ' + Date.now(),
    authors: ['tests'],
    backing: { name: '_backing_track.wav', data: await wav(backing) },
    lines: [
      { name: '01_alpha', caption: 'First line', start: 3.2, characters: ['Alpha'], audio: { ext: 'wav', data: await wav(tone(1.2, 220)) } },
      { name: '02_beta', caption: 'Second line', start: 4.8, characters: ['Beta'], audio: { ext: 'wav', data: await wav(tone(1.0, 330)) } },
    ],
  })
  // Chrome's fake mic is a periodic beep: auto-align would 'line it up' with the synthetic tone and move
  // the take. Alignment has its own tests (dub-quality, voice-priority); here we check raw placement.
  useStore.getState().setSettings({ autoAlign: false })
  const pack = await useStore.getState().importZip(new File([zip], 'synth.zip'))
  if (!pack) throw new Error(JSON.stringify(useStore.getState().imports.at(-1)))
  await useStore.getState().openPack(pack.id)
  return pack.id
})
check('import: synthetic pack opens in the Studio', !!packId, packId)
await page.waitForTimeout(800)

// record line 1 through the real button
await page.locator('button[title="Record (R)"]').click()
const took = await waitFor(async () => {
  const { useStore } = await import('/src/store.ts')
  const s = useStore.getState()
  return s.takes.length > 0 && s.project.lines[s.pack.lines[0].id]?.activeTakeId ? { n: s.takes.length, edit: s.project.lines[s.pack.lines[0].id] } : false
}, 25000)
check('record: take created from the Studio button', took && took.n === 1, took ? JSON.stringify({ offset: took.edit.offset, trimIn: took.edit.trimIn, trimOut: took.edit.trimOut }) : 'timeout')
check('record: take placed with its head handle', took && took.edit.offset < 0 && took.edit.trimIn >= 0, '')
await page.screenshot({ path: 'test-output/flow-studio.png' })

// timeline opens and renders
// the timeline lives behind the "Pro tools" switch (Simple mode is the default)
await page.keyboard.press('Escape')
await page.getByRole('button', { name: /Pro tools/ }).click()
await page.waitForTimeout(300)
await page.getByRole('button', { name: /^Timeline$/ }).click()
await page.waitForTimeout(600)
check('timeline: opens', await page.locator('text=Duck music under voices').isVisible())

// watch + export a WAV
await page.getByRole('button', { name: /Watch dub/ }).click()
await page.waitForTimeout(500)
const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 30000 }).catch(() => null), page.getByRole('button', { name: /Audio mix \(WAV\)/ }).first().click()])
check('export: WAV download from Watch dialog', dl && /\.wav$/.test(dl.suggestedFilename()), dl?.suggestedFilename())
await page.keyboard.press('Escape')
await page.waitForTimeout(300)

// party: one-player room, "I'm finished" starts the premiere by itself, then the download panel shows
const premiere = await page.evaluate(async () => {
  const P = await import('/src/lib/party.ts')
  const { useStore } = await import('/src/store.ts')
  const s = useStore.getState()
  P.useParty.setState({
    status: 'recording',
    isHost: true,
    meId: 'me',
    code: 'TEST42',
    pack: { packId: s.pack.id, title: s.pack.title, lineCount: s.pack.lines.length, characters: s.pack.characters, source: s.pack.source },
    players: [{ id: 'me', name: 'Tester', roles: ['Alpha'], done: 1, assigned: 1, host: true, ready: true }],
  })
  useStore.getState().go('party')
  await new Promise((r) => setTimeout(r, 300))
  return true
})
check('party: page shows recording session', premiere && (await page.locator('[data-testid=finish-btn]').isVisible()))
await page.locator('[data-testid=finish-btn]').click()
const started = await waitFor(async () => (await import('/src/lib/party.ts')).useParty.getState().status === 'premiere', 5000)
check('party: everyone finished → premiere starts automatically', started)
await page.waitForTimeout(3500)
await page.screenshot({ path: 'test-output/flow-premiere.png' })
const voting = await waitFor(async () => (await import('/src/lib/party.ts')).useParty.getState().status === 'voting', 30000)
check('party: premiere ends → voting', voting)
await page.waitForTimeout(500)
check('party: download panel after the premiere', await page.locator('[data-testid=export-panel]').isVisible())
await page.screenshot({ path: 'test-output/flow-after-premiere.png', fullPage: true })

check('no page errors', !errors.length, errors.join(' | '))
const fail = results.filter((r) => !r.ok).length
console.log(`\n${results.length - fail}/${results.length} passed`)
await browser.close()
process.exit(fail ? 1 : 0)

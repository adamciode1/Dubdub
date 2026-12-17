// Voice priority: are recorded lines clearly audible over the pack's music & effects, by default?
// Each line gets a deliberately bad take (original voice -18 dB + a 0 dBFS click like a plosive),
// then the final mix is measured: speech level vs the background under it, per line.
// Run against `npm run dev` (restart with --force first). PACKS=gbModId,...
import { chromium } from 'playwright-core'
const PROXY_ARGS = process.env.HTTPS_PROXY ? [`--proxy-server=${process.env.HTTPS_PROXY.replace(/\/\/[^@]*@/, '//')}`, '--proxy-bypass-list=localhost;127.0.0.1'] : []
const BASE = process.env.BASE || 'http://localhost:4173'
const PACKS = (process.env.PACKS || '706239,696743,702819,659152').split(',')
const b = await chromium.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', args: [...PROXY_ARGS, '--autoplay-policy=no-user-gesture-required', '--no-sandbox'] })
const p = await (await b.newContext()).newPage()
p.on('pageerror', (e) => console.log('[pageerror]', e.message))
await p.goto(BASE + '/#/library')
await p.waitForTimeout(1000)
let allOk = true
for (const mod of PACKS) {
  const r = await p.evaluate(async (mod) => {
    const { useStore } = await import('/src/store.ts')
    const { gamebanana } = await import('/src/lib/sources/gamebanana.ts')
    const A = await import('/src/lib/audio.ts')
    const M = await import('/src/lib/mixer.ts')
    const T = await import('/src/lib/takes.ts')
    const V = await import('/src/lib/voiceLevel.ts')
    const S = useStore.getState
    const d = await gamebanana.detail(mod)
    const pack = await S().importCatalog(d, d.files[0])
    if (!pack) return { error: 'import failed' }
    await S().openPack(pack.id, 0, false)
    if (!pack.backingKey) return { title: pack.title, skip: 'no backing track' }
    const sr = 48000
    const mono = async (key) => {
      const bb = await A.bufferFor(key)
      const off = new OfflineAudioContext(1, Math.ceil(bb.duration * sr), sr)
      const s = off.createBufferSource()
      s.buffer = bb
      s.connect(off.destination)
      s.start()
      return (await off.startRendering()).getChannelData(0)
    }
    // bad takes for every line
    for (const line of pack.lines) {
      if (!line.audioKey) continue
      const o = await mono(line.audioKey)
      const head = 0.5
      const s = new Float32Array(Math.round((head + 0.6) * sr) + o.length)
      for (let i = 0; i < o.length; i++) s[Math.round(head * sr) + i] = o[i] * 0.125 // -18 dB
      const click = Math.round((head + o.length / sr * 0.3) * sr)
      for (let i = 0; i < 96; i++) s[click + i] = (i % 2 ? -1 : 1) * 0.99 // plosive-like spike at full scale
      const { take, edit } = await T.makeTake(pack.id, line, { samples: s, sampleRate: sr, head }, { autoTrim: true, autoAlign: false, matchLevel: false, cleanUp: false })
      await S().addTake(take, false)
      S().updateLine(line.id, { ...edit, gainDb: 0 }, { history: false })
    }
    const P = () => S().project
    const toBuf = (x) => {
      const bb = new AudioBuffer({ length: x.getChannelData(0).length, sampleRate: sr, numberOfChannels: 1 })
      const m = new Float32Array(x.length)
      for (let c = 0; c < x.numberOfChannels; c++) {
        const ch = x.getChannelData(c)
        for (let i = 0; i < m.length; i++) m[i] += ch[i] / x.numberOfChannels
      }
      bb.copyToChannel(m, 0)
      return bb
    }
    const measure = async (label, mode, offsetDb = 0) => {
      S().updateProject({ voiceLevel: mode }, { history: false })
      // old behaviour for comparison: fixed level-match gain at record time (peak-capped)
      for (const line of pack.lines) {
        const e = M.editFor(P(), line.id)
        const tk = S().takes.find((t) => t.id === e.activeTakeId)
        if (!tk) continue
        let g = offsetDb
        if (mode === 'off') {
          const ob = await A.bufferFor(line.audioKey)
          const tb = await A.bufferFor(tk.blobKey)
          g += T.levelMatchDb(ob, A.sliceBuffer(tb, e.trimIn, tb.duration - e.trimOut))
        }
        S().updateLine(line.id, { gainDb: g }, { history: false })
      }
      const full = toBuf(await M.renderMix(pack, P(), S().takes))
      for (const line of pack.lines) {
        const e = M.editFor(P(), line.id)
        if (e.activeTakeId) S().updateLine(line.id, { gainDb: e.gainDb - 200 }, { history: false })
      }
      const bg = toBuf(await M.renderMix(pack, P(), S().takes))
      for (const line of pack.lines) {
        const e = M.editFor(P(), line.id)
        if (e.activeTakeId) S().updateLine(line.id, { gainDb: e.gainDb + 200 }, { history: false })
      }
      const voice = new AudioBuffer({ length: full.length, sampleRate: sr, numberOfChannels: 1 })
      const fv = full.getChannelData(0), bv = bg.getChannelData(0), vv = new Float32Array(full.length)
      for (let i = 0; i < vv.length; i++) vv[i] = fv[i] - bv[i]
      voice.copyToChannel(vv, 0)
      let peak = 0
      for (const v of fv) peak = Math.max(peak, Math.abs(v))
      const rows = []
      for (const line of pack.lines) {
        const e = M.editFor(P(), line.id)
        const tk = S().takes.find((t) => t.id === e.activeTakeId)
        if (!tk) continue
        const a = line.start + e.offset + e.trimIn
        const z = a + (tk.duration - e.trimIn - e.trimOut)
        const vl = V.speechLoudness(voice, a, z)
        const bl = V.backgroundLoudness(bg, a, z)
        const ob = await A.bufferFor(line.audioKey)
        const orig = V.speechLoudness(ob) - V.backgroundLoudness(await A.bufferFor(pack.backingKey), line.start, line.start + line.duration)
        rows.push({ snr: vl - bl, orig, voice: vl, bgQuiet: bl < -60 })
      }
      return { label, rows, peak }
    }
    // timing: auto mode must not move takes (all-pass voice chain, no lookahead)
    S().updateProject({ voiceLevel: 'off' }, { history: false })
    const offMix = toBuf(await M.renderMix(pack, P(), S().takes))
    S().updateProject({ voiceLevel: 'auto' }, { history: false })
    const autoMix = toBuf(await M.renderMix(pack, P(), S().takes))
    const syncLagMs = Math.round(A.bestLag(offMix, autoMix, 0.2, 0.001).lag * 1000)
    const before = await measure('before', 'off')
    const after = await measure('after', 'auto')
    const offset = await measure('after -6 dB offset', 'auto', -6)
    S().updateProject({ voiceLevel: 'auto' }, { history: false })
    return { title: pack.title, before, after, offset, syncLagMs }
  }, mod)
  if (r.error || r.skip) {
    console.log(`\n### ${mod}: ${r.error || r.title + ' — ' + r.skip}`)
    continue
  }
  const stat = (m) => {
    const rows = m.rows.filter((x) => !x.bgQuiet)
    const snr = rows.map((x) => x.snr).sort((a, b) => a - b)
    const pct = (q) => snr[Math.min(snr.length - 1, Math.floor(q * snr.length))]
    const below = rows.filter((x) => x.snr < 10).length
    return { n: rows.length, min: snr[0], p10: pct(0.1), med: pct(0.5), below, worseThanOrig: rows.filter((x) => x.snr < Math.min(x.orig, 14) - 2).length, peak: m.peak, voice: m.rows.reduce((a, x) => a + x.voice, 0) / m.rows.length }
  }
  const sb = stat(r.before), sa = stat(r.after), so = stat(r.offset)
  if (!sa.n) {
    console.log(`\n### ${r.title}: no music under any line (pack has a silent backing track), nothing to measure`)
    continue
  }
  const origMed = r.after.rows.map((x) => x.orig).sort((a, b) => a - b)[Math.floor(r.after.rows.length / 2)]
  console.log(`\n### ${r.title} (${sa.n} lines over music)  original actor sits ${origMed.toFixed(1)} dB above the music (median)`)
  console.log(`  before: voice over music  min ${sb.min.toFixed(1)}  p10 ${sb.p10.toFixed(1)}  median ${sb.med.toFixed(1)} dB   lines under +10 dB: ${sb.below}/${sb.n}`)
  console.log(`  after:  voice over music  min ${sa.min.toFixed(1)}  p10 ${sa.p10.toFixed(1)}  median ${sa.med.toFixed(1)} dB   lines under +10 dB: ${sa.below}/${sa.n}   peak ${sa.peak.toFixed(3)}`)
  const offOk = Math.abs(sa.voice - so.voice - 6) < 1.5
  console.log(`  user -6 dB offset respected: ${(sa.voice - so.voice).toFixed(1)} dB quieter`)
  console.log(`  voice priority adds no delay: ${r.syncLagMs} ms`)
  const ok = sa.below === 0 && sa.peak <= 1.0001 && offOk && sa.worseThanOrig === 0 && Math.abs(r.syncLagMs) <= 1
  allOk &&= ok
  console.log(`  ${ok ? 'PASS' : 'FAIL'}`)
}
console.log(allOk ? '\nALL PASS' : '\nSOME FAILED')
await b.close()

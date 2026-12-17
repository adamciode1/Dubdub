// Does the Studio's machinery improve a casual dub? Simulated casual takes (different voice, late start
// 150–400 ms like a human reacting to the picture, level -15…+6 dB, a plosive) are run through
//   A) reference-style: raw recording placed where the line starts, no processing
//   B) DubDub defaults: handles + auto-trim + auto-align + voice priority
// and scored for sync error vs the original line and voice-over-music level in the final mix.
// Run against `npm run dev` (restart with --force first). PACKS=gbModId,...
import { chromium } from 'playwright-core'
const PROXY_ARGS = process.env.HTTPS_PROXY ? [`--proxy-server=${process.env.HTTPS_PROXY.replace(/\/\/[^@]*@/, '//')}`, '--proxy-bypass-list=localhost;127.0.0.1'] : []
const BASE = process.env.BASE || 'http://localhost:4173'
const PACKS = (process.env.PACKS || '706239,696743,702819,698134').split(',')
const b = await chromium.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', args: [...PROXY_ARGS, '--autoplay-policy=no-user-gesture-required', '--no-sandbox'] })
const p = await (await b.newContext()).newPage()
p.on('pageerror', (e) => console.log('[pageerror]', e.message))
await p.goto(BASE + '/#/library')
await p.waitForTimeout(1000)
const agg = { A: { sync: [], snr: [] }, B: { sync: [], snr: [] } }
for (const mod of PACKS) {
  const r = await p.evaluate(async (mod) => {
    const { useStore } = await import('/src/store.ts')
    const { gamebanana } = await import('/src/lib/sources/gamebanana.ts')
    const A = await import('/src/lib/audio.ts')
    const M = await import('/src/lib/mixer.ts')
    const T = await import('/src/lib/takes.ts')
    const V = await import('/src/lib/voiceLevel.ts')
    const VC = await import('/src/lib/voiceChanger.ts')
    const S = useStore.getState
    const d = await gamebanana.detail(mod)
    const pack = await S().importCatalog(d, d.files[0])
    if (!pack) return { error: 'import failed' }
    await S().openPack(pack.id, 0, false)
    const sr = 48000
    let seed = 42
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647)
    const mono = async (key) => {
      const bb = await A.bufferFor(key)
      const off = new OfflineAudioContext(1, Math.ceil(bb.duration * sr), sr)
      const s = off.createBufferSource()
      s.buffer = bb
      s.connect(off.destination)
      s.start()
      return (await off.startRendering()).getChannelData(0)
    }
    const sims = []
    for (const line of pack.lines) {
      if (!line.audioKey) continue
      // a "different actor": pitch/formant shifted original, so alignment can't cheat on identical audio
      const o = VC.changeVoice(await mono(line.audioKey), sr, { pitch: 2.5, formant: 1, rough: 0, tremble: 0, breath: 0.05 })
      sims.push({ line, o, delay: 0.15 + rnd() * 0.25, gain: Math.pow(10, (-15 + rnd() * 21) / 20) })
    }
    const P = () => S().project
    const build = async (mode) => {
      // fresh takes per mode
      for (const t of [...S().takes]) await S().deleteTake(t)
      for (const s of sims) {
        const head = mode === 'A' ? 0 : 0.5 // references start recording at the line; we pre-roll
        const x = new Float32Array(Math.round((head + s.delay + 0.6) * sr) + s.o.length)
        const at = Math.round((head + s.delay) * sr)
        for (let i = 0; i < s.o.length; i++) x[at + i] = s.o[i] * s.gain
        const click = at + Math.round(s.o.length * 0.2)
        for (let i = 0; i < 96; i++) x[click + i] = Math.max(-1, Math.min(1, x[click + i] + (i % 2 ? -0.9 : 0.9)))
        if (mode === 'A') {
          const { take } = await T.makeTake(pack.id, s.line, { samples: x, sampleRate: sr, head: 0 }, { autoTrim: false, autoAlign: false, matchLevel: false, cleanUp: false })
          await S().addTake(take, false)
          S().updateLine(s.line.id, { activeTakeId: take.id, offset: 0, trimIn: 0, trimOut: 0, gainDb: 0 }, { history: false })
        } else {
          const st = S().settings
          const { take, edit } = await T.makeTake(pack.id, s.line, { samples: x, sampleRate: sr, head }, { autoTrim: st.autoTrim, autoAlign: st.autoAlign, matchLevel: false, cleanUp: st.cleanTakes })
          await S().addTake(take, false)
          S().updateLine(s.line.id, { ...edit, gainDb: 0 }, { history: false })
        }
      }
      S().updateProject({ voiceLevel: mode === 'A' ? 'off' : 'auto', backing: { ...P().backing, duckDb: mode === 'A' ? 0 : 6 } }, { history: false })
      // sync: residual offset vs the original line
      const sync = []
      for (const s of sims) {
        const e = M.editFor(P(), s.line.id)
        const tk = S().takes.find((t) => t.id === e.activeTakeId)
        const sc = await T.scoreTake(s.line, tk, e)
        sync.push(Math.abs(sc.lagMs))
      }
      // audibility: voice over the background under it, in the final mix
      let snr = []
      if (pack.backingKey) {
        const toMono = (x) => {
          const bb = new AudioBuffer({ length: x.length, sampleRate: sr, numberOfChannels: 1 })
          const m = new Float32Array(x.length)
          for (let c = 0; c < x.numberOfChannels; c++) {
            const ch = x.getChannelData(c)
            for (let i = 0; i < m.length; i++) m[i] += ch[i] / x.numberOfChannels
          }
          bb.copyToChannel(m, 0)
          return bb
        }
        const full = toMono(await M.renderMix(pack, P(), S().takes))
        for (const s of sims) S().updateLine(s.line.id, { gainDb: -200 }, { history: false })
        const bg = toMono(await M.renderMix(pack, P(), S().takes))
        for (const s of sims) S().updateLine(s.line.id, { gainDb: 0 }, { history: false })
        const v = new AudioBuffer({ length: full.length, sampleRate: sr, numberOfChannels: 1 })
        const fv = full.getChannelData(0), bv = bg.getChannelData(0), vv = new Float32Array(full.length)
        for (let i = 0; i < vv.length; i++) vv[i] = fv[i] - bv[i]
        v.copyToChannel(vv, 0)
        for (const s of sims) {
          const e = M.editFor(P(), s.line.id)
          const tk = S().takes.find((t) => t.id === e.activeTakeId)
          const a = s.line.start + e.offset + e.trimIn, z = a + tk.duration - e.trimIn - e.trimOut
          const bl = V.backgroundLoudness(bg, a, z)
          if (bl > -60) snr.push(V.speechLoudness(v, a, z) - bl)
        }
      }
      return { sync, snr }
    }
    const resA = await build('A')
    const resB = await build('B')
    return { title: pack.title, n: sims.length, A: resA, B: resB }
  }, mod)
  if (r.error) {
    console.log(`### ${mod}: ${r.error}`)
    continue
  }
  const q = (xs, f) => {
    const s = [...xs].sort((a, b) => a - b)
    return s.length ? s[Math.min(s.length - 1, Math.floor(f * s.length))] : NaN
  }
  console.log(`\n### ${r.title} (${r.n} lines)`)
  for (const k of ['A', 'B']) {
    const m = r[k]
    agg[k].sync.push(...m.sync)
    agg[k].snr.push(...m.snr)
    console.log(`  ${k === 'A' ? 'reference-style' : 'DubDub defaults'}: sync error median ${q(m.sync, 0.5)} ms, p90 ${q(m.sync, 0.9)} ms, lines >100 ms off ${m.sync.filter((x) => x > 100).length}/${m.sync.length} | voice over music median ${q(m.snr, 0.5)?.toFixed(1)} dB, lines < +10 dB ${m.snr.filter((x) => x < 10).length}/${m.snr.length}`)
  }
}
const q = (xs, f) => [...xs].sort((a, b) => a - b)[Math.floor(f * xs.length)]
console.log('\n=== all packs ===')
for (const k of ['A', 'B'])
  console.log(`${k === 'A' ? 'reference-style' : 'DubDub defaults'}: sync median ${q(agg[k].sync, 0.5)} ms, p90 ${q(agg[k].sync, 0.9)} ms, >100 ms off ${(100 * agg[k].sync.filter((x) => x > 100).length / agg[k].sync.length).toFixed(0)}% | voice < +10 dB over music: ${(100 * agg[k].snr.filter((x) => x < 10).length / Math.max(1, agg[k].snr.length)).toFixed(0)}%`)
await b.close()

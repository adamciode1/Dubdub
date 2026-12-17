// Character voices: every preset keeps timing, moves pitch by the intended amount, moves formants the
// right way, stays clean, and is fast. Also checks the voice is applied in the real mix (export path).
// Run against `npm run dev`. PACK=gbModId
import { chromium } from 'playwright-core'
const PROXY_ARGS = process.env.HTTPS_PROXY ? [`--proxy-server=${process.env.HTTPS_PROXY.replace(/\/\/[^@]*@/, '//')}`, '--proxy-bypass-list=localhost;127.0.0.1'] : []
const BASE = process.env.BASE || 'http://localhost:4173'
const PACK = process.env.PACK || '696743'
const b = await chromium.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', args: [...PROXY_ARGS, '--no-sandbox'] })
const p = await (await b.newContext()).newPage()
p.on('pageerror', (e) => console.log('[pageerror]', e.message))
await p.goto(BASE + '/#/library')
await p.waitForTimeout(800)
const res = await p.evaluate(async (mod) => {
  const { useStore } = await import('/src/store.ts')
  const { gamebanana } = await import('/src/lib/sources/gamebanana.ts')
  const A = await import('/src/lib/audio.ts')
  const D = await import('/src/lib/dsp.ts')
  const M = await import('/src/lib/mixer.ts')
  const T = await import('/src/lib/takes.ts')
  const VC = await import('/src/lib/voiceChanger.ts')
  const S = useStore.getState
  const d = await gamebanana.detail(mod)
  const pack = await S().importCatalog(d, d.files[0])
  await S().openPack(pack.id, 0, false)
  const sr = 48000
  const to48 = async (key) => {
    const bb = await A.bufferFor(key)
    const off = new OfflineAudioContext(1, Math.ceil(bb.duration * sr), sr)
    const s = off.createBufferSource()
    s.buffer = bb
    s.connect(off.destination)
    s.start()
    return (await off.startRendering()).getChannelData(0).slice()
  }
  // three longer lines from different characters
  const lines = [...pack.lines].sort((a, b) => b.duration - a.duration).slice(0, 3)
  const centroid = (x) => {
    // average spectral centroid of voiced frames
    const N = 2048
    let num = 0, den = 0
    for (let pos = 0; pos + N <= x.length; pos += N) {
      const re = new Float64Array(N), im = new Float64Array(N)
      let e = 0
      for (let i = 0; i < N; i++) {
        re[i] = x[pos + i] * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N))
        e += x[pos + i] ** 2
      }
      if (e / N < 1e-6) continue
      D.fft(re, im)
      for (let k = 1; k < N / 2; k++) {
        const m = Math.hypot(re[k], im[k])
        num += m * (k * sr) / N
        den += m
      }
    }
    return num / Math.max(1e-9, den)
  }
  const rms = (x) => Math.sqrt(x.reduce((a, v) => a + v * v, 0) / x.length)
  // Pitch accuracy is measured on a synthetic vowel (140 Hz, two formants): real speech makes any
  // pitch tracker octave-jump, especially on deep presets below its range.
  const vowel = new Float32Array(sr * 2)
  for (let h = 1; h * 140 < 8000; h++) {
    const f = h * 140
    const amp = Math.exp(-((f - 700) ** 2) / (2 * 300 ** 2)) + 0.6 * Math.exp(-((f - 1200) ** 2) / (2 * 300 ** 2)) + 0.05
    for (let i = 0; i < vowel.length; i++) vowel[i] += (amp * Math.sin((2 * Math.PI * f * i) / sr)) / 10
  }
  const f0v = D.medianPitch(vowel, sr, 0.2, 1.8)
  const rows = []
  for (const preset of VC.VOICE_PRESETS.slice(1)) {
    let worstLag = 0, worstPitchErr = 0, formantOk = true, bad = 0, lvl = 0, ms = 0, secs = 0
    for (const line of lines) {
      const x = await to48(line.audioKey)
      const t0 = performance.now()
      const y = VC.changeVoice(x, sr, preset.v)
      ms += performance.now() - t0
      secs += x.length / sr
      for (const v of y) if (!Number.isFinite(v)) bad++
      if (y.length !== x.length) bad++
      const bx = A.bufferFromSamples(x, sr), by = A.bufferFromSamples(y, sr)
      const lag = Math.round(A.bestLag(bx, by, 0.5).lag * 1000)
      worstLag = Math.max(worstLag, Math.abs(lag))
      if (line === lines[0]) {
        const vy = VC.changeVoice(vowel, sr, { ...preset.v, rough: 0, breath: 0, tremble: 0 })
        const got = 12 * Math.log2(D.medianPitch(vy, sr, 0.2, 1.8) / f0v)
        worstPitchErr = Math.abs(got - preset.v.pitch)
      }
      const cx = centroid(x), cy = centroid(y)
      const dir = preset.v.formant + preset.v.pitch * 0.25
      if (Math.abs(preset.v.formant) >= 1 && preset.v.breath < 0.5 && Math.sign(cy - cx) !== Math.sign(dir)) formantOk = false
      lvl = Math.max(lvl, Math.abs(20 * Math.log10(rms(y) / rms(x))))
    }
    rows.push({ preset: preset.label, worstLag, worstPitchErr: +worstPitchErr.toFixed(2), formantOk, bad, lvl: +lvl.toFixed(2), speed: +(secs / (ms / 1000)).toFixed(1) })
  }
  // through the mixer: record-like take of line 1, voice set for its character, export render differs + stays in sync
  const L = lines[0]
  const x = await to48(L.audioKey)
  const s = new Float32Array(Math.round(0.5 * sr) + x.length + sr)
  s.set(x, Math.round(0.5 * sr))
  const { take, edit } = await T.makeTake(pack.id, L, { samples: s, sampleRate: sr, head: 0.5 }, { autoTrim: true, autoAlign: false, cleanUp: false })
  await S().addTake(take, false)
  S().updateLine(L.id, edit, { history: false })
  const ref = (await M.renderMix(pack, S().project, S().takes, { solo: L.id })).getChannelData(0).slice()
  S().setCharacterVoice(L.characters[0] ?? 'Other', VC.VOICE_PRESETS.find((q) => q.id === 'woman').v)
  const applied = M.editFor(S().project, L.id).voice?.pitch === 5
  const out = (await M.renderMix(pack, S().project, S().takes, { solo: L.id })).getChannelData(0).slice()
  let diff = 0
  for (let i = 0; i < ref.length; i++) diff += (out[i] - ref[i]) ** 2
  const changed = diff / ref.length > 1e-7
  const mixLag = Math.round(A.bestLag(A.bufferFromSamples(ref, sr), A.bufferFromSamples(out, sr), 0.5).lag * 1000)
  const a = Math.round(L.start * sr), z = Math.round((L.start + L.duration) * sr)
  const fr = D.medianPitch(ref, sr, L.start, L.start + L.duration), fo = D.medianPitch(out, sr, L.start, L.start + L.duration)
  void a, z
  return { rows, mix: { applied, changed, mixLag, pitch: fr && fo ? +(12 * Math.log2(fo / fr)).toFixed(2) : null } }
}, PACK)
let ok = true
for (const r of res.rows) {
  const pass = r.worstLag <= 10 && r.worstPitchErr <= 0.3 && r.formantOk && r.bad === 0 && r.lvl <= 1 && r.speed >= 3
  ok &&= pass
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${r.preset.padEnd(15)} timing ±${r.worstLag} ms  pitch err ${r.worstPitchErr} st  formant dir ${r.formantOk ? 'ok' : 'WRONG'}  invalid ${r.bad}  level Δ${r.lvl} dB  ${r.speed}× real time`)
}
const m = res.mix
const mixOk = m.applied && m.changed && Math.abs(m.mixLag) <= 10 && m.pitch !== null && Math.abs(m.pitch - 5) <= 1 // real speech: tracker noise
ok &&= mixOk
console.log(`${mixOk ? 'PASS' : 'FAIL'}  in the mix: voice stored on line ${m.applied}, render changed ${m.changed}, timing ${m.mixLag} ms, pitch moved ${m.pitch} st (want +5)`)
console.log(ok ? '\nALL PASS' : '\nSOME FAILED')
await b.close()

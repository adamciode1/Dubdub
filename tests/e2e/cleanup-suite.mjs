// Offline checks for the take clean-up chain (no network, no packs needed):
//   - scene-bleed removal (src/lib/bleed.ts) on a simulated speaker → room → mic path
//   - speech detection / trimming (src/lib/dsp.ts)
//   - the soft gate
// Run against `npx vite --port 4173 --strictPort --force`:  node tests/e2e/bleed-suite.mjs
import { chromium } from 'playwright-core'
const BASE = process.env.BASE || 'http://localhost:4173'
const browser = await chromium.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required'] })
const page = await browser.newPage()
page.on('pageerror', (e) => console.log('[pageerror]', e.message))
await page.goto(BASE + '/#/help')
await page.waitForTimeout(800)

const res = await page.evaluate(async () => {
  const D = await import('/src/lib/dsp.ts')
  const B = await import('/src/lib/bleed.ts')
  const out = []
  const check = (name, ok, info) => out.push({ name, ok: !!ok, info })
  const sr = 48000
  let seed = 7
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1

  // speech-like: glottal pulses (wandering f0) → two formant resonators, syllable envelope with pauses
  const voice = (sec, f0 = 140, syl = 4.2) => {
    const n = Math.floor(sec * sr)
    const x = new Float32Array(n)
    let ph = 0
    const res = (f, bw) => {
      const r = Math.exp((-Math.PI * bw) / sr)
      return { a1: 2 * r * Math.cos((2 * Math.PI * f) / sr), a2: -r * r, y1: 0, y2: 0 }
    }
    const fm = [res(700, 90), res(1200, 120), res(2600, 200)]
    for (let i = 0; i < n; i++) {
      const t = i / sr
      const f = f0 * (1 + 0.12 * Math.sin(2 * Math.PI * 0.7 * t))
      ph += f / sr
      let s = ph >= 1 ? ((ph -= 1), 1) : 0
      s += 0.02 * rnd()
      let acc = 0
      for (const r of fm) {
        const y = s + r.a1 * r.y1 + r.a2 * r.y2
        r.y2 = r.y1
        r.y1 = y
        acc += y
      }
      const env = Math.max(0, Math.sin(Math.PI * syl * t)) ** 0.6 * (Math.sin(2 * Math.PI * 0.35 * t) > -0.6 ? 1 : 0)
      x[i] = acc * env
    }
    const pk = x.reduce((m, v) => Math.max(m, Math.abs(v)), 0)
    for (let i = 0; i < n; i++) x[i] *= 0.3 / pk
    return x
  }
  // scene: chords + sfx bursts + another character's voice
  const scene = (sec) => {
    const n = Math.floor(sec * sr)
    const x = new Float32Array(n)
    const other = voice(sec, 210, 3.3)
    for (let i = 0; i < n; i++) {
      const t = i / sr
      let m = 0
      for (const f of [220, 277, 330, 440]) m += Math.sin(2 * Math.PI * f * t) * 0.04
      const burst = Math.sin(2 * Math.PI * 0.9 * t) > 0.85 ? rnd() * 0.15 : 0
      x[i] = m + burst + other[i] * 0.8
    }
    return x
  }
  const conv = (x, h) => {
    const y = new Float32Array(x.length)
    for (let k = 0; k < h.length; k++) {
      const hk = h[k]
      if (!hk) continue
      for (let i = k; i < x.length; i++) y[i] += hk * x[i - k]
    }
    return y
  }
  const room = (delayMs, gain) => {
    const d = Math.round((delayMs / 1000) * sr)
    const h = new Float32Array(d + Math.round(0.05 * sr))
    h[d] = gain
    h[d + 90] = -gain * 0.35
    h[d + 400] = gain * 0.2
    for (let i = d + 200; i < h.length; i++) h[i] += rnd() * gain * 0.06 * Math.exp(-(i - d) / (0.012 * sr))
    return h
  }
  const sdr = (ref, est, a, z) => {
    let s = 0, e = 0
    for (let i = a; i < z; i++) {
      s += ref[i] ** 2
      e += (est[i] - ref[i]) ** 2
    }
    return 10 * Math.log10(s / Math.max(1e-12, e))
  }
  const pow = (x, a, z) => {
    let s = 0
    for (let i = a; i < z; i++) s += x[i] ** 2
    return s / (z - a)
  }

  // ---- case A: speakers, strong bleed (laptop), nonlinearity, noise
  for (const [label, delayMs, g, nl] of [
    ['laptop', 140, 0.5, 1.6],
    ['bt-speaker', 310, 0.35, 1.2],
    ['quiet-bleed', 90, 0.08, 1],
  ]) {
    const pre = 3, lineS = 3.5, post = 1
    const total = pre + lineS + post
    const ref = scene(total)
    const v = new Float32Array(Math.floor(total * sr))
    v.set(voice(lineS), Math.floor(pre * sr))
    let echo = conv(ref, room(delayMs, g))
    echo = echo.map((s) => Math.tanh(nl * s) / nl)
    const mic = new Float32Array(v.length)
    for (let i = 0; i < mic.length; i++) mic[i] = v[i] + echo[i] + rnd() * 0.0007
    const t0 = performance.now()
    const r = B.cancelBleed(mic, ref, sr, Math.floor((pre - 0.35) * sr))
    const ms = performance.now() - t0
    const a = Math.floor(pre * sr), z = Math.floor((pre + lineS) * sr)
    const before = sdr(v, mic, a, z)
    const after = sdr(v, r.samples, a, z)
    // bleed left where the actor is silent (post-roll)
    const pa = z + Math.floor(0.2 * sr), pz = v.length - 2048
    const leftDb = 10 * Math.log10(pow(r.samples, pa, pz) / pow(echo, pa, pz))
    check(`bleed[${label}]: applied`, r.report.applied, JSON.stringify(r.report))
    check(`bleed[${label}]: voice/bleed ratio in line improves ≥ 12 dB`, after - before >= 12, `SDR ${before.toFixed(1)} → ${after.toFixed(1)} dB (${ms.toFixed(0)} ms for ${total}s)`)
    check(`bleed[${label}]: bleed after the line down ≥ 20 dB`, leftDb <= -20, `${leftDb.toFixed(1)} dB`)
    check(`bleed[${label}]: delay found`, Math.abs(r.report.delayMs - delayMs) <= 3, `${r.report.delayMs} ms vs ${delayMs}`)
  }

  // ---- case B: headphones (no coupling) → untouched
  {
    const total = 6
    const ref = scene(total)
    const v = new Float32Array(total * sr)
    v.set(voice(2.5), 3 * sr)
    const mic = v.map((s) => s + rnd() * 0.001)
    const r = B.cancelBleed(mic, ref, sr, Math.floor(2.65 * sr))
    check('headphones: take left untouched', !r.report.applied && r.samples === mic, JSON.stringify(r.report))
  }

  // ---- case C: speech detection / trimming
  {
    const v = voice(2.0)
    const x = new Float32Array(Math.floor(4 * sr))
    x.set(v, Math.floor(1.2 * sr))
    for (let i = 0; i < x.length; i++) x[i] += rnd() * 0.003
    const span = D.voiceSpan(x, sr)
    // true voiced span of v
    const tv = D.voiceSpan(v, sr)
    check('vad: finds the voice in noise', span && Math.abs(span[0] - (1.2 + tv[0])) < 0.06 && Math.abs(span[1] - (1.2 + tv[1])) < 0.12, JSON.stringify(span) + ' vs ' + JSON.stringify([1.2 + tv[0], 1.2 + tv[1]]))
    const silent = new Float32Array(3 * sr).map(() => rnd() * 0.003)
    check('vad: nothing in pure noise', !D.voiceSpan(silent, sr), JSON.stringify(D.voiceSegments(silent, sr)))
    // gate keeps speech level, lowers gaps
    const segs = D.voiceSegments(x, sr)
    const g = D.gate(x, sr, segs, 20)
    const inA = Math.floor((1.2 + tv[0] + 0.2) * sr), inZ = Math.floor((1.2 + tv[0] + 0.6) * sr)
    const keep = 10 * Math.log10(pow(g, inA, inZ) / pow(x, inA, inZ))
    const gapA = Math.floor(0.1 * sr), gapZ = Math.floor(0.9 * sr)
    const cut = 10 * Math.log10(pow(g, gapA, gapZ) / pow(x, gapA, gapZ))
    check('gate: speech level unchanged (±0.5 dB)', Math.abs(keep) < 0.5, keep.toFixed(2) + ' dB')
    check('gate: silence between phrases lowered ≥ 15 dB', cut < -15, cut.toFixed(1) + ' dB')
  }
  // ---- case D: Pack Maker dialogue detection on a full mix (music bed + two alternating voices)
  {
    const total = 16
    const x = new Float32Array(total * sr)
    for (let i = 0; i < x.length; i++) {
      const t = i / sr
      let m = 0
      for (const f of [110, 165, 220, 330]) m += Math.sin(2 * Math.PI * f * t) * 0.012
      x[i] = m + rnd() * 0.002
    }
    const truth = [
      [0.8, 2.6, 0],
      [3.3, 5.1, 1],
      [5.25, 7.0, 0], // only 150 ms after the previous line: must stay separate (different voice)
      [8.2, 10.4, 1],
      [11.3, 13.0, 0],
      [13.8, 15.2, 1],
    ]
    for (const t of truth) {
      const [a, z, who] = t
      const v = voice(z - a, who ? 230 : 115, 4.6)
      x.set(v.map((s, i) => s + x[Math.floor(a * sr) + i]), Math.floor(a * sr))
      // where the synthetic voice is actually audible
      const sp = D.voiceSpan(v, sr)
      t[0] = a + sp[0]
      t[1] = a + sp[1]
    }
    const det = D.detectLines(x, sr)
    const okCount = det.length === truth.length
    const overl = det.some((l, i) => i && l.start < det[i - 1].end)
    check('maker: finds every line in the mix', okCount, `${det.length} found: ` + det.map((l) => `${l.start.toFixed(2)}-${l.end.toFixed(2)}@${Math.round(l.f0)}`).join(' '))
    check('maker: detected lines never overlap', !overl, '')
    if (okCount) {
      const edgeErr = Math.max(...det.map((l, i) => Math.max(Math.abs(l.start - truth[i][0]), Math.abs(l.end - truth[i][1]))))
      check('maker: line edges within 150 ms', edgeErr < 0.15, `max error ${(edgeErr * 1000).toFixed(0)} ms; truth ` + truth.map((t) => `${t[0].toFixed(2)}-${t[1].toFixed(2)}`).join(' '))
      const same = det.every((l, i) => l.voice === det[0].voice ^ (truth[i][2] !== truth[0][2]))
      check('maker: two voices told apart by pitch', same, det.map((l) => l.voice).join(''))
    }
  }
  return out
})

// ---- mixer: synthetic pack in IndexedDB (no network)
const res2 = await page.evaluate(async () => {
  const A = await import('/src/lib/audio.ts')
  const M = await import('/src/lib/mixer.ts')
  const db = await import('/src/lib/db.ts')
  const BV = await import('/src/lib/backingVoice.ts')
  const P = await import('/src/lib/party.ts')
  const { defaultProject, defaultLineEdit } = await import('/src/lib/types.ts')
  const out = []
  const check = (name, ok, info) => out.push({ name, ok: !!ok, info })
  const sr = A.getCtx().sampleRate
  let seed = 3
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1
  const tone = (sec, f, amp = 0.2) => Float32Array.from({ length: Math.floor(sec * sr) }, (_, i) => amp * Math.sin((2 * Math.PI * f * i) / sr) * (0.6 + 0.4 * Math.sin((2 * Math.PI * 3.1 * i) / sr)) + rnd() * 0.01)
  const put = async (key, x) => db.putFile(key, A.encodeWav([x], sr))
  const id = 'test-synth-' + Date.now()
  // line 1 (A) at 1.0 s, 1.5 s long; line 2 (A) at 2.8 s; line 3 (B) at 2.0 s
  const l1 = tone(1.5, 300), l2 = tone(1.2, 360), l3 = tone(1.4, 520)
  await put(`${id}/l1`, l1); await put(`${id}/l2`, l2); await put(`${id}/l3`, l3)
  // backing = music + line 1's original voice baked in (the defect we cancel), 137 ms late, at 0.8x
  const dur = 6
  const back = Float32Array.from({ length: dur * sr }, (_, i) => 0.05 * Math.sin((2 * Math.PI * 82 * i) / sr))
  const music = back.slice()
  const at = Math.round((1.0 + 0.137) * sr)
  for (let i = 0; i < l1.length; i++) back[at + i] += 0.8 * l1[i]
  await put(`${id}/back`, back)
  const mk = (n, i, start, dur, ch) => ({ id: `${id}:${i}`, index: i, name: n, caption: n, start, timestamps: [start], characters: [ch], audioKey: `${id}/${n}`, imageKey: null, duration: dur })
  const pack = {
    id, title: 'synth', authors: [], iconKey: null, videoKey: null, videoMime: null, backingKey: `${id}/back`,
    lines: [mk('l1', 0, 1.0, 1.5, 'A'), mk('l3', 1, 2.0, 1.4, 'B'), mk('l2', 2, 2.8, 1.2, 'A')],
    characters: ['A', 'B'], duration: dur, source: { type: 'maker' }, importedAt: Date.now(), sizeBytes: 0,
  }
  // backing-voice detection
  const map = await BV.backingVoices(pack)
  const f = map[pack.lines[0].id]
  check('backing voice: baked-in line found', f && Math.abs(f.lag - 0.137) < 1.5 / sr && Math.abs(f.gain - 0.8) < 0.02, JSON.stringify(map))
  check('backing voice: clean lines not flagged', Object.keys(map).length === 1, Object.keys(map).join(','))
  // render: all lines muted, so the mix should be the music alone if the baked voice is cancelled
  const project = defaultProject(id)
  project.backing.duckDb = 0
  for (const l of pack.lines) project.lines[l.id] = { ...defaultLineEdit(), muted: true }
  const offA = new OfflineAudioContext(1, dur * sr, sr)
  await M.scheduleMix(offA, offA.destination, pack, project, [], { from: 0, useTakes: true }, 0)
  const m0 = (await offA.startRendering()).getChannelData(0)
  let err = 0, sig = 0
  for (let i = Math.round(1.1 * sr); i < Math.round(2.7 * sr); i++) {
    sig += (0.8 * l1[i - at] || 0) ** 2
    err += (m0[i] - music[i]) ** 2
  }
  const cancelDb = 10 * Math.log10(err / sig)
  check('backing voice: original actor removed from the backing (≥ 30 dB)', cancelDb < -30, `${cancelDb.toFixed(1)} dB left`)
  // same through the 48 kHz export path (resampled), against a render of the music-only backing
  await put(`${id}/music`, music)
  const exp = (await M.renderMix(pack, project, [])).getChannelData(0)
  const ref = (await M.renderMix({ ...pack, backingKey: `${id}/music`, id: id + '-m' }, project, [])).getChannelData(0)
  let e2 = 0, s2 = 0
  for (let i = Math.round(1.2 * 48000); i < Math.round(2.6 * 48000); i++) {
    e2 += (exp[i] - ref[i]) ** 2
    s2 += (0.8 * 0.2) ** 2 * 0.5
  }
  const exportDb = 10 * Math.log10(e2 / s2)
  check('backing voice: also cancelled in the 48 kHz export (≥ 25 dB)', exportDb < -25, `${exportDb.toFixed(1)} dB left (ctx ${sr} Hz)`)

  // choke: a take on line 1 that runs 1.0 s past its line, into line 2 (same character A)
  const take = { id: 'tk1', packId: id, lineId: pack.lines[0].id, blobKey: `${id}/l1long`, createdAt: 0, duration: 2.9 }
  await put(`${id}/l1long`, tone(2.9, 300))
  const pj = defaultProject(id)
  pj.lines[pack.lines[0].id] = { ...defaultLineEdit(), activeTakeId: 'tk1' }
  const plans = M.planClips(pack, pj, [take], { from: 0, useTakes: true })
  const c1 = plans.find((p) => p.lineId === pack.lines[0].id)
  const c3 = plans.find((p) => p.lineId === pack.lines[1].id)
  check('choke: take tail stops where the same character’s next line starts', c1 && Math.abs(c1.sceneStart + c1.length - 2.8) < 1e-6 && c1.edit.fadeOut >= 0.025, c1 && `ends ${(c1.sceneStart + c1.length).toFixed(3)}`)
  check('choke: other characters may overlap', c3 && Math.abs(c3.length - 1.4) < 1e-6, '')

  // quiet window: during a record pass on line 2, line 3 (B, overlapping) is silenced, backing lowered 14 dB
  const off = new OfflineAudioContext(1, Math.ceil(dur * sr), sr)
  await M.scheduleMix(off, off.destination, pack, defaultProject(id), [], { from: 0, exclude: new Set([pack.lines[2].id]), useTakes: true, quiet: { from: 2.8, to: 4.5, backingDb: 14 } }, 0)
  const q = (await off.startRendering()).getChannelData(0)
  const off2 = new OfflineAudioContext(1, Math.ceil(dur * sr), sr)
  await M.scheduleMix(off2, off2.destination, pack, defaultProject(id), [], { from: 0, exclude: new Set([pack.lines[2].id]), useTakes: true }, 0)
  const nq = (await off2.startRendering()).getChannelData(0)
  const r = (x, a, z) => Math.sqrt(x.subarray(Math.round(a * sr), Math.round(z * sr)).reduce((s, v) => s + v * v, 0) / ((z - a) * sr))
  const drop = 20 * Math.log10(r(q, 2.9, 3.35) / r(nq, 2.9, 3.35))
  const before = 20 * Math.log10(r(q, 2.1, 2.6) / r(nq, 2.1, 2.6))
  check('quiet: scene ≥ 14 dB lower while you speak', drop <= -14, `${drop.toFixed(1)} dB`)
  check('quiet: scene untouched before your line', Math.abs(before) < 0.1, `${before.toFixed(2)} dB`)

  // party: a two-character line has exactly one owner
  const two = { ...pack, lines: [...pack.lines, { ...mk('l1', 3, 5, 0.5, 'A'), characters: ['B', 'A'] }] }
  const players = [{ id: 'p1', name: 'one', roles: ['A'] }, { id: 'p2', name: 'two', roles: ['B'] }]
  const o1 = P.assignedLines(two, 'p1', players), o2 = P.assignedLines(two, 'p2', players)
  const shared = [...o1].filter((x) => o2.has(x))
  check('party: no line is assigned to two players', !shared.length && o1.size + o2.size === two.lines.length, `p1 ${[...o1].length}, p2 ${[...o2].length}`)
  check('party: two-character line goes to its first character’s player', o2.has(`${id}:3`), '')
  return out
})
res.push(...res2)
let fail = 0
for (const c of res) {
  if (!c.ok) fail++
  console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name}  ${c.info ?? ''}`)
}
console.log(`\n${res.length - fail}/${res.length} passed`)
await browser.close()
process.exit(fail ? 1 : 0)

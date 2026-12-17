// Requires: npm i -D playwright-core  (uses system Chrome; set CHROME=/path/to/chrome if needed)
// Run against `npm run dev` on :4173 (default) or set BASE=https://dubdub-flax.vercel.app
import { chromium } from 'playwright-core'
const PROXY_ARGS = process.env.HTTPS_PROXY ? [`--proxy-server=${process.env.HTTPS_PROXY.replace(/\/\/[^@]*@/, '//')}`, '--proxy-bypass-list=localhost;127.0.0.1'] : []
const BASE = process.env.BASE || 'http://localhost:4173'
const PACKS = (process.env.PACKS || '659152,698134,706239,696743,700641,702819').split(',')
const ONLY = process.env.ONLY ? process.env.ONLY.split(',') : null
const browser = await chromium.launch({
  executablePath: process.env.CHROME || '/usr/bin/google-chrome',
  args: [...PROXY_ARGS, '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required', '--no-sandbox'],
})
const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, permissions: ['microphone'] })).newPage()
page.on('pageerror', (e) => console.log('[pageerror]', e.message))
await page.goto(BASE + '/#/library')
await page.waitForTimeout(1500)

for (const mod of PACKS) {
  const res = await page.evaluate(async ({ mod, ONLY }) => {
    const want = (k) => !ONLY || ONLY.includes(k)
    const { useStore } = await import('/src/store.ts')
    const { gamebanana } = await import('/src/lib/sources/gamebanana.ts')
    const A = await import('/src/lib/audio.ts')
    const M = await import('/src/lib/mixer.ts')
    const T = await import('/src/lib/takes.ts')
    const { engine } = await import('/src/lib/engine.ts')
    const { defaultLineEdit } = await import('/src/lib/types.ts')
    const out = { mod, checks: [] }
    const check = (name, ok, info) => out.checks.push({ name, ok: !!ok, info })
    const S = useStore.getState
    // ---- import
    const t0 = performance.now()
    const d = await gamebanana.detail(mod)
    const pack = await S().importCatalog(d, d.files[0])
    if (!pack) return { mod, error: 'import failed: ' + JSON.stringify(S().imports.at(-1)?.progress) }
    out.title = pack.title
    out.importSec = ((performance.now() - t0) / 1000).toFixed(1)
    await S().openPack(pack.id, 0, false)
    // mixer mechanics are tested with voice priority off (voice-priority.mjs covers the automatic levelling)
    S().updateProject({ voiceLevel: 'off', backing: { ...S().project.backing, duckDb: 0 } }, { history: false })
    const P = () => S().project
    // ---- 1 structure
    const bad = pack.lines.filter((l) => !isFinite(l.start) || !(l.duration > 0))
    check('structure: lines valid', pack.lines.length > 0 && !bad.length, `${pack.lines.length} lines, ${bad.length} invalid, ${pack.characters.length} chars`)
    const lastEnd = Math.max(...pack.lines.map((l) => l.start + l.duration))
    check('structure: scene covers lines', pack.duration + 0.6 >= lastEnd, `dur ${pack.duration.toFixed(2)} lastEnd ${lastEnd.toFixed(2)}`)
    const sorted = pack.lines.every((l, i) => !i || l.start >= pack.lines[i - 1].start)
    check('structure: lines sorted by time', sorted, '')

    // helpers
    const sr = 48000
    const mono48 = async (key) => {
      const b = await A.bufferFor(key)
      const off = new OfflineAudioContext(1, Math.ceil(b.duration * sr), sr)
      const s = off.createBufferSource()
      s.buffer = b
      s.connect(off.destination)
      s.start()
      return (await off.startRendering()).getChannelData(0)
    }
    const monoOf = (b) => {
      const o = new Float32Array(b.length)
      for (let c = 0; c < b.numberOfChannels; c++) {
        const d = b.getChannelData(c)
        for (let i = 0; i < d.length; i++) o[i] += d[i] / b.numberOfChannels
      }
      return o
    }
    const env = (x, hop = 480) => {
      const n = Math.floor(x.length / hop)
      const e = new Float32Array(n)
      for (let i = 0; i < n; i++) {
        let s = 0
        for (let j = 0; j < hop; j++) s += x[i * hop + j] ** 2
        e[i] = Math.sqrt(s / hop)
      }
      return e
    }
    const xlag = (a, b, maxLag) => {
      // lag (in envelope frames) to add to b to match a
      let best = -1e9, bk = 0
      const ma = a.reduce((x, y) => x + y, 0) / a.length, mb = b.reduce((x, y) => x + y, 0) / b.length
      let na = 0, nb = 0
      for (const v of a) na += (v - ma) ** 2
      for (const v of b) nb += (v - mb) ** 2
      for (let k = -maxLag; k <= maxLag; k++) {
        let s = 0
        for (let i = 0; i < a.length; i++) {
          const j = i - k
          if (j >= 0 && j < b.length) s += (a[i] - ma) * (b[j] - mb)
        }
        if (s > best) (best = s), (bk = k)
      }
      return { lag: bk, corr: best / Math.sqrt(na * nb + 1e-12) }
    }
    const rms = (x, a = 0, z = x.length) => {
      let s = 0
      for (let i = a; i < z; i++) s += x[i] * x[i]
      return Math.sqrt(s / Math.max(1, z - a))
    }
    const renderMono = async (opts) => monoOf(await M.renderMix(pack, P(), S().takes, opts))

    // ---- 2 perfect-take round trip through makeTake + mixer
    if (want('roundtrip')) {
      const head = 0.5
      for (const line of pack.lines) {
        if (!line.audioKey) continue
        const o = await mono48(line.audioKey)
        const samples = new Float32Array(Math.round((head + 0.7) * sr) + o.length)
        samples.set(o, Math.round(head * sr))
        const { take, edit } = await T.makeTake(pack.id, line, { samples, sampleRate: sr, head }, { autoTrim: true, autoAlign: false, cleanUp: false })
        await S().addTake(take, false)
        S().updateLine(line.id, { ...edit, gainDb: 0 }, { history: false })
      }
      // energy kept by auto-trim
      let lost = 0, worst = 0, worstName = ''
      for (const line of pack.lines) {
        const e = M.editFor(P(), line.id)
        const tk = S().takes.find((t) => t.id === e.activeTakeId)
        if (!tk) continue
        const b = monoOf(await A.bufferFor(tk.blobKey))
        const total = rms(b) ** 2 * b.length
        const kept = rms(b, Math.round(e.trimIn * sr), Math.round((tk.duration - e.trimOut) * sr)) ** 2 * (Math.round((tk.duration - e.trimOut) * sr) - Math.round(e.trimIn * sr))
        const l = 1 - kept / (total || 1)
        lost += l
        if (l > worst) (worst = l), (worstName = line.name)
      }
      check('auto-trim keeps speech energy', worst < 0.02, `worst loss ${(worst * 100).toFixed(2)}% (${worstName})`)
      const orig = await renderMono({ useTakes: false })
      const dub = await renderMono({ useTakes: true })
      const { lag, corr } = xlag(env(orig), env(dub), 50)
      check('round trip: whole-scene sync', lag === 0 && corr > 0.97, `lag ${lag * 10} ms, corr ${corr.toFixed(4)}`)
      // per-line sync
      let worstLag = 0, worstCorr = 1, wl = ''
      for (const line of pack.lines) {
        if (!line.audioKey) continue
        const a = Math.round(line.start * sr), z = Math.min(orig.length, Math.round((line.start + line.duration) * sr))
        if (z - a < 4800) continue
        const r = xlag(env(orig.subarray(a, z), 240), env(dub.subarray(a, z), 240), 20)
        if (Math.abs(r.lag) > Math.abs(worstLag) || r.corr < worstCorr) {
          if (Math.abs(r.lag) >= Math.abs(worstLag)) worstLag = r.lag
          if (r.corr < worstCorr) (worstCorr = r.corr), (wl = line.name)
        }
      }
      check('round trip: every line in sync', Math.abs(worstLag) <= 1, `worst lag ${worstLag * 5} ms, worst corr ${worstCorr.toFixed(3)} (${wl})`)
      const lvl = 20 * Math.log10(rms(dub) / rms(orig))
      check('round trip: level matches original mix', Math.abs(lvl) < 1, `${lvl.toFixed(2)} dB`)
      let peak = 0
      for (const v of dub) peak = Math.max(peak, Math.abs(v))
      check('mix: no clipping', peak <= 1.0001, `peak ${peak.toFixed(3)}`)
    }

    // pick a line with real audio and a decent length
    const L = [...pack.lines].filter((l) => l.audioKey).sort((a, b) => b.duration - a.duration)[0]
    const winOf = (line, pad = 0.3) => [Math.round((line.start - pad) * sr), Math.round((line.start + line.duration + pad) * sr)]

    // ---- 3 score + auto-align on a late take
    if (want('align') && L) {
      const e0 = M.editFor(P(), L.id)
      const tk = S().takes.find((t) => t.id === e0.activeTakeId)
      if (tk) {
        const perfect = await T.scoreTake(L, tk, e0)
        check('score: perfect take ≈ on time', Math.abs(perfect.lagMs) <= 20 && perfect.score >= 85, `score ${perfect.score} lag ${perfect.lagMs}ms`)
        const late = { ...e0, offset: e0.offset + 0.2 }
        const s2 = await T.scoreTake(L, tk, late)
        check('score: detects 200 ms late', s2.lagMs <= -170 && s2.lagMs >= -230, `lagMs ${s2.lagMs}`)
        const r = await T.autoAlignOffset(L, tk, late)
        check('auto-align: fixes 200 ms late take', Math.abs(r.offset - e0.offset) <= 0.015, `offset err ${Math.round((r.offset - e0.offset) * 1000)} ms`)
        const early = { ...e0, offset: e0.offset - 0.35 }
        const r2 = await T.autoAlignOffset(L, tk, early)
        check('auto-align: fixes 350 ms early take', Math.abs(r2.offset - e0.offset) <= 0.015, `offset err ${Math.round((r2.offset - e0.offset) * 1000)} ms`)
      }
    }

    // ---- 4 clip processing
    if (want('clip') && L) {
      const base = M.editFor(P(), L.id)
      const [a, z] = winOf(L, 0)
      const solo = async (patch) => {
        S().updateLine(L.id, { ...base, ...patch }, { history: false })
        const r = await renderMono({ solo: L.id })
        S().updateLine(L.id, base, { history: false })
        return r
      }
      const ref = await solo({})
      const r6 = await solo({ gainDb: -6 })
      const g = 20 * Math.log10(rms(r6, a, z) / rms(ref, a, z))
      check('gain: -6 dB applied', Math.abs(g + 6) < 0.3, `${g.toFixed(2)} dB`)
      const len = L.duration
      const mute = await solo({ envelope: [{ t: base.trimIn, v: 0 }, { t: base.trimIn + len + 2, v: 0 }] })
      check('keyframes: zero envelope silences clip', rms(mute, a, z) < rms(ref, a, z) * 0.01, `${(20 * Math.log10(rms(mute, a, z) / rms(ref, a, z) + 1e-9)).toFixed(1)} dB`)
      // half-way keyframe: 1 -> 0 ramp, second half must be much quieter than first
      const mid = len / 2
      const ramp = await solo({ envelope: [{ t: base.trimIn + 0, v: 1 }, { t: base.trimIn + mid, v: 1 }, { t: base.trimIn + mid + 0.01, v: 0 }] })
      // where the keyframe actually lands in the scene: clip start (line.start + offset + trimIn) + mid
      const m = Math.round((L.start + base.offset + base.trimIn + mid + 0.05) * sr)
      const second = rms(ramp, m, z) / (rms(ref, m, z) + 1e-9)
      check('keyframes: change lands at the right time', second < 0.02 && rms(ramp, a, m - 4800) > rms(ref, a, m - 4800) * 0.95, `after keyframe ${(20 * Math.log10(second + 1e-9)).toFixed(1)} dB`)
      const fi = await solo({ fadeIn: 0.3 })
      const clipStart = Math.round((L.start + base.offset + base.trimIn) * sr)
      const r1 = rms(fi, clipStart, clipStart + 2400) / (rms(ref, clipStart, clipStart + 2400) + 1e-9)
      check('fade in: starts silent', r1 < 0.2 || rms(ref, clipStart, clipStart + 2400) < 1e-4, `first 50 ms at ${(r1 * 100).toFixed(1)}%`)
      // move by +100 ms: whole clip shifts exactly
      const mv = await solo({ offset: base.offset + 0.1 })
      const lagMv = xlag(env(ref.subarray(a, z + 9600), 48), env(mv.subarray(a, z + 9600), 48), 300).lag
      check('slip: +100 ms moves audio exactly', Math.abs(lagMv + 100) <= 1, `moved ${-lagMv} ms`)
      // trim in by 150 ms keeps the audio where it was (pro trim behaviour)
      const tr = await solo({ trimIn: base.trimIn + 0.15 })
      const lagTr = xlag(env(ref.subarray(a, z), 48), env(tr.subarray(a, z), 48), 300).lag
      check('trim: audio stays in place', Math.abs(lagTr) <= 1, `shift ${lagTr} ms`)
      // pan
      S().updateLine(L.id, { ...base, pan: -1 }, { history: false })
      const st = await M.renderMix(pack, P(), S().takes, { solo: L.id })
      S().updateLine(L.id, base, { history: false })
      const lr = rms(st.getChannelData(0), a, z) / (rms(st.getChannelData(1), a, z) + 1e-9)
      check('pan: hard left', lr > 20, `L/R ${lr.toFixed(1)}`)
      // level match: a take recorded 12 dB too quiet gets +12 dB
      {
        const ob = await A.bufferFor(L.audioKey)
        const q = A.bufferFromSamples(monoOf(ob).map((v) => v * 0.25), ob.sampleRate)
        const db = T.levelMatchDb(ob, q)
        check('level match: quiet take gets +12 dB', Math.abs(db - 12) < 1.5, `${db} dB`)
        const loud = A.bufferFromSamples(monoOf(ob).map((v) => Math.max(-1, Math.min(1, v * 4))), ob.sampleRate)
        const db2 = T.levelMatchDb(ob, loud)
        check('level match: loud take turned down', db2 < -8, `${db2} dB`)
      }
      // FX: non-silent, finite, no timing shift
      for (const fx of ['radio', 'phone', 'room', 'hall', 'megaphone', 'underwater', 'robot']) {
        const r = await solo({ fx })
        let finite = true
        for (let i = a; i < z; i += 97) if (!isFinite(r[i])) finite = false
        const lv = rms(r, a, z) / rms(ref, a, z)
        const lg = xlag(env(ref.subarray(a, z), 480), env(r.subarray(a, z), 480), 30).lag
        check(`fx ${fx}`, finite && Math.abs(20 * Math.log10(lv)) < (['radio','phone','megaphone'].includes(fx) ? 6 : 4) && Math.abs(lg) <= 1, `level ${(20 * Math.log10(lv)).toFixed(1)} dB, lag ${lg * 10} ms`)
      }
    }

    // ---- 5 ducking
    if (want('duck') && L && pack.backingKey) {
      const lines0 = structuredClone(P().lines)
      for (const l of pack.lines) S().updateLine(l.id, { gainDb: -120 }, { history: false })
      const duck0 = P().backing.duckDb
      S().updateProject({ backing: { ...P().backing, duckDb: 0 } }, { history: false })
      const nod = await renderMono({})
      S().updateProject({ backing: { ...P().backing, duckDb: 12 } }, { history: false })
      const du = await renderMono({})
      S().updateProject({ backing: { ...P().backing, duckDb: duck0 }, lines: lines0 }, { history: false })
      const [a, z] = winOf(L, -0.2)
      const dd = 20 * Math.log10(rms(du, a, z) / (rms(nod, a, z) + 1e-12))
      check('ducking: -12 dB under takes', rms(nod, a, z) < 1e-4 || Math.abs(dd + 12) < 1.5, `${dd.toFixed(1)} dB`)
    }

    // ---- 6 live playback A/V sync
    if (want('live')) {
      const v = document.createElement('video')
      v.muted = true
      const { getFile } = await import('/src/lib/db.ts')
      v.src = URL.createObjectURL(await getFile(pack.videoKey))
      document.body.appendChild(v)
      await new Promise((r) => (v.onloadeddata = r))
      const prev = engine.video
      engine.attachVideo(v)
      const from = Math.min(5, pack.duration / 3)
      const samples = []
      const p = engine.play(pack, P(), S().takes, { from, to: from + 5, useTakes: true }, { onTick: (t) => samples.push(v.currentTime - t) })
      await p
      engine.attachVideo(prev)
      v.remove()
      const ctx = A.getCtx()
      const lat = (ctx.outputLatency || 0) + (ctx.baseLatency || 0)
      const steady = samples.slice(Math.floor(samples.length / 3))
      const worst = Math.max(...steady.map((x) => Math.abs(x + lat)))
      check('live: video locked to audio clock', steady.length > 20 && worst < 0.1, `worst drift ${(worst * 1000).toFixed(0)} ms over ${steady.length} frames`)
    }

    // ---- 7 record loopback: the engine output is wired straight into the mic capture node,
    // and latency compensation is cancelled, so the capture alignment math is tested exactly.
    if (want('record') && L) {
      const ctx = A.getCtx()
      const { mic } = await import('/src/lib/recorder.ts')
      mic.close()
      await mic.open({ ...S().settings.mic, deviceId: undefined })
      mic['src'].disconnect()
      engine['out']().connect(mic['gain'])
      S().updateProject({ backing: { ...P().backing, muted: true } }, { history: false })
      // the loopback taps the mix before the master limiter, so cancel the limiter delay too
      const comp = ((ctx.outputLatency || 0) + (ctx.baseLatency || 0) + (await M.limiterDelay(ctx.sampleRate)) + mic.inputLatency) * 1000
      const r = await engine.record(pack, P(), S().takes, L, { preroll: 1.5, postroll: 0.5, beeps: false, guideInEar: true, latencyMs: -comp, quietOthers: false, removeBleed: false })
      engine['out']().disconnect(mic['gain'])
      S().updateProject({ backing: { ...P().backing, muted: false } }, { history: false })
      if (!r) check('record: loopback take lands on time', false, 'no audio captured')
      else {
        let pk = 0
        for (const v of r.samples) pk = Math.max(pk, Math.abs(v))
        const { take, edit } = await T.makeTake(pack.id, L, r, { autoTrim: true, autoAlign: false, cleanUp: false })
        await S().addTake(take, false)
        const sc = await T.scoreTake(L, take, { ...defaultLineEdit(), ...edit })
        check('record: capture aligned to the scene', Math.abs(sc.lagMs) <= 10 && pk > 0.01, `lag ${sc.lagMs} ms, peak ${pk.toFixed(2)}, captured ${(r.samples.length / r.sampleRate).toFixed(2)} s, compensation ${comp.toFixed(0)} ms`)
        // early stop: a pass stopped mid-line still yields an aligned partial take
        setTimeout(() => engine.stop(), (1.5 + Math.min(1.2, L.duration / 2)) * 1000 + 150)
        engine['out']().connect(mic['gain'])
        const r2 = await engine.record(pack, P(), S().takes, L, { preroll: 1.5, postroll: 0.5, beeps: false, guideInEar: true, latencyMs: -comp, quietOthers: false, removeBleed: false })
        engine['out']().disconnect(mic['gain'])
        check('record: early stop keeps a partial take', !!r2 && r2.samples.length / r2.sampleRate > 0.5 && r2.samples.length / r2.sampleRate < L.duration + 1, r2 ? `${(r2.samples.length / r2.sampleRate).toFixed(2)} s` : 'none')
      }
      mic.close()
    }

    // ---- 8 export
    if (want('export')) {
      const { exportDub } = await import('/src/lib/export.ts')
      const mp4 = await exportDub(pack, P(), S().takes, 'mp4', () => {})
      const ab = await mp4.arrayBuffer()
      const dec = await new AudioContext({ sampleRate: 48000 }).decodeAudioData(ab.slice(0))
      const ref = await renderMono({})
      const ex = monoOf(dec)
      const { lag, corr } = xlag(env(ref, 48), env(ex, 48), 200)
      check('export: MP4 audio in sync with mix', Math.abs(lag) <= 5 && corr > 0.95, `lag ${lag} ms, corr ${corr.toFixed(3)}, ${(ab.byteLength / 1048576).toFixed(1)} MB, audio ${dec.duration.toFixed(2)} s vs scene ${pack.duration.toFixed(2)} s`)
      check('export: duration matches scene', Math.abs(dec.duration - pack.duration) < 0.25, '')
    }
    return out
  }, { mod, ONLY })
  if (res.error) {
    console.log(`\n### ${mod}: ${res.error}`)
    continue
  }
  console.log(`\n### ${res.title} (gb ${mod}, import ${res.importSec}s)`)
  for (const c of res.checks) console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name.padEnd(42)} ${c.info}`)
}
await browser.close()

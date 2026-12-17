/**
 * One mix graph for both real-time playback (AudioContext) and offline export (OfflineAudioContext).
 * Every clip's gain is rendered as a single automation curve = base gain × keyframe envelope × fades,
 * so preview and export are sample-identical.
 */
import { bufferFor } from './audio'
import { backingVoices, type VoiceMap } from './backingVoice'
import type { Keyframe, LineEdit, Pack, PackLine, Project, Take, FxPreset } from './types'
import { defaultLineEdit } from './types'
import { dbToGain } from './util'
import { isNatural, voicedBuffer } from './voiceChanger'
import { autoVoiceEnabled, planVoiceLevels, voiceBus as makeVoiceBus } from './voiceLevel'

export interface ClipPlan {
  lineId: string
  kind: 'take' | 'original'
  bufferKey: string
  sceneStart: number // where the (trimmed) clip starts in scene time
  bufOffset: number // offset into the buffer where the clip starts (trimIn)
  length: number // clip length after trims (and after choke, see below)
  edit: LineEdit
  /** Seconds cut off the clip's tail because the next clip on the same character track starts there. */
  choked?: number
}

export interface MixOptions {
  from: number
  to?: number
  exclude?: Set<string> // lines to silence (e.g. the line being recorded)
  guideLineId?: string | null // play this line's original quietly (guide in ear)
  guideDb?: number
  solo?: string | null
  useTakes?: boolean
  override?: { lineId: string; takeId: string } // audition a specific take
  includeBacking?: boolean
  /**
   * Record pass on speakers: silence every other voice and lower the backing over [from, to] (scene time),
   * so the mic hears as little of the scene as possible while the actor speaks. The guide is not affected.
   */
  quiet?: { from: number; to: number; backingDb: number }
}

/** 0..1: how much scene time `t` is inside [a, z], with linear ramps of `ramp` s on both sides. */
export function inSpan(t: number, a: number, z: number, ramp: number) {
  if (t >= a && t <= z) return 1
  const d = t < a ? a - t : t - z
  return d >= ramp ? 0 : 1 - d / ramp
}

/** Character track a line sits on (the timeline draws the same tracks). */
export const trackOf = (line: PackLine) => line.characters[0] ?? 'Other'

export const valueAt = (env: Keyframe[], t: number, dflt = 1) => {
  if (!env.length) return dflt
  if (t <= env[0].t) return env[0].v
  for (let i = 1; i < env.length; i++)
    if (t <= env[i].t) {
      const a = env[i - 1]
      const b = env[i]
      return a.v + ((b.v - a.v) * (t - a.t)) / Math.max(1e-6, b.t - a.t)
    }
  return env[env.length - 1].v
}

export function editFor(project: Project | null, lineId: string): LineEdit {
  return { ...defaultLineEdit(), ...(project?.lines[lineId] ?? {}) }
}

export function planClips(pack: Pack, project: Project | null, takes: Take[], opts: MixOptions): ClipPlan[] {
  const byId = new Map(takes.map((t) => [t.id, t]))
  const plans: ClipPlan[] = []
  for (const line of pack.lines) {
    if (opts.solo && opts.solo !== line.id) continue
    const edit = editFor(project, line.id)
    const guide = opts.guideLineId === line.id
    if (opts.exclude?.has(line.id) && !guide) continue
    if (edit.muted && !guide) continue
    const takeId = opts.override?.lineId === line.id ? opts.override.takeId : edit.activeTakeId
    const take = takeId ? byId.get(takeId) : undefined
    if (!guide && opts.useTakes !== false && take) {
      const length = Math.max(0.01, take.duration - edit.trimIn - edit.trimOut)
      plans.push({ lineId: line.id, kind: 'take', bufferKey: take.blobKey, sceneStart: line.start + edit.offset + edit.trimIn, bufOffset: edit.trimIn, length, edit })
    } else if (line.audioKey && (guide || opts.useTakes === false || project?.guideForUnrecorded !== false)) {
      plans.push({
        lineId: line.id,
        kind: 'original',
        bufferKey: line.audioKey,
        sceneStart: line.start,
        bufOffset: 0,
        length: line.duration,
        edit: { ...defaultLineEdit(), gainDb: guide ? (opts.guideDb ?? -10) : 0, fadeIn: 0, fadeOut: 0 },
      })
    }
  }
  return chokeTracks(pack, plans, opts.guideLineId ?? null)
}

/**
 * One character can't say two lines at once. When a take's tail (breath, room tone, a late word) runs into
 * the next clip on the same character track, cut it there with a short fade, unless the pack itself has
 * those two lines overlapping (then the take may run as long as its original line did).
 */
export function chokeTracks(pack: Pack, plans: ClipPlan[], guideLineId: string | null = null) {
  const lineOf = new Map(pack.lines.map((l) => [l.id, l]))
  const tracks = new Map<string, ClipPlan[]>()
  for (const p of plans) {
    if (p.lineId === guideLineId) continue
    const k = trackOf(lineOf.get(p.lineId)!)
    let a = tracks.get(k)
    if (!a) tracks.set(k, (a = []))
    a.push(p)
  }
  for (const clips of tracks.values()) {
    clips.sort((a, b) => a.sceneStart - b.sceneStart)
    for (let i = 0; i < clips.length - 1; i++) {
      const a = clips[i]
      if (a.kind !== 'take') continue
      const next = clips.slice(i + 1).find((b) => b.sceneStart > a.sceneStart + 0.05)
      if (!next) continue
      const la = lineOf.get(a.lineId)!
      const limit = Math.max(next.sceneStart, la.start + la.duration + 0.15)
      const end = a.sceneStart + a.length
      if (end <= limit + 0.001) continue
      const length = Math.max(0.05, limit - a.sceneStart)
      a.choked = a.length - length
      a.length = length
      a.edit = { ...a.edit, fadeOut: Math.min(Math.max(a.edit.fadeOut, 0.025), length / 2) }
    }
  }
  return plans
}

// ---------- FX ----------
const irCache = new WeakMap<BaseAudioContext, Map<string, AudioBuffer>>()
function impulse(ctx: BaseAudioContext, seconds: number, decay: number) {
  let m = irCache.get(ctx)
  if (!m) irCache.set(ctx, (m = new Map()))
  const k = `${seconds}:${decay}`
  let b = m.get(k)
  if (!b) {
    const len = Math.floor(ctx.sampleRate * seconds)
    b = ctx.createBuffer(2, len, ctx.sampleRate)
    let seed = 1234
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1
    for (let c = 0; c < 2; c++) {
      const d = b.getChannelData(c)
      for (let i = 0; i < len; i++) d[i] = rnd() * Math.pow(1 - i / len, decay)
    }
    m.set(k, b)
  }
  return b
}
/** Soft clipper with unity small-signal gain: quiet speech passes at its level, peaks saturate. */
function shaper(ctx: BaseAudioContext, drive: number) {
  const ws = ctx.createWaveShaper()
  const n = 2048
  const curve = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1)) * 2 - 1
    curve[i] = Math.tanh(drive * x) / drive
  }
  ws.curve = curve
  ws.oversample = 'none' // oversampling adds latency in Chrome and would shift FX'd takes off sync
  return ws
}
const makeup = (ctx: BaseAudioContext, db: number) => {
  const g = ctx.createGain()
  g.gain.value = dbToGain(db)
  return g
}
const biq = (ctx: BaseAudioContext, type: BiquadFilterType, f: number, q = 0.7) => {
  const b = ctx.createBiquadFilter()
  b.type = type
  b.frequency.value = f
  b.Q.value = q
  return b
}

/** Returns [input, output] of an FX chain. `stoppers` gets oscillators that must be stopped. */
export function buildFx(ctx: BaseAudioContext, fx: FxPreset, when: number, stopAt: number): [AudioNode, AudioNode] {
  const chain = (...n: AudioNode[]): [AudioNode, AudioNode] => {
    for (let i = 0; i < n.length - 1; i++) n[i].connect(n[i + 1])
    return [n[0], n[n.length - 1]]
  }
  switch (fx) {
    case 'radio':
      return chain(biq(ctx, 'highpass', 450), biq(ctx, 'lowpass', 3200), makeup(ctx, 4), shaper(ctx, 2.5))
    case 'phone':
      return chain(biq(ctx, 'highpass', 320, 1), biq(ctx, 'lowpass', 3300, 1), makeup(ctx, 6), shaper(ctx, 3), makeup(ctx, -1.5))
    case 'megaphone':
      return chain(biq(ctx, 'highpass', 700, 0.9), biq(ctx, 'lowpass', 4500), makeup(ctx, 12), shaper(ctx, 3), makeup(ctx, -5))
    case 'underwater':
      return chain(biq(ctx, 'lowpass', 550, 4), biq(ctx, 'lowshelf', 200))
    case 'room':
    case 'hall': {
      const inp = ctx.createGain()
      const out = ctx.createGain()
      const conv = ctx.createConvolver()
      conv.buffer = fx === 'room' ? impulse(ctx, 0.45, 3) : impulse(ctx, 2.4, 2.2)
      const wet = ctx.createGain()
      wet.gain.value = fx === 'room' ? 0.28 : 0.35
      inp.connect(out)
      inp.connect(conv).connect(wet).connect(out)
      return [inp, out]
    }
    case 'robot': {
      const inp = ctx.createGain()
      const ring = ctx.createGain()
      ring.gain.value = 0
      const osc = ctx.createOscillator()
      osc.frequency.value = 55
      osc.connect(ring.gain)
      osc.start(when)
      osc.stop(stopAt)
      inp.connect(ring)
      const out = ctx.createGain()
      out.gain.value = 1.6
      ring.connect(out)
      return [inp, out]
    }
    default: {
      const g = ctx.createGain()
      return [g, g]
    }
  }
}

/** Render the composite gain curve of a clip from `fromT` (clip-local, seconds) to its end. */
/**
 * Composite gain curve of a clip from clip-local `fromT` to its end.
 * Keyframes are anchored to the take audio (buffer time = bufOffset + clip time), so trimming
 * a clip never moves its automation relative to the words.
 */
function gainCurve(edit: LineEdit, length: number, fromT: number, bufOffset = 0, res = 0.01, scene?: (clipT: number) => number) {
  const n = Math.max(2, Math.ceil((length - fromT) / res) + 1)
  const c = new Float32Array(n)
  const base = dbToGain(edit.gainDb)
  for (let i = 0; i < n; i++) {
    const t = Math.min(length, fromT + i * res)
    let f = 1
    if (edit.fadeIn > 0 && t < edit.fadeIn) f *= t / edit.fadeIn
    if (edit.fadeOut > 0 && t > length - edit.fadeOut) f *= Math.max(0, (length - t) / edit.fadeOut)
    c[i] = base * valueAt(edit.envelope, bufOffset + t) * f * (scene ? scene(t) : 1)
  }
  return c
}

/** Schedule a mix into `dest`. Scene time `opts.from` maps to context time `t0`. */
export async function scheduleMix(
  ctx: BaseAudioContext,
  dest: AudioNode,
  pack: Pack,
  project: Project | null,
  takes: Take[],
  opts: MixOptions,
  t0: number,
  extra: { line: PackLine; buffer: AudioBuffer }[] = [],
): Promise<AudioScheduledSourceNode[]> {
  const sources: AudioScheduledSourceNode[] = []
  const to = opts.to ?? pack.duration + 5
  const clips = planClips(pack, project, takes, opts)
  const raw = await Promise.all(clips.map((c) => bufferFor(c.bufferKey).catch(() => null)))
  // character voices are rendered first, so voice priority levels the voice you actually hear
  const buffers = await Promise.all(
    raw.map((b, i) => (b && clips[i].kind === 'take' && !isNatural(clips[i].edit.voice) ? voicedBuffer(b, clips[i].edit.voice!) : b)),
  )

  const voiceBus = ctx.createGain()
  voiceBus.connect(dest)

  // Voice priority: level every take against what plays under it (see voiceLevel.ts)
  const autoVoice = autoVoiceEnabled(project)
  const takeBus = autoVoice ? makeVoiceBus(ctx, voiceBus) : voiceBus
  const backingBuf =
    opts.includeBacking !== false && pack.backingKey && !project?.backing.muted ? await bufferFor(pack.backingKey).catch(() => null) : null
  const originals = new Map<string, AudioBuffer | null>()
  if (autoVoice)
    for (const c of clips)
      if (c.kind === 'take') {
        const ln = pack.lines.find((l) => l.id === c.lineId)
        originals.set(c.lineId, ln?.audioKey ? await bufferFor(ln.audioKey).catch(() => null) : null)
      }
  const levels = planVoiceLevels(project, clips, buffers, originals, backingBuf, project?.backing.gainDb ?? 0, project?.backing.duckDb ?? 0)

  const q = opts.quiet
  const placeClip = (buf: AudioBuffer, sceneStart: number, bufOffset: number, length: number, edit: LineEdit, quietable = false, bus: AudioNode = voiceBus) => {
    const sceneEnd = Math.min(sceneStart + length, to)
    if (sceneEnd <= opts.from) return
    const into = Math.max(0, opts.from - sceneStart) // clip-local time where playback begins
    const when = t0 + Math.max(0, sceneStart - opts.from)
    const dur = sceneEnd - Math.max(sceneStart, opts.from)
    if (dur <= 0) return
    const src = ctx.createBufferSource()
    src.buffer = buf
    const [fxIn, fxOut] = buildFx(ctx, edit.fx, when, when + dur + 3)
    const g = ctx.createGain()
    const curve = gainCurve(edit, length, into, bufOffset, 0.01, q && quietable ? (t) => 1 - inSpan(sceneStart + t, q.from, q.to, 0.06) : undefined)
    g.gain.value = curve[0]
    try {
      g.gain.setValueCurveAtTime(curve, when, Math.max(0.02, length - into))
    } catch {
      g.gain.setValueAtTime(curve[0], when)
    }
    let tail: AudioNode = g
    if (edit.pan && 'createStereoPanner' in ctx) {
      const p = ctx.createStereoPanner()
      p.pan.value = edit.pan
      g.connect(p)
      tail = p
    }
    src.connect(fxIn)
    fxOut.connect(g)
    tail.connect(bus)
    src.start(when, bufOffset + into, dur)
    sources.push(src)
  }

  clips.forEach((c, i) => {
    const b = buffers[i]
    if (!b) return
    const lv = levels.get(i)
    const edit = lv ? { ...c.edit, gainDb: c.edit.gainDb + lv.autoDb } : c.edit
    placeClip(b, c.sceneStart, c.bufOffset, Math.min(c.length, b.duration - c.bufOffset), edit, c.lineId !== opts.guideLineId, c.kind === 'take' ? takeBus : voiceBus)
  })
  for (const x of extra) placeClip(x.buffer, x.line.start, 0, x.buffer.duration, defaultLineEdit())

  // Backing track with envelope + optional ducking under takes
  if (opts.includeBacking !== false && pack.backingKey && !project?.backing.muted && !opts.solo) {
    const buf = await bufferFor(pack.backingKey).catch(() => null)
    if (buf && opts.from < buf.duration) {
      const src = ctx.createBufferSource()
      src.buffer = buf
      const g = ctx.createGain()
      const b = project?.backing ?? { gainDb: 0, envelope: [], duckDb: 0, muted: false }
      const len = Math.min(buf.duration, to) - opts.from
      const res = 0.02
      const n = Math.max(2, Math.ceil(len / res) + 1)
      const curve = new Float32Array(n)
      const takeSpans = clips.flatMap((c, i) => (c.kind === 'take' ? [[c.sceneStart, c.sceneStart + c.length, levels.get(i)?.extraDuckDb ?? 0]] : []))
      const duckDb = -Math.abs(b.duckDb || 0)
      for (let i = 0; i < n; i++) {
        const t = opts.from + i * res
        let v = dbToGain(b.gainDb) * valueAt(b.envelope, t)
        // smooth duck: full depth from 60 ms before a take to 120 ms after it, 150 ms ramps either side
        // extra dip where a take needs more room than the regular duck gives it (voice priority)
        let dip = 0
        for (const [a, z, extra] of takeSpans) {
          const k = inSpan(t, a - 0.06, z + 0.12, 0.15)
          if (k) dip = Math.max(dip, k * (Math.abs(duckDb) + extra))
        }
        if (dip) v *= dbToGain(-dip)
        if (q) {
          const k = inSpan(t, q.from, q.to, 0.06)
          if (k) v *= dbToGain(-Math.abs(q.backingDb) * k)
        }
        curve[i] = v
      }
      g.gain.value = curve[0]
      g.gain.setValueCurveAtTime(curve, t0, Math.max(0.02, len))
      src.connect(g).connect(dest)
      src.start(t0, opts.from, len)
      sources.push(src)
      // Original dialogue baked into the backing: cancel it with the polarity-inverted line, through the
      // same gain node so it follows the backing's envelope, ducking and quiet window exactly.
      const voices = await backingVoices(pack).catch(() => ({}) as VoiceMap)
      const end = opts.from + len
      for (const line of pack.lines) {
        const fit = voices[line.id]
        if (!fit || !line.audioKey) continue
        const lb = await bufferFor(line.audioKey).catch(() => null)
        if (!lb) continue
        const s0 = line.start + fit.lag
        const s1 = Math.min(s0 + lb.duration, end)
        if (s1 <= opts.from) continue
        const into = Math.max(0, opts.from - s0)
        const anti = ctx.createBufferSource()
        anti.buffer = lb
        const inv = ctx.createGain()
        inv.gain.value = -fit.gain
        anti.connect(inv).connect(g)
        anti.start(t0 + Math.max(0, s0 - opts.from), into, s1 - Math.max(s0, opts.from))
        sources.push(anti)
      }
    }
  }
  return sources
}

/** Master bus: gain + a transparent brick-wall limiter (identical for preview and export). */
export function masterChain(ctx: BaseAudioContext, masterDb: number) {
  const master = ctx.createGain()
  master.gain.value = dbToGain(masterDb)
  const lim = ctx.createDynamicsCompressor()
  lim.threshold.value = -1
  lim.knee.value = 0
  lim.ratio.value = 20
  lim.attack.value = 0.002
  lim.release.value = 0.12
  master.connect(lim).connect(ctx.destination)
  return master
}

/**
 * The browser's DynamicsCompressor (our master limiter) has a fixed lookahead delay (~7 ms in Chrome).
 * Measured once per sample rate so preview, recording compensation and export stay sample-exact.
 */
const limiterDelays = new Map<number, Promise<number>>()
export function limiterDelay(sr: number): Promise<number> {
  let p = limiterDelays.get(sr)
  if (!p) {
    p = (async () => {
      const ctx = new OfflineAudioContext(1, Math.round(sr * 0.25), sr)
      const buf = ctx.createBuffer(1, ctx.length, sr)
      const x = buf.getChannelData(0)
      for (let i = 0; i < 2000; i++) x[500 + i] = 0.2 * Math.sin((2 * Math.PI * 1000 * i) / sr) * Math.sin((Math.PI * i) / 2000)
      const s = ctx.createBufferSource()
      s.buffer = buf
      s.connect(masterChain(ctx, 0))
      s.start()
      const y = (await ctx.startRendering()).getChannelData(0)
      let best = -Infinity
      let bk = 0
      for (let k = 0; k < Math.round(sr * 0.05); k++) {
        let c = 0
        for (let i = 500; i < 2500; i++) c += x[i] * (y[i + k] ?? 0)
        if (c > best) (best = c), (bk = k)
      }
      return bk / sr
    })().catch(() => 0)
    limiterDelays.set(sr, p)
  }
  return p
}

/** Offline render of the full scene → AudioBuffer. */
export async function renderMix(pack: Pack, project: Project | null, takes: Take[], opts: Partial<MixOptions> = {}) {
  const sr = 48000
  const dur = Math.max(1, pack.duration)
  const off = new OfflineAudioContext(2, Math.ceil(dur * sr), sr)
  const master = masterChain(off, project?.masterDb ?? 0)
  await scheduleMix(off, master, pack, project, takes, { from: 0, useTakes: true, ...opts }, 0)
  const rendered = await off.startRendering()
  // remove the limiter's lookahead delay so exported audio lines up with the video exactly
  const shift = Math.round((await limiterDelay(sr)) * sr)
  const out = off.createBuffer(rendered.numberOfChannels, rendered.length, sr)
  for (let c = 0; c < rendered.numberOfChannels; c++) out.copyToChannel(rendered.getChannelData(c).subarray(shift), c)
  // The compressor has no lookahead; catch any overshoot so exports never clip (ceiling -0.3 dBFS).
  let peak = 0
  for (let c = 0; c < out.numberOfChannels; c++) {
    const d = out.getChannelData(c)
    for (let i = 0; i < d.length; i++) {
      const v = d[i] < 0 ? -d[i] : d[i]
      if (v > peak) peak = v
    }
  }
  const ceil = 0.966
  if (peak > ceil) {
    const g = ceil / peak
    for (let c = 0; c < out.numberOfChannels; c++) {
      const d = out.getChannelData(c)
      for (let i = 0; i < d.length; i++) d[i] *= g
    }
  }
  return out
}

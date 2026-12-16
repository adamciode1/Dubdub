/**
 * One mix graph for both real-time playback (AudioContext) and offline export (OfflineAudioContext).
 * Every clip's gain is rendered as a single automation curve = base gain × keyframe envelope × fades,
 * so preview and export are sample-identical.
 */
import { bufferFor } from './audio'
import type { Keyframe, LineEdit, Pack, PackLine, Project, Take, FxPreset } from './types'
import { defaultLineEdit } from './types'
import { dbToGain } from './util'

export interface ClipPlan {
  lineId: string
  kind: 'take' | 'original'
  bufferKey: string
  sceneStart: number // where the (trimmed) clip starts in scene time
  bufOffset: number // offset into the buffer where the clip starts (trimIn)
  length: number // clip length after trims
  edit: LineEdit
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
}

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
  ws.oversample = '2x'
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
function gainCurve(edit: LineEdit, length: number, fromT: number, bufOffset = 0, res = 0.01) {
  const n = Math.max(2, Math.ceil((length - fromT) / res) + 1)
  const c = new Float32Array(n)
  const base = dbToGain(edit.gainDb)
  for (let i = 0; i < n; i++) {
    const t = Math.min(length, fromT + i * res)
    let f = 1
    if (edit.fadeIn > 0 && t < edit.fadeIn) f *= t / edit.fadeIn
    if (edit.fadeOut > 0 && t > length - edit.fadeOut) f *= Math.max(0, (length - t) / edit.fadeOut)
    c[i] = base * valueAt(edit.envelope, bufOffset + t) * f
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
  const buffers = await Promise.all(clips.map((c) => bufferFor(c.bufferKey).catch(() => null)))

  const voiceBus = ctx.createGain()
  voiceBus.connect(dest)

  const placeClip = (buf: AudioBuffer, sceneStart: number, bufOffset: number, length: number, edit: LineEdit) => {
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
    const curve = gainCurve(edit, length, into, bufOffset)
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
    tail.connect(voiceBus)
    src.start(when, bufOffset + into, dur)
    sources.push(src)
  }

  clips.forEach((c, i) => {
    const b = buffers[i]
    if (b) placeClip(b, c.sceneStart, c.bufOffset, Math.min(c.length, b.duration - c.bufOffset), c.edit)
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
      const takeSpans = clips.filter((c) => c.kind === 'take').map((c) => [c.sceneStart, c.sceneStart + c.length])
      const duck = dbToGain(-Math.abs(b.duckDb || 0))
      for (let i = 0; i < n; i++) {
        const t = opts.from + i * res
        let v = dbToGain(b.gainDb) * valueAt(b.envelope, t)
        if (b.duckDb && takeSpans.some(([a, z]) => t > a - 0.08 && t < z + 0.15)) v *= duck
        curve[i] = v
      }
      g.gain.value = curve[0]
      g.gain.setValueCurveAtTime(curve, t0, Math.max(0.02, len))
      src.connect(g).connect(dest)
      src.start(t0, opts.from, len)
      sources.push(src)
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

/** Offline render of the full scene → AudioBuffer. */
export async function renderMix(pack: Pack, project: Project | null, takes: Take[], opts: Partial<MixOptions> = {}) {
  const sr = 48000
  const dur = Math.max(1, pack.duration)
  const off = new OfflineAudioContext(2, Math.ceil(dur * sr), sr)
  const master = masterChain(off, project?.masterDb ?? 0)
  await scheduleMix(off, master, pack, project, takes, { from: 0, useTakes: true, ...opts }, 0)
  const out = await off.startRendering()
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

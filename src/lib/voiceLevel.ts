/**
 * Voice priority: every take is levelled at mix time against what is actually playing under it,
 * so a recorded line is never buried by the pack's music & effects.
 *
 *   target = max(original actor's loudness, ducked background + SNR_DB), capped at MAX_DBFS
 *   if the background is so loud that the cap is hit, the music dips further for that line only.
 *
 * Runs inside scheduleMix, so preview and export are identical. The user's own clip volume
 * (LineEdit.gainDb) is an offset on top of this automatic level.
 */
import type { Project } from './types'
import type { ClipPlan } from './mixer'

export const SNR_DB = 14 // voice over ducked background, in dB (broadcast dialogue sits ~10–20 dB above M&E)
const MAX_DBFS = -14 // loudest a take's speech is pushed (gated RMS)
const MIN_DBFS = -30
const MAX_EXTRA_DUCK = 12
const SILENT_DBFS = -55 // a take quieter than this is treated as a failed recording: never boosted

const cache = new WeakMap<AudioBuffer, Map<string, number>>()
const db = (x: number) => 20 * Math.log10(Math.max(1e-9, x))

function monoRange(b: AudioBuffer, from: number, to: number) {
  const sr = b.sampleRate
  const a = Math.max(0, Math.floor(from * sr))
  const z = Math.min(b.length, Math.max(a, Math.floor(to * sr)))
  const out = new Float32Array(z - a)
  for (let c = 0; c < b.numberOfChannels; c++) {
    const d = b.getChannelData(c)
    for (let i = a; i < z; i++) out[i - a] += d[i] / b.numberOfChannels
  }
  return out
}

/** Gated speech loudness (dBFS): RMS of the 20 ms frames that carry the speech. */
export function speechLoudness(b: AudioBuffer, from = 0, to = b.duration) {
  const key = `s${from.toFixed(3)}:${to.toFixed(3)}`
  let m = cache.get(b)
  if (!m) cache.set(b, (m = new Map()))
  const hit = m.get(key)
  if (hit !== undefined) return hit
  const x = monoRange(b, from, to)
  const hop = Math.max(1, Math.floor(b.sampleRate * 0.02))
  const frames: number[] = []
  for (let i = 0; i + hop <= x.length; i += hop) {
    let s = 0
    for (let j = 0; j < hop; j++) s += x[i + j] * x[i + j]
    frames.push(s / hop)
  }
  // gate relative to the 95th-percentile frame, so a click or plosive can't skew the measurement
  const sorted = [...frames].sort((p, q) => p - q)
  const ref = Math.max(1e-12, sorted[Math.floor(sorted.length * 0.95)] ?? 0)
  const on = frames.filter((f) => f > ref * 0.01 && f <= ref * 4) // within -20 / +6 dB of the reference
  const v = db(Math.sqrt(on.reduce((a, f) => a + f, 0) / Math.max(1, on.length)))
  m.set(key, v)
  return v
}

/** Background loudness (dBFS) over a span, high-passed at ~200 Hz: what competes with speech. */
export function backgroundLoudness(b: AudioBuffer, from: number, to: number) {
  const key = `b${from.toFixed(3)}:${to.toFixed(3)}`
  let m = cache.get(b)
  if (!m) cache.set(b, (m = new Map()))
  const hit = m.get(key)
  if (hit !== undefined) return hit
  const x = monoRange(b, from, to)
  const a = Math.exp((-2 * Math.PI * 200) / b.sampleRate)
  let prevX = 0
  let prevY = 0
  let s = 0
  for (let i = 0; i < x.length; i++) {
    const y = a * (prevY + x[i] - prevX)
    prevX = x[i]
    prevY = y
    s += y * y
  }
  const v = x.length ? db(Math.sqrt(s / x.length)) : -120
  m.set(key, v)
  return v
}

export interface VoiceLevel {
  autoDb: number // gain added to the take before the user's own gainDb
  extraDuckDb: number // additional music dip for this clip's span
}

export function autoVoiceEnabled(project: Project | null) {
  return project?.voiceLevel !== 'off'
}

/** Compute automatic levels for every take clip in a plan. */
export function planVoiceLevels(
  project: Project | null,
  clips: ClipPlan[],
  buffers: (AudioBuffer | null)[],
  originals: Map<string, AudioBuffer | null>,
  backing: AudioBuffer | null,
  backingGainDb: number,
  duckDb: number,
): Map<number, VoiceLevel> {
  const out = new Map<number, VoiceLevel>()
  if (!autoVoiceEnabled(project)) return out
  clips.forEach((c, i) => {
    const b = buffers[i]
    if (c.kind !== 'take' || !b) return
    const take = speechLoudness(b, c.bufOffset, c.bufOffset + c.length)
    if (take < SILENT_DBFS) return out.set(i, { autoDb: 0, extraDuckDb: 0 })
    const orig = originals.get(c.lineId)
    const origL = orig ? speechLoudness(orig) : -Infinity
    const bg = backing ? backgroundLoudness(backing, c.sceneStart, c.sceneStart + c.length) + backingGainDb - Math.abs(duckDb) : -Infinity
    const wanted = Math.max(origL, bg + SNR_DB, MIN_DBFS)
    const target = Math.min(MAX_DBFS, wanted)
    const extraDuckDb = Math.max(0, Math.min(MAX_EXTRA_DUCK, wanted - target))
    out.set(i, { autoDb: Math.max(-18, Math.min(30, target - take)), extraDuckDb })
  })
  return out
}

/** Dialogue chain for recorded takes: rumble cut, gentle presence, zero-latency soft clip. All zero added delay. */
export function voiceBus(ctx: BaseAudioContext, dest: AudioNode) {
  const hp = ctx.createBiquadFilter()
  hp.type = 'highpass'
  hp.frequency.value = 90
  hp.Q.value = 0.7
  const pres = ctx.createBiquadFilter()
  pres.type = 'peaking'
  pres.frequency.value = 3200
  pres.Q.value = 0.8
  pres.gain.value = 2.5
  // No DynamicsCompressor here: Chrome's has a fixed ~6 ms lookahead delay, which would put takes
  // behind the picture. Levels are set by planVoiceLevels; the zero-latency soft clip catches peaks.
  // instant soft clip for transients the compressor is too slow for (plosives, mic bumps):
  // linear up to -6 dBFS, rounds off towards -1 dBFS, so a click can't force the whole mix down
  const clip = ctx.createWaveShaper()
  const n = 4096
  const curve = new Float32Array(n)
  const knee = 0.5
  const ceil = 0.89
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1)) * 4 - 2 // input range ±2 (headroom for boosted peaks)
    const ax = Math.abs(x)
    const y = ax <= knee ? ax : knee + (ceil - knee) * Math.tanh((ax - knee) / (ceil - knee))
    curve[i] = Math.sign(x) * y
  }
  clip.curve = curve
  clip.oversample = 'none' // 2x/4x oversampling adds ~192 samples of latency in Chrome; clipping is rare and brief here
  const pre = ctx.createGain()
  pre.gain.value = 0.5 // map ±2 into the shaper's ±1 input range
  const post = ctx.createGain()
  post.gain.value = 1
  hp.connect(pres).connect(pre).connect(clip).connect(post).connect(dest)
  return hp
}

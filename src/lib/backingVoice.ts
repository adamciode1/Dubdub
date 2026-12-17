/**
 * Some packs ship a "_backing_track" that still contains the original dialogue (it's meant to be music + FX
 * only). Then the original actor talks over every take. We find each line's original audio inside the
 * backing (sample-accurate cross-correlation) and, at mix time, play that line polarity-inverted at the
 * fitted lag and gain, so it cancels out of the backing. Same graph for preview and export.
 */
import { bufferFor, mono } from './audio'
import { kvGet, kvSet } from './db'
import { fft, nextPow2 } from './dsp'
import type { Pack } from './types'

export interface VoiceFit {
  /** seconds relative to line.start where the line's audio sits in the backing */
  lag: number
  /** linear gain of the line inside the backing */
  gain: number
  /** normalized correlation 0..1 */
  corr: number
}
export type VoiceMap = Record<string, VoiceFit>

const VERSION = 1
const mem = new Map<string, Promise<VoiceMap>>()

/** Lines whose original voice is baked into the backing track (empty for well-made packs). */
export function backingVoices(pack: Pack): Promise<VoiceMap> {
  if (!pack.backingKey) return Promise.resolve({})
  let p = mem.get(pack.id)
  if (!p) {
    p = (async () => {
      const key = `bv:${pack.id}`
      const cached = await kvGet<{ v: number; map: VoiceMap }>(key).catch(() => null)
      if (cached?.v === VERSION) return cached.map
      const map = await detect(pack)
      await kvSet(key, { v: VERSION, map }).catch(() => {})
      return map
    })()
    p.catch(() => mem.delete(pack.id))
    mem.set(pack.id, p)
  }
  return p
}

function decimate(x: Float32Array, f: number) {
  const out = new Float32Array(Math.floor(x.length / f))
  for (let i = 0; i < out.length; i++) {
    let s = 0
    for (let j = 0; j < f; j++) s += x[i * f + j]
    out[i] = s / f
  }
  return out
}

/** Best normalized match of `needle` inside `hay` (all offsets k where needle fits). */
function bestMatch(hay: Float32Array, needle: Float32Array) {
  const n = nextPow2(hay.length + needle.length)
  const ar = new Float64Array(n)
  const ai = new Float64Array(n)
  const br = new Float64Array(n)
  const bi = new Float64Array(n)
  hay.forEach((v, i) => (ar[i] = v))
  needle.forEach((v, i) => (br[i] = v))
  fft(ar, ai)
  fft(br, bi)
  for (let k = 0; k < n; k++) {
    const r = ar[k] * br[k] + ai[k] * bi[k]
    const i = ai[k] * br[k] - ar[k] * bi[k]
    ar[k] = r
    ai[k] = i
  }
  fft(ar, ai, true)
  let ne = 0
  for (const v of needle) ne += v * v
  const pre = new Float64Array(hay.length + 1)
  for (let i = 0; i < hay.length; i++) pre[i + 1] = pre[i] + hay[i] * hay[i]
  let best = 0
  let bestK = 0
  for (let k = 0; k + needle.length <= hay.length; k++) {
    const he = pre[k + needle.length] - pre[k]
    const c = ar[k] / Math.sqrt(ne * he + 1e-12)
    if (c > best) {
      best = c
      bestK = k
    }
  }
  return { k: bestK, corr: best }
}

async function detect(pack: Pack): Promise<VoiceMap> {
  const backing = await bufferFor(pack.backingKey!).catch(() => null)
  if (!backing) return {}
  const sr = backing.sampleRate
  const bm = mono(backing)
  const map: VoiceMap = {}
  const SEARCH = 0.3
  const D = 4
  for (const line of pack.lines) {
    if (!line.audioKey) continue
    const lb = await bufferFor(line.audioKey).catch(() => null)
    if (!lb || lb.sampleRate !== sr) continue
    const lm = mono(lb)
    const a = Math.max(0, Math.floor((line.start - SEARCH) * sr))
    const z = Math.min(bm.length, Math.ceil((line.start + lb.duration + SEARCH) * sr))
    if (z - a < lm.length) continue
    const seg = bm.subarray(a, z)
    // coarse at sr/4, then refine to the sample
    const coarse = bestMatch(decimate(seg, D), decimate(lm, D))
    if (coarse.corr < 0.5) continue
    let best = { k: 0, corr: 0, dot: 0 }
    let ne = 0
    for (const v of lm) ne += v * v
    for (let k = Math.max(0, coarse.k * D - 2 * D); k <= coarse.k * D + 2 * D && k + lm.length <= seg.length; k++) {
      let dot = 0
      let he = 0
      for (let i = 0; i < lm.length; i++) {
        const h = seg[k + i]
        dot += h * lm[i]
        he += h * h
      }
      const c = dot / Math.sqrt(ne * he + 1e-12)
      if (c > best.corr) best = { k, corr: c, dot }
    }
    // 0.7 ⇒ removing it takes ≥ 3 dB off the backing there; real baked-in dialogue scores 0.9+
    if (best.corr < 0.7 || ne < 1e-6) continue
    map[line.id] = { lag: (a + best.k) / sr - line.start, gain: best.dot / ne, corr: +best.corr.toFixed(3) }
    await new Promise((r) => setTimeout(r, 0))
  }
  return map
}

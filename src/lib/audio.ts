import { getFile } from './db'
import { toWav } from './media'

let ctx: AudioContext | null = null
export function getCtx() {
  if (!ctx) ctx = new AudioContext({ latencyHint: 'interactive' })
  if (ctx.state === 'suspended') ctx.resume().catch(() => {})
  return ctx
}

const cache = new Map<string, Promise<AudioBuffer>>()

export async function decodeBlob(blob: Blob, nameHint = 'a.ogg'): Promise<AudioBuffer> {
  const buf = await blob.arrayBuffer()
  try {
    return await getCtx().decodeAudioData(buf.slice(0))
  } catch {
    const ext = nameHint.split('.').pop() || 'ogg'
    const wav = await toWav(new Uint8Array(buf), ext)
    return await getCtx().decodeAudioData(await wav.arrayBuffer())
  }
}

/** Decode a stored file by key, cached. */
export function bufferFor(key: string): Promise<AudioBuffer> {
  let p = cache.get(key)
  if (!p) {
    p = (async () => {
      const b = await getFile(key)
      if (!b) throw new Error('missing audio ' + key)
      return decodeBlob(b, key)
    })()
    p.catch(() => cache.delete(key))
    cache.set(key, p)
    if (cache.size > 400) cache.delete(cache.keys().next().value!)
  }
  return p
}
export const forgetBuffer = (key: string) => cache.delete(key)

export function mono(b: AudioBuffer): Float32Array {
  if (b.numberOfChannels === 1) return b.getChannelData(0)
  const out = new Float32Array(b.length)
  for (let c = 0; c < b.numberOfChannels; c++) {
    const d = b.getChannelData(c)
    for (let i = 0; i < d.length; i++) out[i] += d[i] / b.numberOfChannels
  }
  return out
}

/** min/max peaks for waveform drawing over [start,end) seconds. */
export function peaks(b: AudioBuffer, buckets: number, start = 0, end = b.duration): Float32Array {
  const d = mono(b)
  const sr = b.sampleRate
  const s0 = Math.max(0, Math.floor(start * sr))
  const s1 = Math.min(d.length, Math.floor(end * sr))
  const out = new Float32Array(buckets * 2)
  const per = (s1 - s0) / buckets
  for (let i = 0; i < buckets; i++) {
    let mn = 0
    let mx = 0
    const a = Math.floor(s0 + i * per)
    const z = Math.min(s1, Math.floor(s0 + (i + 1) * per))
    for (let j = a; j < z; j++) {
      const v = d[j]
      if (v < mn) mn = v
      if (v > mx) mx = v
    }
    out[i * 2] = mn
    out[i * 2 + 1] = mx
  }
  return out
}

/** RMS envelope at hop seconds. */
export function envelope(b: AudioBuffer, hop = 0.01): Float32Array {
  const d = mono(b)
  const n = Math.max(1, Math.floor(b.duration / hop))
  const per = Math.floor(b.sampleRate * hop)
  const out = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    let s = 0
    const a = i * per
    for (let j = 0; j < per && a + j < d.length; j++) s += d[a + j] * d[a + j]
    out[i] = Math.sqrt(s / per)
  }
  return out
}

/** First/last voiced point (seconds) using an adaptive threshold. */
export function voicedSpan(b: AudioBuffer): [number, number] {
  const e = envelope(b, 0.01)
  let mx = 0
  for (const v of e) mx = Math.max(mx, v)
  const th = mx * 0.12
  let a = 0
  let z = e.length - 1
  while (a < e.length && e[a] < th) a++
  while (z > a && e[z] < th) z--
  return [a * 0.01, (z + 1) * 0.01]
}

/** Voiced segments for rhythmo band / speech detection. */
export function voicedSegments(b: AudioBuffer, minGap = 0.18, minLen = 0.08): [number, number][] {
  const hop = 0.01
  const e = envelope(b, hop)
  let mx = 0
  for (const v of e) mx = Math.max(mx, v)
  const th = mx * 0.1
  const segs: [number, number][] = []
  let start = -1
  for (let i = 0; i <= e.length; i++) {
    const on = i < e.length && e[i] >= th
    if (on && start < 0) start = i
    if (!on && start >= 0) {
      segs.push([start * hop, i * hop])
      start = -1
    }
  }
  const merged: [number, number][] = []
  for (const s of segs) {
    const last = merged[merged.length - 1]
    if (last && s[0] - last[1] < minGap) last[1] = s[1]
    else merged.push([...s])
  }
  return merged.filter((s) => s[1] - s[0] >= minLen)
}

function normalize(e: Float32Array) {
  let mean = 0
  for (const v of e) mean += v
  mean /= e.length || 1
  let sd = 0
  for (const v of e) sd += (v - mean) ** 2
  sd = Math.sqrt(sd / (e.length || 1)) || 1
  return Float32Array.from(e, (v) => (v - mean) / sd)
}

/**
 * Cross-correlate two envelopes. Returns lag (seconds) to ADD to `take` to line it up with `orig`
 * (positive = take is early and should move later) and the normalized correlation at that lag.
 */
/**
 * Log-energy envelope with outliers capped: a plosive, click or mic bump becomes one loud frame
 * instead of dominating the correlation (linear RMS envelopes let a 2 ms click outweigh a sentence).
 */
function robustEnvelope(b: AudioBuffer, hop: number) {
  const e = envelope(b, hop)
  const lg = Float32Array.from(e, (v) => 20 * Math.log10(v + 1e-6))
  const sorted = [...lg].sort((p, q) => p - q)
  const top = sorted[Math.floor(sorted.length * 0.95)] ?? 0
  const floor = top - 45
  for (let i = 0; i < lg.length; i++) lg[i] = Math.min(top, Math.max(floor, lg[i]))
  return lg
}

export function bestLag(orig: AudioBuffer, take: AudioBuffer, maxLag = 1.0, hop = 0.01) {
  const a = normalize(robustEnvelope(orig, hop))
  const b = normalize(robustEnvelope(take, hop))
  const L = Math.round(maxLag / hop)
  let best = -Infinity
  let bestK = 0
  let zero = 0
  for (let k = -L; k <= L; k++) {
    let s = 0
    let n = 0
    for (let i = 0; i < a.length; i++) {
      const j = i - k
      if (j < 0 || j >= b.length) continue
      s += a[i] * b[j]
      n++
    }
    const c = n > 10 ? s / a.length : -Infinity
    if (k === 0) zero = c
    if (c > best) {
      best = c
      bestK = k
    }
  }
  return { lag: bestK * hop, corr: Math.max(-1, Math.min(1, best)), corrAtZero: zero }
}

/** A friendly 0–100 "match" hint and early/late readout. */
export function matchScore(orig: AudioBuffer, take: AudioBuffer, takeOffset = 0) {
  const { lag, corr } = bestLag(orig, take)
  const effLag = lag - takeOffset
  const [oa, oz] = voicedSpan(orig)
  const [ta, tz] = voicedSpan(take)
  const durSim = Math.max(0, 1 - Math.abs(oz - oa - (tz - ta)) / Math.max(0.3, oz - oa))
  const timing = Math.exp(-Math.abs(effLag) / 0.25)
  const shape = Math.max(0, corr)
  const score = Math.round(100 * (0.45 * shape + 0.3 * timing + 0.25 * durSim))
  return { score: Math.max(0, Math.min(100, score)), lagMs: Math.round(effLag * 1000) }
}

/** Encode mono/stereo float data to a 16-bit PCM WAV blob. */
export function encodeWav(channels: Float32Array[], sampleRate: number): Blob {
  const nCh = channels.length
  const len = channels[0].length
  const buf = new ArrayBuffer(44 + len * nCh * 2)
  const v = new DataView(buf)
  const w = (o: number, s: string) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)))
  w(0, 'RIFF')
  v.setUint32(4, 36 + len * nCh * 2, true)
  w(8, 'WAVE')
  w(12, 'fmt ')
  v.setUint32(16, 16, true)
  v.setUint16(20, 1, true)
  v.setUint16(22, nCh, true)
  v.setUint32(24, sampleRate, true)
  v.setUint32(28, sampleRate * nCh * 2, true)
  v.setUint16(32, nCh * 2, true)
  v.setUint16(34, 16, true)
  w(36, 'data')
  v.setUint32(40, len * nCh * 2, true)
  let o = 44
  for (let i = 0; i < len; i++)
    for (let c = 0; c < nCh; c++) {
      const s = Math.max(-1, Math.min(1, channels[c][i]))
      v.setInt16(o, s < 0 ? s * 0x8000 : s * 0x7fff, true)
      o += 2
    }
  return new Blob([buf], { type: 'audio/wav' })
}

export const bufferToWav = (b: AudioBuffer) =>
  encodeWav(Array.from({ length: b.numberOfChannels }, (_, i) => b.getChannelData(i)), b.sampleRate)

/** ADR beep (1 kHz, 1 frame-ish). */
export function beep(c: BaseAudioContext, dest: AudioNode, when: number, freq = 1000, dur = 0.08, gain = 0.25) {
  const o = c.createOscillator()
  const g = c.createGain()
  o.frequency.value = freq
  g.gain.setValueAtTime(0, when)
  g.gain.linearRampToValueAtTime(gain, when + 0.004)
  g.gain.setValueAtTime(gain, when + dur - 0.004)
  g.gain.linearRampToValueAtTime(0, when + dur)
  o.connect(g).connect(dest)
  o.start(when)
  o.stop(when + dur + 0.01)
}

/** Copy a region of a buffer into a new mono buffer. */
export function sliceBuffer(b: AudioBuffer, from: number, to = b.duration): AudioBuffer {
  const sr = b.sampleRate
  const a = Math.max(0, Math.floor(from * sr))
  const z = Math.min(b.length, Math.max(a + 1, Math.floor(to * sr)))
  const out = getCtx().createBuffer(1, z - a, sr)
  out.copyToChannel(mono(b).slice(a, z), 0)
  return out
}

export function bufferFromSamples(samples: Float32Array, sr: number) {
  const b = getCtx().createBuffer(1, Math.max(1, samples.length), sr)
  b.copyToChannel(samples as Float32Array<ArrayBuffer>, 0)
  return b
}

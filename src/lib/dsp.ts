/**
 * Small DSP toolkit: FFT, delay estimation, speech detection and a soft noise gate.
 * Pure functions on Float32Arrays so they run the same on the main thread, in tests and offline.
 */

// ---------- FFT (iterative radix-2, in place) ----------
const tables = new Map<number, { cos: Float64Array; sin: Float64Array; rev: Uint32Array }>()
function table(n: number) {
  let t = tables.get(n)
  if (!t) {
    const cos = new Float64Array(n / 2)
    const sin = new Float64Array(n / 2)
    for (let i = 0; i < n / 2; i++) {
      cos[i] = Math.cos((2 * Math.PI * i) / n)
      sin[i] = Math.sin((2 * Math.PI * i) / n)
    }
    const rev = new Uint32Array(n)
    const bits = Math.log2(n)
    for (let i = 0; i < n; i++) {
      let r = 0
      for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b)
      rev[i] = r
    }
    t = { cos, sin, rev }
    tables.set(n, t)
    if (tables.size > 12) tables.delete(tables.keys().next().value!)
  }
  return t
}

export const nextPow2 = (n: number) => 1 << Math.ceil(Math.log2(Math.max(2, n)))

export function fft(re: Float64Array, im: Float64Array, inverse = false) {
  const n = re.length
  const { cos, sin, rev } = table(n)
  for (let i = 0; i < n; i++) {
    const j = rev[i]
    if (j > i) {
      let t = re[i]
      re[i] = re[j]
      re[j] = t
      t = im[i]
      im[i] = im[j]
      im[j] = t
    }
  }
  const sgn = inverse ? 1 : -1
  for (let size = 2; size <= n; size <<= 1) {
    const half = size >> 1
    const step = n / size
    for (let i = 0; i < n; i += size)
      for (let k = 0; k < half; k++) {
        const wr = cos[k * step]
        const wi = sgn * sin[k * step]
        const a = i + k
        const b = a + half
        const xr = re[b] * wr - im[b] * wi
        const xi = re[b] * wi + im[b] * wr
        re[b] = re[a] - xr
        im[b] = im[a] - xi
        re[a] += xr
        im[a] += xi
      }
  }
  if (inverse)
    for (let i = 0; i < n; i++) {
      re[i] /= n
      im[i] /= n
    }
}

/**
 * Delay (in samples, 0..maxLag) at which `x` best explains `y` (y[i] ≈ h·x[i-d]), using a
 * PHAT-weighted cross-correlation, plus the peak's prominence (peak / median, ≥ ~6 is a real echo).
 */
export function estimateDelay(x: Float32Array, y: Float32Array, maxLag: number, minLag = 0) {
  const len = Math.min(x.length, y.length)
  const n = nextPow2(len + maxLag + 1)
  const xr = new Float64Array(n)
  const xi = new Float64Array(n)
  const yr = new Float64Array(n)
  const yi = new Float64Array(n)
  for (let i = 0; i < len; i++) {
    xr[i] = x[i]
    yr[i] = y[i]
  }
  fft(xr, xi)
  fft(yr, yi)
  for (let k = 0; k < n; k++) {
    // Y · conj(X), weighted by |.|^-0.8 (partial PHAT: sharp peak, robust to coloured spectra)
    const r = yr[k] * xr[k] + yi[k] * xi[k]
    const i = yi[k] * xr[k] - yr[k] * xi[k]
    const m = Math.pow(r * r + i * i, 0.4) + 1e-12
    xr[k] = r / m
    xi[k] = i / m
  }
  fft(xr, xi, true)
  let best = -Infinity
  let bestK = minLag
  const vals: number[] = []
  for (let k = Math.max(0, minLag); k <= maxLag && k < n; k++) {
    const v = xr[k]
    vals.push(Math.abs(v))
    if (v > best) {
      best = v
      bestK = k
    }
  }
  vals.sort((a, b) => a - b)
  const med = vals[vals.length >> 1] || 1e-12
  return { delay: bestK, prominence: best / med }
}

// ---------- level helpers ----------
export const rms = (x: Float32Array, a = 0, z = x.length) => {
  let s = 0
  a = Math.max(0, a)
  z = Math.min(x.length, z)
  for (let i = a; i < z; i++) s += x[i] * x[i]
  return Math.sqrt(s / Math.max(1, z - a))
}
export const toDb = (v: number) => 20 * Math.log10(Math.max(1e-9, v))

/** One-pole high-pass + gentle low-pass, so rumble and hiss don't look like speech. */
function speechBand(x: Float32Array, sr: number) {
  const out = new Float32Array(x.length)
  const hp = Math.exp((-2 * Math.PI * 110) / sr)
  const lp = 1 - Math.exp((-2 * Math.PI * 7000) / sr)
  let px = 0
  let hy = 0
  let ly = 0
  for (let i = 0; i < x.length; i++) {
    hy = hp * (hy + x[i] - px)
    px = x[i]
    ly += lp * (hy - ly)
    out[i] = ly
  }
  return out
}

/** Frame energies (dB) of the speech band, 20 ms frames every 10 ms. */
export function frameDb(x: Float32Array, sr: number, hopS = 0.01) {
  const b = speechBand(x, sr)
  const hop = Math.max(1, Math.round(sr * hopS))
  const win = hop * 2
  const n = Math.max(0, Math.floor((b.length - win) / hop) + 1)
  const out = new Float32Array(n)
  for (let f = 0; f < n; f++) {
    let s = 0
    const a = f * hop
    for (let j = 0; j < win; j++) s += b[a + j] * b[a + j]
    out[f] = 10 * Math.log10(s / win + 1e-12)
  }
  return out
}

export interface VoiceOpts {
  /** Known noise floor (dB, same scale as frameDb). Estimated from the quietest frames when absent. */
  floorDb?: number
  /** dB above the floor a frame needs to count as speech. */
  margin?: number
  /** Merge speech separated by gaps shorter than this (s). */
  minGap?: number
  /** Drop blips shorter than this (s). */
  minLen?: number
}

/**
 * Speech segments [start, end] in seconds. Floor-relative with hysteresis, so a quiet take in a quiet room
 * and a loud take over a noisy room are both cut at the voice, not at "12% of the loudest frame".
 */
export function voiceSegments(x: Float32Array, sr: number, o: VoiceOpts = {}): [number, number][] {
  const hop = 0.01
  const e = frameDb(x, sr, hop)
  if (!e.length) return []
  const sorted = Float32Array.from(e).sort()
  const peak = sorted[Math.floor(sorted.length * 0.98)]
  const own = sorted[Math.floor(sorted.length * 0.1)] // the quietest part of this very recording
  const margin = o.margin ?? 9
  // no dynamics at all (noise, hum, silence): nothing was said
  if (peak < own + margin) return []
  const floor = o.floorDb ?? own
  // Never call the bottom of a wide dynamic range "speech": stay within 38 dB of the loud part.
  // A pre-roll floor polluted by scene bleed can sit close to the voice: always accept the top 12 dB,
  // but never anything within 6 dB of the recording's own quiet parts.
  const on = Math.max(Math.min(floor + margin, peak - 12), peak - 38, own + 6)
  const off = on - 4
  if (peak < on) return []
  const segs: [number, number][] = []
  let start = -1
  for (let i = 0; i <= e.length; i++) {
    const v = i < e.length ? e[i] : -Infinity
    if (start < 0 && v >= on) {
      // walk back to where the onset rises out of the floor
      let a = i
      while (a > 0 && e[a - 1] >= off) a--
      start = a
    } else if (start >= 0 && v < off) {
      segs.push([start * hop, i * hop + 0.02])
      start = -1
    }
  }
  const minGap = o.minGap ?? 0.25
  const minLen = o.minLen ?? 0.06
  const merged: [number, number][] = []
  for (const s of segs) {
    const last = merged[merged.length - 1]
    if (last && s[0] - last[1] < minGap) last[1] = s[1]
    else merged.push([s[0], s[1]])
  }
  return merged.filter((s) => s[1] - s[0] >= minLen)
}

/** First and last speech (seconds), or null if nothing was said. */
export function voiceSpan(x: Float32Array, sr: number, o: VoiceOpts = {}): [number, number] | null {
  const s = voiceSegments(x, sr, o)
  return s.length ? [s[0][0], s[s.length - 1][1]] : null
}

/**
 * Soft downward expander: leaves speech untouched and lowers everything between phrases by `rangeDb`,
 * with smooth attack/release so word edges are never clicked off. Returns a new array.
 */
export function gate(x: Float32Array, sr: number, segs: [number, number][], rangeDb = 20, padS = 0.08) {
  const out = new Float32Array(x.length)
  const floorG = Math.pow(10, -rangeDb / 20)
  const target = new Float32Array(x.length).fill(floorG)
  for (const [a, z] of segs) {
    const i0 = Math.max(0, Math.floor((a - padS) * sr))
    const i1 = Math.min(x.length, Math.ceil((z + padS * 1.5) * sr))
    target.fill(1, i0, i1)
  }
  const att = 1 - Math.exp(-1 / (0.005 * sr))
  const rel = 1 - Math.exp(-1 / (0.06 * sr))
  // run the smoother both ways so the gain opens *before* the onset (zero-phase)
  const g = new Float32Array(x.length)
  let s = target[0]
  for (let i = 0; i < x.length; i++) {
    s += (target[i] - s) * (target[i] > s ? att : rel)
    g[i] = s
  }
  s = target[x.length - 1] ?? 1
  for (let i = x.length - 1; i >= 0; i--) {
    s += (target[i] - s) * (target[i] > s ? att : rel)
    out[i] = x[i] * Math.max(g[i], s)
  }
  return out
}

// ---------- dialogue detection in a full scene mix (Pack Maker) ----------

/**
 * Pitch track (Hz per 40 ms step, 0 = unvoiced) of [a, z] seconds, on a 4x-decimated copy.
 * Picks the shortest lag whose correlation is within 15 % of the best one, which avoids octave-down errors.
 */
export function pitchTrack(x: Float32Array, sr: number, a: number, z: number) {
  const D = 4
  const dsr = sr / D
  const i0 = Math.max(0, Math.floor(a * sr))
  const i1 = Math.min(x.length, Math.floor(z * sr))
  const y = new Float32Array(Math.max(0, Math.floor((i1 - i0) / D)))
  for (let i = 0; i < y.length; i++) {
    let s = 0
    for (let j = 0; j < D; j++) s += x[i0 + i * D + j]
    y[i] = s / D
  }
  const frame = Math.round(dsr * 0.04)
  const minL = Math.floor(dsr / 420)
  const maxL = Math.ceil(dsr / 70)
  const out: number[] = []
  const corr = new Float32Array(maxL + 1)
  for (let s = 0; s + frame + maxL < y.length; s += frame) {
    let e0 = 0
    for (let i = 0; i < frame; i++) e0 += y[s + i] * y[s + i]
    if (e0 < 1e-7) {
      out.push(0)
      continue
    }
    let best = 0
    for (let L = minL; L <= maxL; L++) {
      let c = 0
      let e1 = 0
      for (let i = 0; i < frame; i++) {
        c += y[s + i] * y[s + i + L]
        e1 += y[s + i + L] * y[s + i + L]
      }
      corr[L] = c / Math.sqrt(e0 * e1 + 1e-12)
      if (corr[L] > best) best = corr[L]
    }
    let pick = 0
    if (best > 0.6)
      for (let L = minL + 1; L < maxL; L++)
        if (corr[L] >= 0.85 * best && corr[L] >= corr[L - 1] && corr[L] >= corr[L + 1]) {
          pick = L
          break
        }
    out.push(pick ? dsr / pick : 0)
  }
  return out
}

const median = (v: number[]) => {
  const f = v.filter((x) => x > 0).sort((p, q) => p - q)
  return f.length >= 3 ? f[f.length >> 1] : 0
}

/** Median pitch (Hz) of a stretch of speech, or 0 when unvoiced. */
export function medianPitch(x: Float32Array, sr: number, a: number, z: number) {
  return median(pitchTrack(x, sr, a, z))
}

export interface DetectedLine {
  start: number
  end: number
  /** median pitch, used to guess who is talking */
  f0: number
  /** 0 or 1: which of two voices this sounds like (by pitch) */
  voice: number
}

/**
 * Find the spoken lines in a scene's full mix. Speech is loud *and* fluctuates at the syllable rate, which
 * steady music and ambience don't, so a frame counts as speech only if it is above the floor and its
 * neighbourhood swings by several dB. Long stretches are split at their deepest pause, lines never
 * overlap, and the two pitch clusters become Character A / B.
 */
export function detectLines(x: Float32Array, sr: number, o: { minGap?: number; minLen?: number; maxLen?: number } = {}): DetectedLine[] {
  const hop = 0.01
  const e = frameDb(x, sr, hop)
  if (!e.length) return []
  const sorted = Float32Array.from(e).sort()
  const floor = sorted[Math.floor(sorted.length * 0.1)]
  const peak = sorted[Math.floor(sorted.length * 0.99)]
  const on = Math.max(floor + 8, peak - 34)
  // syllabic fluctuation: std-dev of frame energy over ±200 ms
  const W = 20
  const fl = new Float32Array(e.length)
  for (let i = 0; i < e.length; i++) {
    let s = 0
    let s2 = 0
    let n = 0
    for (let j = Math.max(0, i - W); j < Math.min(e.length, i + W + 1); j++) {
      s += e[j]
      s2 += e[j] * e[j]
      n++
    }
    fl[i] = Math.sqrt(Math.max(0, s2 / n - (s / n) ** 2))
  }
  const speech = (i: number) => e[i] >= on && fl[i] >= 3.5
  const raw: [number, number][] = []
  let st = -1
  for (let i = 0; i <= e.length; i++) {
    const v = i < e.length && speech(i)
    if (v && st < 0) st = i
    if (!v && st >= 0) {
      raw.push([st, i])
      st = -1
    }
  }
  const minGap = Math.round((o.minGap ?? 0.35) / hop)
  const merged: [number, number][] = []
  for (const r of raw) {
    const last = merged[merged.length - 1]
    if (last && r[0] - last[1] < minGap) last[1] = r[1]
    else merged.push([r[0], r[1]])
  }
  // extend edges out of the threshold to where the energy meets the floor region (soft onsets / tails)
  const soft = floor + 4
  for (const m of merged) {
    while (m[0] > 0 && e[m[0] - 1] > soft && m[0] - 1 > 0) m[0]--
    while (m[1] < e.length && e[m[1]] > soft) m[1]++
  }
  // split where the voice changes: a dip in energy with clearly different pitch on either side
  const turns: [number, number][] = []
  const smooth = (i: number) => (e[i - 2] + e[i - 1] + e[i] + e[i + 1] + e[i + 2]) / 5
  const splitTurns = (a: number, z: number) => {
    if (z - a < 60) return void turns.push([a, z])
    const track = pitchTrack(x, sr, a * hop, z * hop) // 40 ms steps = 4 frames
    let bestR = 1.25
    let at = -1
    for (let i = a + 25; i < z - 25; i++) {
      const v = smooth(i)
      if (!(v < smooth(i - 3) - 2 && v < smooth(i + 3) - 2)) continue // not a dip
      const k = Math.floor((i - a) / 4)
      const L = median(track.slice(Math.max(0, k - 25), k))
      const R = median(track.slice(k + 1, k + 26))
      if (!L || !R) continue
      const r = Math.max(L, R) / Math.min(L, R)
      if (r > bestR) {
        bestR = r
        at = i
      }
    }
    if (at < 0) return void turns.push([a, z])
    splitTurns(a, at)
    splitTurns(at, z)
  }
  for (const [a, z] of merged) splitTurns(a, z)
  // split long segments at the deepest 50 ms dip (likely a turn change)
  const maxLen = Math.round((o.maxLen ?? 7) / hop)
  const out: [number, number][] = []
  const split = (a: number, z: number) => {
    if (z - a <= maxLen) return void out.push([a, z])
    let best = Infinity
    let at = -1
    for (let i = a + 50; i < z - 50; i++) {
      const v = (e[i - 2] + e[i - 1] + e[i] + e[i + 1] + e[i + 2]) / 5
      if (v < best) {
        best = v
        at = i
      }
    }
    if (at < 0) return void out.push([a, z])
    split(a, at)
    split(at, z)
  }
  for (const [a, z] of turns) split(a, z)
  const minLen = (o.minLen ?? 0.3) / hop
  const lines = out
    .filter(([a, z]) => z - a >= minLen)
    .map(([a, z]) => ({ start: Math.max(0, a * hop - 0.04), end: Math.min(x.length / sr, z * hop + 0.08) }))
  // never overlap: each line ends 20 ms before the next one starts
  for (let i = 0; i < lines.length - 1; i++) if (lines[i].end > lines[i + 1].start - 0.02) lines[i].end = Math.max(lines[i].start + 0.1, lines[i + 1].start - 0.02)
  const res: DetectedLine[] = lines.map((l) => ({ ...l, f0: medianPitch(x, sr, l.start, l.end), voice: 0 }))
  // two voices by pitch: split at the largest gap in sorted f0 if it is clear enough
  const f = res.filter((l) => l.f0 > 0).map((l) => l.f0).sort((p, q) => p - q)
  let cut = Infinity
  let gap = 0
  for (let i = 1; i < f.length; i++)
    if (f[i] - f[i - 1] > gap) {
      gap = f[i] - f[i - 1]
      cut = (f[i] + f[i - 1]) / 2
    }
  if (gap >= Math.max(25, cut * 0.18)) for (const l of res) l.voice = l.f0 > cut ? 1 : 0
  else res.forEach((l, i) => (l.voice = i % 2))
  return res
}

/**
 * Scene-bleed removal for takes recorded on speakers.
 *
 * During a record pass we know exactly what the speakers played (the same mix is rendered offline as a
 * reference). The pre-roll is a free calibration window: the scene plays and the actor is silent, so the
 * echo path (speaker → room → mic, plus the device latencies) can be learned there and subtracted from the
 * whole capture:
 *   1. bulk delay from a PHAT cross-correlation of reference vs mic,
 *   2. a frequency-domain block NLMS filter (overlap-save) trained on the pre-roll, still adapting later only
 *      while the mic is clearly echo-only (no double-talk, so the actor's voice is never learned away),
 *   3. a residual-echo suppressor that removes, per frequency bin, what the linear filter left behind in
 *      the calibration window, scaled to the echo estimate.
 * With headphones the reference doesn't correlate with the mic, the measured bleed is ~0 and nothing is touched.
 */
import { estimateDelay, fft, rms, toDb } from './dsp'

export interface BleedReport {
  applied: boolean
  /** How loud the scene was in the mic, relative to the reference, during the pre-roll (dB). */
  bleedDb: number
  /** Echo reduction achieved on the calibration window (dB). */
  reductionDb: number
  delayMs: number
  /** Noise floor of the cleaned mic in the calibration window (dBFS RMS). */
  floorDb: number
}

const L = 1024 // filter/block length (21 ms at 48 kHz) after bulk-delay alignment
const N = 2 * L
const PRE = 96 // samples of look-back before the bulk delay (non-causal margin)

export function cancelBleed(mic: Float32Array, ref: Float32Array, sr: number, calibEnd: number): { samples: Float32Array; report: BleedReport } {
  const none = (floorDb: number): { samples: Float32Array; report: BleedReport } => ({
    samples: mic,
    report: { applied: false, bleedDb: -120, reductionDb: 0, delayMs: 0, floorDb },
  })
  calibEnd = Math.min(calibEnd, mic.length)
  const calibStart = Math.min(calibEnd, Math.floor(sr * 0.05))
  const floor0 = toDb(rms(mic, calibStart, calibEnd))
  if (calibEnd - calibStart < sr * 0.5) return none(floor0)
  const refCalRms = rms(ref, 0, calibEnd)
  if (refCalRms < 1e-4) return none(floor0) // the scene was silent: nothing could have bled

  // 1. bulk delay (search 0..600 ms)
  const maxLag = Math.floor(sr * 0.6)
  const { delay, prominence } = estimateDelay(ref.subarray(0, calibEnd), mic.subarray(0, calibEnd), maxLag)
  if (prominence < 5) return none(floor0) // no coherent echo: headphones, or the mic didn't hear the scene
  const shift = Math.max(0, delay - PRE)
  const x = new Float32Array(mic.length)
  for (let i = shift; i < mic.length; i++) x[i] = ref[i - shift] ?? 0

  // 2. frequency-domain NLMS (constrained, overlap-save)
  const Wr = new Float64Array(N)
  const Wi = new Float64Array(N)
  const P = new Float64Array(N).fill(0)
  const xr = new Float64Array(N)
  const xi = new Float64Array(N)
  const yr = new Float64Array(N)
  const yi = new Float64Array(N)
  const er = new Float64Array(N)
  const ei = new Float64Array(N)
  const blocks = Math.ceil(mic.length / L)
  const calibBlocks = Math.floor(calibEnd / L)
  const out = new Float32Array(blocks * L)
  const echo = new Float32Array(blocks * L)
  const mu = 0.4
  const runBlock = (b: number, adapt: 'yes' | 'no' | 'auto', write: boolean) => {
    const base = b * L
    for (let i = 0; i < N; i++) {
      const s = base - L + i
      xr[i] = s >= 0 && s < x.length ? x[s] : 0
      xi[i] = 0
    }
    fft(xr, xi)
    for (let k = 0; k < N; k++) {
      yr[k] = xr[k] * Wr[k] - xi[k] * Wi[k]
      yi[k] = xr[k] * Wi[k] + xi[k] * Wr[k]
    }
    fft(yr, yi, true)
    let ed = 0
    let ee = 0
    let ey = 0
    for (let i = 0; i < L; i++) {
      const d = mic[base + i] ?? 0
      const y = yr[L + i]
      const e = d - y
      er[i] = 0
      er[L + i] = e
      ed += d * d
      ee += e * e
      ey += y * y
      if (write) {
        out[base + i] = e
        echo[base + i] = y
      }
    }
    // Outside the calibration window, keep learning only when the filter already explains the mic well
    // (echo-only block). If the actor is talking, the error is large and we freeze.
    const doAdapt = adapt === 'yes' || (adapt === 'auto' && ey > 1e-7 && ee < 0.25 * ed)
    if (!doAdapt) return
    ei.fill(0)
    fft(er, ei)
    let pm = 0
    for (let k = 0; k < N; k++) {
      const p = xr[k] * xr[k] + xi[k] * xi[k]
      P[k] = P[k] ? 0.85 * P[k] + 0.15 * p : p
      pm += P[k]
    }
    const delta = (pm / N) * 0.01 + 1e-10
    for (let k = 0; k < N; k++) {
      const g = mu / (P[k] + delta)
      // conj(X)·E
      const gr = (xr[k] * er[k] + xi[k] * ei[k]) * g
      const gi = (xr[k] * ei[k] - xi[k] * er[k]) * g
      yr[k] = gr
      yi[k] = gi
    }
    fft(yr, yi, true)
    for (let i = L; i < N; i++) {
      yr[i] = 0
      yi[i] = 0
    }
    fft(yr, yi)
    for (let k = 0; k < N; k++) {
      Wr[k] += yr[k]
      Wi[k] += yi[k]
    }
  }
  // Offline luxury: several passes over the calibration window to converge before touching the take.
  for (let pass = 0; pass < 4; pass++) for (let b = 0; b < calibBlocks; b++) runBlock(b, 'yes', false)
  for (let b = 0; b < blocks; b++) runBlock(b, b < calibBlocks ? 'yes' : 'auto', true)

  const cEnd = calibBlocks * L
  const micCal = rms(mic, calibStart, cEnd)
  const errCal = rms(out, calibStart, cEnd)
  const echoCal = rms(echo, calibStart, cEnd)
  const reductionDb = toDb(micCal) - toDb(errCal)
  const bleedDb = toDb(echoCal) - toDb(refCalRms)
  // Nothing worth removing (or the filter didn't converge): leave the take as recorded.
  if (reductionDb < 3 || toDb(echoCal) < -66) return none(floor0)

  // 3. residual echo suppression (STFT 1024 / hop 256, sqrt-Hann analysis + synthesis)
  const F = 1024
  const H = 256
  const win = new Float64Array(F)
  for (let i = 0; i < F; i++) win[i] = Math.sqrt(0.5 - 0.5 * Math.cos((2 * Math.PI * i) / F))
  const frames = Math.max(0, Math.floor((mic.length - F) / H) + 1)
  const bins = F / 2 + 1
  const calibFrames = Math.max(0, Math.floor((cEnd - F) / H) + 1)
  const sE = new Float64Array(bins)
  const sY = new Float64Array(bins)
  const spec = (src: Float32Array, f: number, re: Float64Array, im: Float64Array) => {
    const a = f * H
    for (let i = 0; i < F; i++) {
      re[i] = (src[a + i] ?? 0) * win[i]
      im[i] = 0
    }
    fft(re, im)
  }
  const Er = new Float64Array(F)
  const Ei = new Float64Array(F)
  const Yr = new Float64Array(F)
  const Yi = new Float64Array(F)
  const startF = Math.ceil(calibStart / H)
  for (let f = startF; f < calibFrames; f++) {
    spec(out, f, Er, Ei)
    spec(echo, f, Yr, Yi)
    for (let k = 0; k < bins; k++) {
      sE[k] += Er[k] * Er[k] + Ei[k] * Ei[k]
      sY[k] += Yr[k] * Yr[k] + Yi[k] * Yi[k]
    }
  }
  // per-bin leakage: residual energy per unit of estimated echo (pure echo in the calibration window)
  const leak = new Float64Array(bins)
  for (let k = 0; k < bins; k++) leak[k] = Math.min(4, sE[k] / (sY[k] + 1e-12))
  const clean = new Float32Array(mic.length)
  const gPrev = new Float64Array(bins).fill(1)
  const gMin = 0.1
  for (let f = 0; f < frames; f++) {
    spec(out, f, Er, Ei)
    spec(echo, f, Yr, Yi)
    for (let k = 0; k < bins; k++) {
      const pe = Er[k] * Er[k] + Ei[k] * Ei[k]
      const py = Yr[k] * Yr[k] + Yi[k] * Yi[k]
      let g = 1 - (2 * leak[k] * py) / (pe + 1e-12)
      g = Math.max(gMin, Math.min(1, g))
      // fast to open (protects speech onsets), slower to close (no musical noise)
      g = g > gPrev[k] ? g : 0.5 * gPrev[k] + 0.5 * g
      gPrev[k] = g
      Er[k] *= g
      Ei[k] *= g
      if (k > 0 && k < F / 2) {
        Er[F - k] = Er[k]
        Ei[F - k] = -Ei[k]
      }
    }
    fft(Er, Ei, true)
    const a = f * H
    // sqrt-Hann × sqrt-Hann at 75 % overlap sums to 2
    for (let i = 0; i < F; i++) if (a + i < clean.length) clean[a + i] += Er[i] * win[i] * 0.5
  }
  // The last few ms aren't fully covered by frames: keep the linear-cancelled signal there.
  for (let i = frames * H; i < mic.length; i++) clean[i] = out[i]

  return {
    samples: clean,
    report: {
      applied: true,
      bleedDb,
      reductionDb: toDb(micCal) - toDb(rms(clean, calibStart, cEnd)),
      delayMs: Math.round((delay / sr) * 1000),
      floorDb: toDb(rms(clean, calibStart, cEnd)),
    },
  }
}

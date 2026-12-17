/**
 * Character voices: pitch and formant (vocal-tract size) shifted independently, plus roughness,
 * age tremble and breathiness. Offline, timing-preserving (output sample i = input sample i).
 *
 * Phase-vocoder pitch shift on an STFT (N=2048, hop N/4). Each frame's spectral envelope is
 * estimated by cepstral smoothing; the excitation (spectrum / envelope) is pitch-shifted and the
 * envelope is re-applied warped by the formant ratio. Pitch up + formant up = a convincing
 * female/child voice from a male voice instead of a chipmunk.
 */
import { fft } from './dsp'

export interface VoiceParams {
  pitch: number // semitones, -12..+12
  formant: number // semitones of vocal-tract scaling, -8..+8 (+ = smaller/younger/female)
  rough: number // 0..1 gravel / growl
  tremble: number // 0..1 age wobble (vibrato + tremolo)
  breath: number // 0..1 airy / whispery
}

export const NATURAL: VoiceParams = { pitch: 0, formant: 0, rough: 0, tremble: 0, breath: 0 }

export interface VoicePreset {
  id: string
  label: string
  emoji: string
  hint: string
  v: VoiceParams
}

export const VOICE_PRESETS: VoicePreset[] = [
  { id: 'natural', label: 'My voice', emoji: '🙂', hint: 'No change', v: NATURAL },
  { id: 'woman', label: 'Woman', emoji: '👩', hint: 'Higher pitch, smaller vocal tract', v: { pitch: 5, formant: 2.5, rough: 0, tremble: 0, breath: 0.08 } },
  { id: 'girl', label: 'Girl', emoji: '👧', hint: 'Young, bright', v: { pitch: 8, formant: 4, rough: 0, tremble: 0, breath: 0.05 } },
  { id: 'boy', label: 'Kid', emoji: '👦', hint: 'Young boy', v: { pitch: 6, formant: 3.5, rough: 0, tremble: 0, breath: 0 } },
  { id: 'teen', label: 'Teen', emoji: '🧑', hint: 'A bit younger and lighter', v: { pitch: 2, formant: 1.2, rough: 0, tremble: 0, breath: 0 } },
  { id: 'deep', label: 'Deep man', emoji: '🧔', hint: 'Lower and bigger', v: { pitch: -4, formant: -1.8, rough: 0.1, tremble: 0, breath: 0 } },
  { id: 'tough', label: 'Tough guy', emoji: '😤', hint: 'Low and gravelly', v: { pitch: -3, formant: -1.2, rough: 0.55, tremble: 0, breath: 0 } },
  { id: 'oldman', label: 'Old man', emoji: '👴', hint: 'Shaky, airy, a little lower', v: { pitch: -1.5, formant: -0.5, rough: 0.2, tremble: 0.55, breath: 0.3 } },
  { id: 'oldwoman', label: 'Old woman', emoji: '👵', hint: 'High, shaky, airy', v: { pitch: 4, formant: 2, rough: 0.1, tremble: 0.6, breath: 0.35 } },
  { id: 'giant', label: 'Giant', emoji: '🗿', hint: 'Huge and booming', v: { pitch: -8, formant: -4.5, rough: 0.25, tremble: 0, breath: 0 } },
  { id: 'monster', label: 'Monster', emoji: '👹', hint: 'Low growl', v: { pitch: -6, formant: -3, rough: 0.85, tremble: 0, breath: 0.1 } },
  { id: 'tiny', label: 'Tiny creature', emoji: '🐭', hint: 'Small and squeaky', v: { pitch: 10, formant: 7, rough: 0, tremble: 0, breath: 0 } },
  { id: 'chipmunk', label: 'Chipmunk', emoji: '🐿️', hint: 'Classic sped-up squeak', v: { pitch: 12, formant: 12, rough: 0, tremble: 0, breath: 0 } },
  { id: 'whisper', label: 'Creepy whisper', emoji: '🫢', hint: 'Breathy and sinister', v: { pitch: -1, formant: -0.5, rough: 0.1, tremble: 0.1, breath: 0.85 } },
]

export const isNatural = (v?: VoiceParams | null) =>
  !v || (Math.abs(v.pitch) < 0.01 && Math.abs(v.formant) < 0.01 && v.rough < 0.01 && v.tremble < 0.01 && v.breath < 0.01)

export const voiceKey = (v: VoiceParams) => [v.pitch, v.formant, v.rough, v.tremble, v.breath].map((x) => x.toFixed(2)).join(',')

export function presetFor(v?: VoiceParams | null): VoicePreset | null {
  if (isNatural(v)) return VOICE_PRESETS[0]
  return VOICE_PRESETS.find((p) => voiceKey(p.v) === voiceKey(v!)) ?? null
}

/** Deterministic noise so preview and export are identical. */
function rng(seed: number) {
  let s = seed >>> 0 || 1
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296)
}

/** Process one mono signal. */
export function changeVoice(x: Float32Array, sr: number, v: VoiceParams): Float32Array {
  if (isNatural(v)) return x
  const N = 2048
  const H = N / 4
  const half = N / 2
  const win = new Float64Array(N)
  for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N)
  const pitchR = Math.pow(2, v.pitch / 12)
  const formR = Math.pow(2, v.formant / 12)
  const lifter = Math.max(16, Math.round(sr * 0.0015)) // cepstral cutoff ~ 1.5 ms: envelope, not harmonics
  const rand = rng(1234567)

  // pad so the first/last samples are fully covered by frames
  const pad = N
  const len = x.length
  const inp = new Float64Array(len + 2 * pad)
  for (let i = 0; i < len; i++) inp[pad + i] = x[i]
  const out = new Float64Array(inp.length)
  const norm = new Float64Array(inp.length)

  const lastPhase = new Float64Array(half + 1)
  const sumPhase = new Float64Array(half + 1)
  const re = new Float64Array(N)
  const im = new Float64Array(N)
  const cre = new Float64Array(N)
  const cim = new Float64Array(N)
  const mag = new Float64Array(half + 1)
  const env = new Float64Array(half + 1)
  const trueBin = new Float64Array(half + 1)
  const nMag = new Float64Array(half + 1)
  const nBin = new Float64Array(half + 1)
  const expected = (2 * Math.PI * H) / N

  for (let pos = 0, frame = 0; pos + N <= inp.length; pos += H, frame++) {
    for (let i = 0; i < N; i++) {
      re[i] = inp[pos + i] * win[i]
      im[i] = 0
    }
    fft(re, im)
    // analysis: magnitude + true frequency per bin
    for (let k = 0; k <= half; k++) {
      const m = Math.hypot(re[k], im[k])
      const ph = Math.atan2(im[k], re[k])
      let d = ph - lastPhase[k] - k * expected
      lastPhase[k] = ph
      d -= 2 * Math.PI * Math.round(d / (2 * Math.PI))
      trueBin[k] = k + d / expected
      mag[k] = m
    }
    // spectral envelope by cepstral smoothing
    for (let k = 0; k < N; k++) {
      const kk = k <= half ? k : N - k
      cre[k] = Math.log(mag[kk] + 1e-9)
      cim[k] = 0
    }
    fft(cre, cim, true)
    for (let q = lifter; q <= N - lifter; q++) {
      cre[q] = 0
      cim[q] = 0
    }
    fft(cre, cim)
    for (let k = 0; k <= half; k++) env[k] = Math.exp(cre[k])

    // age tremble: slow pitch wobble per frame
    const t = (pos + N / 2 - pad) / sr
    const wobble = v.tremble ? 1 + 0.018 * v.tremble * Math.sin(2 * Math.PI * 5.3 * t) + 0.006 * v.tremble * Math.sin(2 * Math.PI * 9.1 * t + 1) : 1
    const r = pitchR * wobble

    nMag.fill(0)
    nBin.fill(0)
    for (let k = 0; k <= half; k++) {
      const j = Math.round(k * r)
      if (j > half) break
      const e = mag[k] / (env[k] + 1e-12) // excitation (harmonic fine structure)
      if (e > nMag[j]) {
        nMag[j] = e
        nBin[j] = trueBin[k] * r
      }
    }
    // re-apply envelope warped by the formant ratio, synthesize phases
    for (let j = 0; j <= half; j++) {
      const src = j / formR
      const i0 = Math.floor(src)
      const fr = src - i0
      const ev = i0 + 1 <= half ? env[i0] * (1 - fr) + env[i0 + 1] * fr : i0 <= half ? env[i0] : 0
      let m = nMag[j] * ev
      sumPhase[j] += nBin[j] * expected
      let ph = sumPhase[j]
      if (v.breath) {
        // breathiness: blend in a random-phase (noise-like) component with the same envelope
        const nb = v.breath * 0.9
        const noise = ev * (0.35 + 0.65 * rand()) * nb
        m = m * (1 - nb * 0.6) + noise
        ph += (rand() * 2 - 1) * Math.PI * nb
      }
      re[j] = m * Math.cos(ph)
      im[j] = m * Math.sin(ph)
      if (j > 0 && j < half) {
        re[N - j] = re[j]
        im[N - j] = -im[j]
      }
    }
    im[0] = 0
    im[half] = 0
    fft(re, im, true)
    for (let i = 0; i < N; i++) {
      out[pos + i] += re[i] * win[i]
      norm[pos + i] += win[i] * win[i]
    }
  }

  const y = new Float32Array(len)
  for (let i = 0; i < len; i++) {
    const n = norm[pad + i]
    y[i] = n > 1e-6 ? out[pad + i] / n : 0
  }

  // tremolo (age) + gravel (rough): amplitude creak at ~60–80 Hz plus soft saturation
  if (v.tremble || v.rough) {
    const fry = 62
    let phase = 0
    const jit = rng(98765)
    for (let i = 0; i < len; i++) {
      const t = i / sr
      let g = 1
      if (v.tremble) g *= 1 - 0.12 * v.tremble * (0.5 + 0.5 * Math.sin(2 * Math.PI * 5.3 * t))
      if (v.rough) {
        phase += (2 * Math.PI * fry * (1 + 0.15 * (jit() - 0.5))) / sr
        g *= 1 - 0.55 * v.rough * (0.5 + 0.5 * Math.sin(phase)) ** 3
      }
      let s = y[i] * g
      if (v.rough) {
        const d = 1 + 6 * v.rough
        s = Math.tanh(s * d) / d
      }
      y[i] = s
    }
  }

  // keep the loudness of the original (voice priority re-levels the take anyway)
  let a = 0
  let b = 0
  for (let i = 0; i < len; i++) {
    a += x[i] * x[i]
    b += y[i] * y[i]
  }
  const k = b > 1e-12 ? Math.sqrt(a / b) : 1
  for (let i = 0; i < len; i++) y[i] *= k
  return y
}

const bufCache = new WeakMap<AudioBuffer, Map<string, Promise<AudioBuffer>>>()

/** Voice-changed copy of a buffer (mono), cached per buffer + params. */
export function voicedBuffer(b: AudioBuffer, v: VoiceParams): Promise<AudioBuffer> {
  if (isNatural(v)) return Promise.resolve(b)
  let m = bufCache.get(b)
  if (!m) bufCache.set(b, (m = new Map()))
  const key = voiceKey(v)
  let p = m.get(key)
  if (!p) {
    p = (async () => {
      await new Promise((r) => setTimeout(r, 0)) // let the UI breathe before heavy work
      const mono = new Float32Array(b.length)
      for (let c = 0; c < b.numberOfChannels; c++) {
        const d = b.getChannelData(c)
        for (let i = 0; i < d.length; i++) mono[i] += d[i] / b.numberOfChannels
      }
      const y = changeVoice(mono, b.sampleRate, v)
      const out = new AudioBuffer({ length: b.length, sampleRate: b.sampleRate, numberOfChannels: 1 })
      out.copyToChannel(y as Float32Array<ArrayBuffer>, 0)
      return out
    })()
    m.set(key, p)
    if (m.size > 12) m.delete(m.keys().next().value!)
  }
  return p
}

/**
 * Sample-accurate microphone capture on the AudioContext clock (AudioWorklet),
 * so a take can be placed exactly against the scene instead of guessing MediaRecorder latency.
 */
import { getCtx } from './audio'

const WORKLET = `
class Cap extends AudioWorkletProcessor {
  constructor(){ super(); this.buf = new Float32Array(2048); this.n = 0; this.start = 0; }
  process(inputs){
    const ch = inputs[0] && inputs[0][0];
    if (!ch) return true;
    if (this.n === 0) this.start = currentFrame;
    this.buf.set(ch, this.n); this.n += ch.length;
    if (this.n >= 2048) { this.port.postMessage({ f: this.start, d: this.buf.slice(0, this.n) }); this.n = 0; }
    return true;
  }
}
registerProcessor('dub-capture', Cap);
`

export interface MicSettings {
  deviceId?: string
  echoCancellation: boolean
  noiseSuppression: boolean
  autoGainControl: boolean
  inputGain: number
}

export const defaultMic: MicSettings = { echoCancellation: false, noiseSuppression: true, autoGainControl: false, inputGain: 1 }

let workletLoaded: Promise<void> | null = null

export class Mic {
  stream: MediaStream | null = null
  private node: AudioWorkletNode | null = null
  private src: MediaStreamAudioSourceNode | null = null
  private gain: GainNode | null = null
  private chunks: { f: number; d: Float32Array }[] = []
  private capturing = false
  level = 0
  settingsKey = ''
  /** Input latency reported by the browser for this mic (seconds), compensated on every take. */
  get inputLatency() {
    const l = (this.stream?.getAudioTracks()[0]?.getSettings() as { latency?: number } | undefined)?.latency
    return typeof l === 'number' && isFinite(l) && l >= 0 && l < 0.5 ? l : 0
  }

  async open(s: MicSettings) {
    const key = JSON.stringify(s)
    if (this.stream && this.settingsKey === key && this.stream.active) return
    this.close()
    const ctx = getCtx()
    if (!workletLoaded) {
      const url = URL.createObjectURL(new Blob([WORKLET], { type: 'text/javascript' }))
      workletLoaded = ctx.audioWorklet.addModule(url)
    }
    await workletLoaded
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        deviceId: s.deviceId ? { exact: s.deviceId } : undefined,
        echoCancellation: s.echoCancellation,
        noiseSuppression: s.noiseSuppression,
        autoGainControl: s.autoGainControl,
        channelCount: 1,
      },
    })
    this.settingsKey = key
    this.src = ctx.createMediaStreamSource(this.stream)
    this.gain = ctx.createGain()
    this.gain.gain.value = s.inputGain
    this.node = new AudioWorkletNode(ctx, 'dub-capture', { numberOfInputs: 1, numberOfOutputs: 1, channelCount: 1 })
    this.node.port.onmessage = (e) => {
      const { f, d } = e.data as { f: number; d: Float32Array }
      let pk = 0
      for (let i = 0; i < d.length; i += 4) pk = Math.max(pk, Math.abs(d[i]))
      this.level = Math.max(pk, this.level * 0.85)
      if (this.capturing) this.chunks.push({ f, d })
    }
    const sink = ctx.createGain()
    sink.gain.value = 0
    this.src.connect(this.gain).connect(this.node).connect(sink).connect(ctx.destination)
  }

  setGain(g: number) {
    if (this.gain) this.gain.gain.value = g
  }

  begin() {
    this.chunks = []
    this.capturing = true
  }

  /** Stop capturing and return samples from ctx time `fromTime` to `toTime` (seconds on the context clock). */
  end(fromTime: number, toTime?: number): Float32Array {
    this.capturing = false
    const sr = getCtx().sampleRate
    const f0 = Math.round(fromTime * sr)
    const lastChunk = this.chunks[this.chunks.length - 1]
    const fEnd = toTime !== undefined ? Math.round(toTime * sr) : lastChunk ? lastChunk.f + lastChunk.d.length : f0
    const out = new Float32Array(Math.max(0, fEnd - f0))
    for (const c of this.chunks) {
      for (let i = 0; i < c.d.length; i++) {
        const idx = c.f + i - f0
        if (idx >= 0 && idx < out.length) out[idx] = c.d[i]
      }
    }
    this.chunks = []
    return out
  }

  close() {
    this.stream?.getTracks().forEach((t) => t.stop())
    this.node?.disconnect()
    this.src?.disconnect()
    this.stream = null
    this.node = null
    this.src = null
  }
}

export const mic = new Mic()

export async function listInputs() {
  try {
    const d = await navigator.mediaDevices.enumerateDevices()
    return d.filter((x) => x.kind === 'audioinput')
  } catch {
    return []
  }
}

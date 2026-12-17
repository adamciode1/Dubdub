/**
 * Transport: plays the scene mix on the AudioContext clock and slaves the <video> to it
 * (audio is master, video is drift-corrected), and runs ADR-style record passes.
 */
import { beep, bufferFor, getCtx } from './audio'
import { backingVoices } from './backingVoice'
import { cancelBleed, type BleedReport } from './bleed'
import { frameDb, rms, toDb } from './dsp'
import { limiterDelay, masterChain, planClips, scheduleMix, type MixOptions } from './mixer'
import { mic } from './recorder'
import type { Pack, PackLine, Project, Take } from './types'
import { dbToGain } from './util'

export interface RecordConfig {
  preroll: number
  postroll: number
  beeps: boolean
  guideInEar: boolean
  latencyMs: number
  loop?: boolean
  /** Silence other voices and lower the backing while the actor speaks (keeps the scene out of the mic). */
  quietOthers?: boolean
  /** Learn the speaker → mic echo on the pre-roll and subtract the scene from the take. */
  removeBleed?: boolean
}

export interface RecordResult {
  samples: Float32Array
  sampleRate: number
  head: number // seconds of audio captured before line.start
  /** Noise floor of the (cleaned) mic while the actor was silent, in dBFS RMS; null if unknown. */
  floorDb: number | null
  /** The same floor measured the way dsp.frameDb measures speech (speech band, 20 ms frames). */
  floorFrameDb: number | null
  bleed: BleedReport | null
}

/** Render exactly what the speakers play during a record pass (mono), sample-aligned with context time t0. */
async function renderReference(pack: Pack, project: Project | null, takes: Take[], opts: MixOptions, sr: number, beeps: number[]) {
  const len = Math.ceil(((opts.to ?? pack.duration) - opts.from + 0.05) * sr)
  const off = new OfflineAudioContext(1, Math.max(1, len), sr)
  const master = masterChain(off, project?.masterDb ?? 0)
  await scheduleMix(off, master, pack, project, takes, opts, 0)
  for (const t of beeps) beep(off, master, t)
  return (await off.startRendering()).getChannelData(0)
}

type Listener = () => void

class Engine {
  video: HTMLVideoElement | null = null
  playing = false
  recording = false
  phase: 'idle' | 'preroll' | 'line' | 'post' = 'idle'
  private pos = 0
  private from = 0
  private to = Infinity
  private t0 = 0
  private sources: AudioScheduledSourceNode[] = []
  private master: GainNode | null = null
  private token = 0
  private raf = 0
  private listeners = new Set<Listener>()
  private endResolve: (() => void) | null = null
  private videoOffset = 0 // scene time → video time (videos always start at 0 here)
  masterDb = 0
  private limDelay = 0

  subscribe(l: Listener) {
    this.listeners.add(l)
    return () => void this.listeners.delete(l)
  }
  version = 0
  private emit() {
    this.version++
    this.listeners.forEach((l) => l())
  }

  get time() {
    return this.playing ? this.from + (getCtx().currentTime - this.t0) : this.pos
  }

  private out() {
    const ctx = getCtx()
    if (!this.master) this.master = masterChain(ctx, this.masterDb)
    this.master.gain.value = dbToGain(this.masterDb)
    return this.master
  }

  attachVideo(v: HTMLVideoElement | null) {
    this.video = v
    if (v) {
      v.muted = true
      v.playsInline = true
      try {
        v.currentTime = this.pos
      } catch {
        /* not loaded */
      }
    }
  }

  seek(t: number) {
    const wasPlaying = this.playing
    this.stop()
    this.pos = Math.max(0, t)
    if (this.video && this.video.readyState >= 1) this.video.currentTime = this.pos + this.videoOffset
    this.emit()
    return wasPlaying
  }

  private async seekVideo(t: number) {
    const v = this.video
    if (!v || v.readyState < 1) return
    v.pause()
    if (Math.abs(v.currentTime - t) < 0.01) return
    await new Promise<void>((res) => {
      const done = () => {
        v.removeEventListener('seeked', done)
        res()
      }
      v.addEventListener('seeked', done)
      v.currentTime = t
      setTimeout(done, 1500)
    })
  }

  private stopSources() {
    for (const s of this.sources)
      try {
        s.stop()
      } catch {
        /* already stopped */
      }
    this.sources = []
  }

  stop() {
    this.token++
    if (this.playing) this.pos = Math.min(this.time, this.to === Infinity ? this.time : this.to)
    this.playing = false
    this.phase = 'idle'
    this.stopSources()
    cancelAnimationFrame(this.raf)
    if (this.video) {
      this.video.pause()
      this.video.playbackRate = 1
    }
    this.endResolve?.()
    this.endResolve = null
    this.emit()
  }

  private async preload(pack: Pack, project: Project | null, takes: Take[], opts: MixOptions) {
    const keys = planClips(pack, project, takes, opts).map((c) => c.bufferKey)
    if (pack.backingKey) {
      keys.push(pack.backingKey)
      // dialogue baked into the backing is cancelled with the original lines: have those decoded too
      const voices = await backingVoices(pack).catch(() => ({}))
      for (const l of pack.lines) if (l.audioKey && l.id in voices) keys.push(l.audioKey)
    }
    await Promise.all(keys.map((k) => bufferFor(k).catch(() => null)))
  }

  /** Play [from, to) of the scene. Resolves when playback ends or is stopped. */
  async play(
    pack: Pack,
    project: Project | null,
    takes: Take[],
    opts: MixOptions,
    hooks: { beforeStart?: (t0: number, ctx: AudioContext, out: AudioNode) => void; onTick?: (t: number) => void } = {},
    extra: { line: PackLine; buffer: AudioBuffer }[] = [],
  ) {
    this.stop()
    const my = this.token
    const ctx = getCtx()
    await ctx.resume()
    await this.preload(pack, project, takes, opts)
    this.limDelay = await limiterDelay(ctx.sampleRate) // cached after the first call
    await this.seekVideo(opts.from)
    if (my !== this.token) return
    const out = this.out()
    const t0 = ctx.currentTime + 0.15
    const srcs = await scheduleMix(ctx, out, pack, project, takes, opts, t0, extra)
    if (my !== this.token) {
      srcs.forEach((s) => s.stop())
      return
    }
    this.sources = srcs
    hooks.beforeStart?.(t0, ctx, out)
    this.from = opts.from
    this.to = opts.to ?? pack.duration
    this.t0 = t0
    this.playing = true
    this.emit()
    const v = this.video
    // audio reaches the ear after the output latency plus the master limiter's lookahead
    const lat = (ctx.outputLatency || 0) + (ctx.baseLatency || 0) + this.limDelay
    setTimeout(() => {
      if (my === this.token && v) v.play().catch(() => {})
    }, Math.max(0, (t0 - ctx.currentTime + lat) * 1000))

    await new Promise<void>((resolve) => {
      this.endResolve = resolve
      const tick = () => {
        if (my !== this.token) return resolve()
        const t = this.time
        hooks.onTick?.(t)
        if (t >= this.to) {
          this.pos = this.to
          this.stop()
          return resolve()
        }
        // keep video glued to the audio clock
        if (v && !v.paused && v.readyState >= 2) {
          const expected = t - lat
          const drift = v.currentTime - expected
          if (Math.abs(drift) > 0.15) v.currentTime = Math.max(0, expected)
          else v.playbackRate = drift > 0.03 ? 0.96 : drift < -0.03 ? 1.04 : 1
        }
        this.emitThrottled()
        this.raf = requestAnimationFrame(tick)
      }
      this.raf = requestAnimationFrame(tick)
    })
  }

  private lastEmit = 0
  private emitThrottled() {
    const n = performance.now()
    if (n - this.lastEmit > 33) {
      this.lastEmit = n
      this.emit()
    }
  }

  /**
   * ADR record pass: pre-roll with the scene (minus this line), three beeps on the
   * seconds before the line, capture on the context clock, compensated for I/O latency.
   */
  async record(pack: Pack, project: Project | null, takes: Take[], line: PackLine, cfg: RecordConfig): Promise<RecordResult | null> {
    const ctx = getCtx()
    const from = Math.max(0, line.start - cfg.preroll)
    const head = Math.min(0.5, line.start - from)
    const to = Math.min(pack.duration + 2, line.start + line.duration + cfg.postroll)
    const opts: MixOptions = {
      from,
      to,
      exclude: new Set([line.id]),
      guideLineId: cfg.guideInEar ? line.id : null,
      guideDb: -14,
      useTakes: true,
      quiet: cfg.quietOthers ? { from: line.start - 0.25, to, backingDb: 14 } : undefined,
    }
    const beepAt = cfg.beeps ? [3, 2, 1].map((k) => line.start - from - k).filter((t) => t >= -0.01) : []
    // What the speakers will play, rendered offline while the pass runs (reference for bleed removal)
    const refP = cfg.removeBleed !== false ? renderReference(pack, project, takes, opts, ctx.sampleRate, beepAt).catch(() => null) : Promise.resolve(null)
    let lineCtx = 0
    let startCtx = 0
    let captured: RecordResult | null = null
    this.recording = true
    this.emit()
    let began = false
    await this.play(pack, project, takes, opts, {
      beforeStart: (t0, c, out) => {
        startCtx = t0
        lineCtx = t0 + (line.start - from)
        for (const t of beepAt) beep(c, out, t0 + t)
        mic.begin()
        began = true
      },
      onTick: (t) => {
        const ph = t < line.start ? 'preroll' : t < line.start + line.duration ? 'line' : 'post'
        if (ph !== this.phase) {
          this.phase = ph
          this.emit()
        }
      },
    })
    if (began) {
      const sr = ctx.sampleRate
      const comp = (ctx.outputLatency || 0) + (ctx.baseLatency || 0) + this.limDelay + mic.inputLatency + cfg.latencyMs / 1000
      const endCtx = Math.min(ctx.currentTime, lineCtx + (to - line.start))
      // keep capturing for the latency window so the end of the take isn't cut off
      if (comp > 0) await new Promise((r) => setTimeout(r, comp * 1000 + 60))
      // Capture everything from the start of the pass: the pre-roll is where the echo path is learned.
      let full = mic.end(startCtx, endCtx + comp + 0.05)
      const takeFrom = Math.max(0, Math.round((lineCtx - head + comp - startCtx) * sr))
      const takeTo = Math.min(full.length, Math.round((endCtx + comp - startCtx) * sr))
      // the actor is silent until the line (minus a margin for eager starts)
      const calibEnd = Math.max(0, Math.round((lineCtx - startCtx - 0.3) * sr))
      let bleed: BleedReport | null = null
      const ref = await refP
      if (ref) {
        const r = cancelBleed(full, ref, sr, calibEnd)
        bleed = r.report
        full = r.samples
      }
      const { floorDb, floorFrameDb } = measureFloor(full, sr, calibEnd)
      const samples = full.slice(takeFrom, takeTo)
      if (samples.length > sr * 0.2) captured = { samples, sampleRate: sr, head, floorDb, floorFrameDb, bleed }
    }
    this.recording = false
    this.phase = 'idle'
    this.emit()
    return captured
  }
}

/** Room noise while the actor is silent (pre-roll), so speech detection is relative to *this* room. */
function measureFloor(x: Float32Array, sr: number, calibEnd: number) {
  const a = Math.floor(sr * 0.1)
  if (calibEnd - a < sr * 0.3) return { floorDb: null, floorFrameDb: null }
  const seg = x.subarray(a, calibEnd)
  const fr = frameDb(seg, sr)
  const sorted = Float32Array.from(fr).sort()
  // median frame: robust to a beep or a cough in the pre-roll
  return { floorDb: toDb(rms(seg)), floorFrameDb: sorted[sorted.length >> 1] ?? null }
}

export const engine = new Engine()

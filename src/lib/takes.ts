import { nanoid } from 'nanoid'
import { bufferFor, bufferFromSamples, encodeWav, matchScore, sliceBuffer, bestLag, mono } from './audio'
import { gate, voiceSegments } from './dsp'
import { putFile } from './db'
import type { LineEdit, PackLine, Take } from './types'
import type { RecordResult } from './engine'

/** Turn a raw record pass into a stored take + sensible default edit (handles, auto-trim, score). */
/** Minimum envelope correlation before auto-align trusts its estimate. */
export const ALIGN_MIN_CORR = 0.3

export async function makeTake(
  packId: string,
  line: PackLine,
  r: RecordResult,
  opts: { autoTrim: boolean; autoAlign: boolean; matchLevel?: boolean; player?: string; cleanUp?: boolean },
): Promise<{ take: Take; edit: Partial<LineEdit>; voiced: boolean }> {
  const sr = r.sampleRate
  const dur = r.samples.length / sr
  // Speech detection relative to this room's noise floor (measured in the pre-roll), not to the loudest frame.
  const segs = voiceSegments(r.samples, sr, { floorDb: r.floorFrameDb ?? undefined })
  let samples = r.samples
  // Soft gate between phrases: whatever bleed/room tone is left between words drops 20 dB.
  if (opts.cleanUp !== false && segs.length) samples = gate(samples, sr, segs, 20)
  const buf = bufferFromSamples(samples, sr)
  let trimIn = r.head
  let trimOut = 0
  if (opts.autoTrim && segs.length) {
    const vs = segs[0][0]
    const ve = segs[segs.length - 1][1]
    // Trimming never moves the audio in the scene (clip start = line.start + offset + trimIn),
    // so cut right up to the first word and just after the last.
    trimIn = Math.max(0, vs - 0.08)
    trimOut = Math.max(0, dur - (ve + 0.22))
  }
  let offset = -r.head
  let gainDb = 0
  let score: number | undefined
  let lagMs: number | undefined
  if (line.audioKey) {
    try {
      const orig = await bufferFor(line.audioKey)
      const sub = sliceBuffer(buf, trimIn, dur - trimOut)
      const pos = offset + trimIn
      const m = matchScore(orig, sub, pos)
      score = m.score
      lagMs = m.lagMs
      // Auto-align: snap the take onto the original's timing, but only when the two clearly match
      // in shape (a deliberately different delivery keeps the timing you performed).
      if (opts.autoAlign && Math.abs(m.lagMs) > 30 && Math.abs(m.lagMs) < 900) {
        const { corr } = bestLag(orig, sub, 1.0)
        if (corr >= ALIGN_MIN_CORR) offset += m.lagMs / 1000
      }
      if (opts.matchLevel) gainDb = levelMatchDb(orig, sub)
    } catch {
      /* no score */
    }
  }
  const key = `take/${packId}/${nanoid(10)}.wav`
  await putFile(key, encodeWav([samples], r.sampleRate))
  const take: Take = { id: nanoid(10), packId, lineId: line.id, blobKey: key, createdAt: Date.now(), duration: dur, player: opts.player, score, lagMs }
  return { take, edit: { activeTakeId: take.id, offset, trimIn, trimOut, gainDb }, voiced: segs.length > 0 }
}

/** Compute the offset that best lines a take up with the original line. */
export async function autoAlignOffset(line: PackLine, take: Take, edit: LineEdit) {
  if (!line.audioKey) return null
  const [orig, tb] = await Promise.all([bufferFor(line.audioKey), bufferFor(take.blobKey)])
  const sub = sliceBuffer(tb, edit.trimIn, tb.duration - edit.trimOut)
  const { lag, corr } = bestLag(orig, sub, 1.2)
  return { offset: lag - edit.trimIn, corr }
}

export async function scoreTake(line: PackLine, take: Take, edit: LineEdit) {
  if (!line.audioKey) return null
  const [orig, tb] = await Promise.all([bufferFor(line.audioKey), bufferFor(take.blobKey)])
  const sub = sliceBuffer(tb, edit.trimIn, tb.duration - edit.trimOut)
  return matchScore(orig, sub, edit.offset + edit.trimIn)
}

/** Loudness of the voiced part of a buffer (RMS over frames above an adaptive gate). */
function voicedRms(b: AudioBuffer) {
  const d = mono(b)
  const hop = Math.floor(b.sampleRate * 0.02)
  const frames: number[] = []
  let peak = 0
  for (let i = 0; i + hop <= d.length; i += hop) {
    let s = 0
    for (let j = 0; j < hop; j++) {
      s += d[i + j] * d[i + j]
      peak = Math.max(peak, Math.abs(d[i + j]))
    }
    frames.push(Math.sqrt(s / hop))
  }
  const mx = Math.max(1e-6, ...frames)
  const on = frames.filter((f) => f > mx * 0.15)
  return { rms: Math.sqrt(on.reduce((a, f) => a + f * f, 0) / Math.max(1, on.length)), peak }
}

/** Gain (dB) that brings a take to the original line's loudness, without clipping. */
export function levelMatchDb(orig: AudioBuffer, take: AudioBuffer) {
  const o = voicedRms(orig)
  const t = voicedRms(take)
  if (t.rms < 1e-5 || o.rms < 1e-5) return 0
  let db = 20 * Math.log10(o.rms / t.rms)
  const headroom = -20 * Math.log10(Math.max(1e-6, t.peak)) - 0.5
  db = Math.min(db, headroom, 18)
  return Math.max(-18, Math.round(db * 10) / 10)
}

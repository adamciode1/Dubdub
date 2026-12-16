import { nanoid } from 'nanoid'
import { bufferFor, bufferFromSamples, encodeWav, matchScore, sliceBuffer, voicedSpan, bestLag } from './audio'
import { putFile } from './db'
import type { LineEdit, PackLine, Take } from './types'
import type { RecordResult } from './engine'

/** Turn a raw record pass into a stored take + sensible default edit (handles, auto-trim, score). */
export async function makeTake(
  packId: string,
  line: PackLine,
  r: RecordResult,
  opts: { autoTrim: boolean; autoAlign: boolean; player?: string },
): Promise<{ take: Take; edit: Partial<LineEdit> }> {
  const buf = bufferFromSamples(r.samples, r.sampleRate)
  const dur = buf.duration
  let trimIn = r.head
  let trimOut = 0
  if (opts.autoTrim) {
    const [vs, ve] = voicedSpan(buf)
    if (ve > vs) {
      trimIn = Math.max(0, Math.min(r.head, vs - 0.08))
      trimOut = Math.max(0, dur - (ve + 0.25))
    }
  }
  let offset = -r.head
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
      if (opts.autoAlign && Math.abs(m.lagMs) > 30 && Math.abs(m.lagMs) < 900) offset += m.lagMs / 1000
    } catch {
      /* no score */
    }
  }
  const key = `take/${packId}/${nanoid(10)}.wav`
  await putFile(key, encodeWav([r.samples], r.sampleRate))
  const take: Take = { id: nanoid(10), packId, lineId: line.id, blobKey: key, createdAt: Date.now(), duration: dur, player: opts.player, score, lagMs }
  return { take, edit: { activeTakeId: take.id, offset, trimIn, trimOut } }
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

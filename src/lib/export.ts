import { strToU8, zipSync, unzipSync, strFromU8 } from 'fflate'
import { bufferToWav } from './audio'
import { getFile, putFile, putTake, putProject } from './db'
import { muxFinal, runFF } from './media'
import { renderMix } from './mixer'
import type { Pack, Project, Take } from './types'

export type ExportFormat = 'mp4' | 'webm' | 'wav'

export async function exportDub(
  pack: Pack,
  project: Project,
  takes: Take[],
  format: ExportFormat,
  onProgress: (p: number, msg: string) => void,
): Promise<Blob> {
  onProgress(0.02, 'Mixing your takes…')
  const mix = await renderMix(pack, project, takes)
  const wav = bufferToWav(mix)
  if (format === 'wav') return wav
  onProgress(0.3, 'Preparing video…')
  const wavBytes = new Uint8Array(await wav.arrayBuffer())
  if (pack.videoKey) {
    const v = await getFile(pack.videoKey)
    if (!v) throw new Error('Pack video missing — re-import the pack')
    const ext = pack.videoMime === 'video/mp4' ? 'mp4' : pack.videoMime === 'video/webm' ? 'webm' : 'ogv'
    return muxFinal(new Uint8Array(await v.arrayBuffer()), ext, wavBytes, { format }, (p) => onProgress(0.3 + p * 0.7, `Encoding ${Math.round(p * 100)}%`), (s) => onProgress(0.3, s))
  }
  // No video in the pack: make one from the pack icon / first line image
  const imgKey = pack.iconKey ?? pack.lines.find((l) => l.imageKey)?.imageKey
  const img = imgKey ? await getFile(imgKey) : null
  return runFF(async (f) => {
    await f.writeFile('mix.wav', wavBytes)
    const args = img ? ['-loop', '1', '-i', 'img', '-i', 'mix.wav'] : ['-f', 'lavfi', '-i', 'color=c=black:s=1280x720', '-i', 'mix.wav']
    if (img) await f.writeFile('img', new Uint8Array(await img.arrayBuffer()))
    const out = `out.${format}`
    const enc =
      format === 'mp4'
        ? ['-c:v', 'libx264', '-preset', 'veryfast', '-tune', 'stillimage', '-pix_fmt', 'yuv420p', '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2', '-c:a', 'aac', '-b:a', '192k']
        : ['-c:v', 'libvpx', '-deadline', 'realtime', '-cpu-used', '8', '-c:a', 'libopus']
    f.on('progress', ({ progress }) => onProgress(0.3 + progress * 0.7, `Encoding ${Math.round(progress * 100)}%`))
    const code = await f.exec([...args, ...enc, '-shortest', out])
    if (code !== 0) throw new Error('Export failed')
    const data = (await f.readFile(out)) as Uint8Array
    await f.deleteFile(out).catch(() => {})
    return new Blob([data as BlobPart], { type: format === 'mp4' ? 'video/mp4' : 'video/webm' })
  })
}

/** Every active take as a WAV + the full mix, zipped. */
export async function exportStems(pack: Pack, project: Project, takes: Take[]) {
  const files: Record<string, Uint8Array> = {}
  const byId = new Map(takes.map((t) => [t.id, t]))
  for (const l of pack.lines) {
    const id = project.lines[l.id]?.activeTakeId
    const t = id ? byId.get(id) : undefined
    if (!t) continue
    const b = await getFile(t.blobKey)
    if (b) files[`stems/${String(l.index + 1).padStart(2, '0')}_${(l.characters[0] ?? 'line').replace(/[^\w-]+/g, '')}_${l.name}.wav`] = new Uint8Array(await b.arrayBuffer())
  }
  files['mix.wav'] = new Uint8Array(await bufferToWav(await renderMix(pack, project, takes)).arrayBuffer())
  files['cue-sheet.csv'] = strToU8(
    'line,character,start,caption\n' + pack.lines.map((l) => `${l.index + 1},"${l.characters.join(' & ')}",${l.start.toFixed(3)},"${l.caption.replace(/"/g, '""')}"`).join('\n'),
  )
  return new Blob([zipSync(files, { level: 0 }) as BlobPart], { type: 'application/zip' })
}

/** Portable session backup (takes + edits). The pack itself is referenced, not included. */
export async function exportSession(pack: Pack, project: Project, takes: Take[]) {
  const files: Record<string, Uint8Array> = {}
  for (const t of takes) {
    const b = await getFile(t.blobKey)
    if (b) files[`takes/${t.id}.wav`] = new Uint8Array(await b.arrayBuffer())
  }
  files['session.json'] = strToU8(JSON.stringify({ app: 'dubdub', version: 1, pack: { id: pack.id, title: pack.title, source: pack.source }, project, takes }, null, 1))
  return new Blob([zipSync(files, { level: 0 }) as BlobPart], { type: 'application/zip' })
}

export async function importSession(file: File, currentPack: Pack) {
  const z = unzipSync(new Uint8Array(await file.arrayBuffer()))
  const meta = JSON.parse(strFromU8(z['session.json'])) as { pack: { id: string; title: string }; project: Project; takes: Take[] }
  if (meta.pack.id !== currentPack.id && !confirm(`This session was recorded on "${meta.pack.title}". Load it into "${currentPack.title}" anyway?`)) return null
  const idMap = new Map(currentPack.lines.map((l) => [l.id.split(':').pop()!, l.id]))
  const mapLine = (lineId: string) => idMap.get(lineId.split(':').pop()!) ?? lineId
  for (const t of meta.takes) {
    const data = z[`takes/${t.id}.wav`]
    if (!data) continue
    const key = `take/${currentPack.id}/${t.id}.wav`
    await putFile(key, new Blob([data as BlobPart], { type: 'audio/wav' }))
    await putTake({ ...t, packId: currentPack.id, lineId: mapLine(t.lineId), blobKey: key })
  }
  const lines: Project['lines'] = {}
  for (const [k, v] of Object.entries(meta.project.lines)) lines[mapLine(k)] = v
  await putProject({ ...meta.project, packId: currentPack.id, lines })
  return true
}

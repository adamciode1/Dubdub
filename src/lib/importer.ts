import { unzip } from 'fflate'
import { putFile, putPack, getPack } from './db'
import { normalizeEntries, parsePack } from './packFormat'
import { sniffArchive } from './packRoles'
import { decodeBlob } from './audio'
import { canPlayNatively, transcodeVideo } from './media'
import type { Pack, PackLine, PackSource } from './types'
import { mimeFor, sha1Hex } from './util'

export interface ImportProgress {
  phase: 'download' | 'unzip' | 'audio' | 'video' | 'save' | 'done' | 'error'
  progress: number // 0..1 within phase
  message: string
}
export type ProgressFn = (p: ImportProgress) => void

/** Download with progress (works with any CORS-enabled host). */
export async function downloadWithProgress(url: string, onProgress: (loaded: number, total: number) => void, signal?: AbortSignal) {
  const res = await fetch(url, { signal, mode: 'cors' })
  if (!res.ok) throw new Error(`Download failed (${res.status})`)
  const total = Number(res.headers.get('content-length') ?? 0)
  if (!res.body) return new Uint8Array(await res.arrayBuffer())
  const reader = res.body.getReader()
  const chunks: Uint8Array[] = []
  let loaded = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    chunks.push(value)
    loaded += value.byteLength
    onProgress(loaded, total)
  }
  const out = new Uint8Array(loaded)
  let o = 0
  for (const c of chunks) {
    out.set(c, o)
    o += c.byteLength
  }
  return out
}

/**
 * Fetch a pack ZIP straight into memory, without touching the user's downloads folder.
 * 1) direct (CORS)  2) resolve redirects server-side, then direct  3) streaming edge proxy.
 */
export async function fetchPackZip(url: string, onProgress: (loaded: number, total: number) => void) {
  const knownBadRedirect = /(^|\.)gamebanana\.com\/(dl|mods)\//.test(url.replace(/^https?:\/\//, ''))
  if (!knownBadRedirect)
    try {
      return await downloadWithProgress(url, onProgress)
    } catch (e) {
      if ((e as Error).name === 'AbortError') throw e
    }
  try {
    const r = await fetch(`/api/resolve?url=${encodeURIComponent(url)}`)
    if (r.ok) {
      const { url: final } = (await r.json()) as { url?: string }
      if (final) return await downloadWithProgress(final, onProgress)
    }
  } catch {
    /* fall through to proxy */
  }
  return downloadWithProgress(`/api/proxy?url=${encodeURIComponent(url)}`, onProgress)
}

function unzipAsync(data: Uint8Array) {
  return new Promise<Record<string, Uint8Array>>((res, rej) => unzip(data, (err, out) => (err ? rej(err) : res(out))))
}

function videoMeta(blob: Blob): Promise<{ duration: number; width: number; height: number }> {
  return new Promise((res) => {
    const v = document.createElement('video')
    v.preload = 'metadata'
    v.muted = true
    const url = URL.createObjectURL(blob)
    const done = (r: { duration: number; width: number; height: number }) => {
      URL.revokeObjectURL(url)
      res(r)
    }
    v.onloadedmetadata = () => done({ duration: v.duration, width: v.videoWidth, height: v.videoHeight })
    v.onerror = () => done({ duration: 0, width: 0, height: 0 })
    setTimeout(() => done({ duration: 0, width: 0, height: 0 }), 15000)
    v.src = url
  })
}

export async function importPackZip(
  zip: Uint8Array,
  source: PackSource,
  opts: { onProgress?: ProgressFn; fallbackTitle?: string; thumbUrl?: string; overwrite?: boolean } = {},
): Promise<Pack> {
  const report = opts.onProgress ?? (() => {})
  const id =
    source.type === 'gamebanana'
      ? `gb-${source.fileId}`
      : source.type === 'zip'
        ? `zip-${source.hash.slice(0, 16)}`
        : `pk-${(await sha1Hex(zip)).slice(0, 16)}`
  if (!opts.overwrite) {
    const existing = await getPack(id)
    if (existing) {
      report({ phase: 'done', progress: 1, message: 'Already in your library' })
      return existing
    }
  }

  report({ phase: 'unzip', progress: 0, message: 'Unpacking…' })
  const kind = sniffArchive(zip)
  if (kind === 'rar' || kind === '7z')
    throw new Error(`This pack is a ${kind === 'rar' ? 'RAR' : '7-Zip'} archive, not a ZIP, and browsers can't open those. Ask the pack's author for a ZIP version, or extract it on your computer, re-zip the folder and import the ZIP.`)
  if (kind === 'unavailable') throw new Error("The pack site sent a web page instead of the file. The download may have been removed. Try another file on the pack's page.")
  if (kind) throw new Error("This file isn't a ZIP archive.")
  let entries: Record<string, Uint8Array>
  try {
    entries = await unzipAsync(zip)
  } catch (e) {
    if (/compression type 14/.test((e as Error).message))
      throw new Error('This ZIP uses LZMA compression (made with 7-Zip), which browsers can\'t unpack. Extract it on your computer, re-zip it with normal (Deflate) compression and import that ZIP.')
    throw e
  }
  const files = normalizeEntries(entries)
  const parsed = parsePack(files, opts.fallbackTitle ?? 'Untitled pack')
  if (!parsed.lines.length) throw new Error('This ZIP has no dub lines. Is it a Choicer Voicer "Dub Mode" pack?')

  const k = (p: string) => `${id}/${p}`
  const stored = new Set<string>()
  const store = async (path: string | null) => {
    if (!path) return null
    const key = k(path)
    if (!stored.has(key)) {
      await putFile(key, new Blob([files.get(path)! as BlobPart], { type: mimeFor(path) }))
      stored.add(key)
    }
    return key
  }

  // Line audio: store + decode for duration
  const lines: PackLine[] = []
  for (let i = 0; i < parsed.lines.length; i++) {
    const l = parsed.lines[i]
    report({ phase: 'audio', progress: i / parsed.lines.length, message: `Reading line ${i + 1}/${parsed.lines.length}` })
    const audioKey = await store(l.audioPath)
    let duration = 0
    if (l.audioPath) {
      try {
        duration = (await decodeBlob(new Blob([files.get(l.audioPath)! as BlobPart]), l.audioPath)).duration
      } catch {
        duration = 0
      }
    }
    const imageKey = await store(l.imagePath)
    const starts = l.timestamps.length ? l.timestamps : [NaN]
    // A line can be used several times in a scene: each use becomes its own recordable line.
    starts.forEach((start, k) =>
      lines.push({
        id: k === 0 ? `${id}:${i}` : `${id}:${i}.${k}`,
        index: 0,
        name: k === 0 ? l.name : `${l.name} (${k + 1})`,
        caption: l.caption,
        start,
        timestamps: l.timestamps,
        characters: l.characters,
        audioKey,
        imageKey,
        duration,
      }),
    )
  }
  // lines without a timestamp go after the previous line
  lines.forEach((l, i) => {
    if (!isFinite(l.start)) l.start = i ? lines[i - 1].start + Math.max(lines[i - 1].duration, 1) + 0.3 : 0
  })
  lines.sort((a, b) => a.start - b.start)
  lines.forEach((l, i) => {
    l.index = i
    // pack defect: no audio for this line -> estimate its length from the gap to the next line
    if (!l.duration) {
      const next = lines.slice(i + 1).find((n) => n.start > l.start + 0.2)
      l.duration = Math.max(1, Math.min(4, next ? next.start - l.start - 0.1 : 2.5))
    }
  })

  // Video: transcode Theora/other to MP4 for smooth seeking & fast export
  let videoKey: string | null = null
  let videoMime: string | null = null
  let meta = { duration: 0, width: 0, height: 0 }
  if (parsed.videoPath) {
    const raw = files.get(parsed.videoPath)!
    const ext = parsed.videoPath.split('.').pop()!.toLowerCase()
    const mime = mimeFor(parsed.videoPath)
    let blob: Blob | null = null
    if (ext !== 'mp4') {
      try {
        blob = await transcodeVideo(
          raw,
          ext,
          (p) => report({ phase: 'video', progress: p, message: `Converting video ${Math.round(p * 100)}%` }),
          (s) => report({ phase: 'video', progress: 0, message: s }),
        )
        videoMime = 'video/mp4'
      } catch (e) {
        console.warn('transcode failed, keeping original', e)
        if (!canPlayNatively(mime, ext === 'ogv' ? 'theora' : undefined))
          throw new Error('Could not convert this pack video, and your browser cannot play it natively. Try Firefox, or check your connection (the media engine loads from a CDN).')
      }
    }
    if (!blob) {
      blob = new Blob([raw as BlobPart], { type: mime })
      videoMime = mime
    }
    videoKey = k('__video.' + (videoMime === 'video/mp4' ? 'mp4' : ext))
    await putFile(videoKey, blob)
    meta = await videoMeta(blob)
  }

  report({ phase: 'save', progress: 0.9, message: 'Saving…' })
  const backingKey = await store(parsed.backingPath)
  let backingDur = 0
  if (parsed.backingPath && !meta.duration) {
    try {
      backingDur = (await decodeBlob(new Blob([files.get(parsed.backingPath)! as BlobPart]), parsed.backingPath)).duration
    } catch {
      /* ignore */
    }
  }
  const lastEnd = Math.max(0, ...lines.map((l) => l.start + l.duration))
  const used = new Set(lines.flatMap((l) => l.characters))
  const characters = [...new Set([...parsed.characterOrder.filter((c) => used.has(c)), ...used])]
  const pack: Pack = {
    id,
    title: parsed.title,
    subtitle: parsed.subtitle,
    authors: parsed.authors,
    iconKey: await store(parsed.iconPath),
    videoKey,
    videoMime,
    backingKey,
    lines,
    characters,
    duration: meta.duration || backingDur || lastEnd + 1,
    width: meta.width,
    height: meta.height,
    source,
    importedAt: Date.now(),
    sizeBytes: zip.byteLength,
    thumbUrl: opts.thumbUrl,
  }
  await putPack(pack)
  report({ phase: 'done', progress: 1, message: 'Ready to dub' })
  return pack
}

export async function importLocalZip(file: File, onProgress?: ProgressFn) {
  const data = new Uint8Array(await file.arrayBuffer())
  const hash = await sha1Hex(data)
  return importPackZip(data, { type: 'zip', hash, fileName: file.name }, { onProgress, fallbackTitle: file.name.replace(/\.zip$/i, '') })
}

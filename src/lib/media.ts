import { FFmpeg } from '@ffmpeg/ffmpeg'
import { toBlobURL } from '@ffmpeg/util'

const CORE = 'https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.10/dist/esm'

let ff: FFmpeg | null = null
let loading: Promise<FFmpeg> | null = null
let queue: Promise<unknown> = Promise.resolve()

export function loadFFmpeg(onStatus?: (s: string) => void): Promise<FFmpeg> {
  if (ff) return Promise.resolve(ff)
  if (!loading)
    loading = (async () => {
      onStatus?.('Loading media engine (~30 MB, once)…')
      const f = new FFmpeg()
      await f.load({
        coreURL: await toBlobURL(`${CORE}/ffmpeg-core.js`, 'text/javascript'),
        wasmURL: await toBlobURL(`${CORE}/ffmpeg-core.wasm`, 'application/wasm'),
      })
      ff = f
      return f
    })().catch((e) => {
      loading = null
      throw e
    })
  return loading
}

/** Run one ffmpeg job at a time (the wasm instance is single-threaded and shares a FS). */
export function runFF<T>(job: (f: FFmpeg) => Promise<T>, onStatus?: (s: string) => void): Promise<T> {
  const p = queue.then(async () => job(await loadFFmpeg(onStatus)))
  queue = p.catch(() => {})
  return p
}

let jobN = 0
const uid = () => `j${++jobN}_${Date.now().toString(36)}`

async function safeDelete(f: FFmpeg, ...names: string[]) {
  for (const n of names) await f.deleteFile(n).catch(() => {})
}

export function canPlayNatively(mime: string, codecs?: string) {
  const v = document.createElement('video')
  return v.canPlayType(codecs ? `${mime}; codecs="${codecs}"` : mime) !== ''
}

/**
 * Transcode a pack video to H.264 MP4 with dense keyframes so the timeline scrubs instantly
 * and export can stream-copy the video.
 */
export function transcodeVideo(data: Uint8Array, ext: string, onProgress?: (p: number) => void, onStatus?: (s: string) => void) {
  return runFF(async (f) => {
    const id = uid()
    const inp = `${id}.${ext}`
    const out = `${id}.mp4`
    const handler = ({ progress }: { progress: number }) => onProgress?.(Math.max(0, Math.min(1, progress)))
    f.on('progress', handler)
    try {
      await f.writeFile(inp, data)
      onStatus?.('Converting video for smooth scrubbing…')
      const code = await f.exec([
        '-i', inp,
        '-an',
        '-vf', "scale='min(1280,iw)':-2:flags=bilinear,format=yuv420p",
        '-c:v', 'libx264', '-preset', 'ultrafast', '-tune', 'fastdecode', '-crf', '24',
        '-g', '12', '-keyint_min', '12', '-sc_threshold', '0',
        '-movflags', '+faststart',
        out,
      ])
      if (code !== 0) throw new Error('ffmpeg exited with ' + code)
      const res = (await f.readFile(out)) as Uint8Array
      return new Blob([res as BlobPart], { type: 'video/mp4' })
    } finally {
      f.off('progress', handler)
      await safeDelete(f, inp, out)
    }
  }, onStatus)
}

/** Decode any audio to 48k stereo WAV (fallback for browsers without Ogg Vorbis/Opus). */
export function toWav(data: Uint8Array, ext: string) {
  return runFF(async (f) => {
    const id = uid()
    const inp = `${id}.${ext}`
    const out = `${id}.wav`
    try {
      await f.writeFile(inp, data)
      const code = await f.exec(['-i', inp, '-vn', '-ar', '48000', '-ac', '2', out])
      if (code !== 0) throw new Error('ffmpeg audio decode failed')
      return new Blob([(await f.readFile(out)) as BlobPart], { type: 'audio/wav' })
    } finally {
      await safeDelete(f, inp, out)
    }
  })
}

/** Extract mono audio from a video file (Pack Maker). */
export function extractAudio(data: Uint8Array, ext: string, onProgress?: (p: number) => void) {
  return runFF(async (f) => {
    const id = uid()
    const inp = `${id}.${ext}`
    const out = `${id}.wav`
    const handler = ({ progress }: { progress: number }) => onProgress?.(progress)
    f.on('progress', handler)
    try {
      await f.writeFile(inp, data)
      const code = await f.exec(['-i', inp, '-vn', '-ar', '48000', '-ac', '2', out])
      if (code !== 0) throw new Error('This video has no readable audio track')
      return new Blob([(await f.readFile(out)) as BlobPart], { type: 'audio/wav' })
    } finally {
      f.off('progress', handler)
      await safeDelete(f, inp, out)
    }
  })
}

/** Encode wav → ogg vorbis (Pack Maker output, matches community packs). */
export function wavToOgg(wav: Uint8Array) {
  return runFF(async (f) => {
    const id = uid()
    try {
      await f.writeFile(`${id}.wav`, wav)
      let code = await f.exec(['-i', `${id}.wav`, '-c:a', 'libvorbis', '-q:a', '4', `${id}.ogg`])
      if (code !== 0) code = await f.exec(['-i', `${id}.wav`, '-c:a', 'libopus', '-b:a', '96k', `${id}.ogg`])
      if (code !== 0) throw new Error('ogg encode failed')
      return (await f.readFile(`${id}.ogg`)) as Uint8Array
    } finally {
      await safeDelete(f, `${id}.wav`, `${id}.ogg`)
    }
  })
}

/** Grab a still frame (PNG) at time t. */
export function grabFrame(video: HTMLVideoElement, maxW = 640): Promise<Blob> {
  const c = document.createElement('canvas')
  const scale = Math.min(1, maxW / (video.videoWidth || maxW))
  c.width = Math.round((video.videoWidth || 640) * scale)
  c.height = Math.round((video.videoHeight || 360) * scale)
  c.getContext('2d')!.drawImage(video, 0, 0, c.width, c.height)
  return new Promise((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error('frame grab failed'))), 'image/png'))
}

/**
 * Mux the pack video with a rendered mix into a final file.
 * MP4 (H.264 copy + AAC) is fast because the video was already transcoded on import.
 */
export function muxFinal(
  video: Uint8Array,
  videoExt: string,
  wav: Uint8Array,
  opts: { format: 'mp4' | 'webm'; burnCaption?: false; watermark?: string },
  onProgress?: (p: number) => void,
  onStatus?: (s: string) => void,
) {
  return runFF(async (f) => {
    const id = uid()
    const vi = `${id}_v.${videoExt}`
    const ai = `${id}_a.wav`
    const out = `${id}_out.${opts.format}`
    const handler = ({ progress }: { progress: number }) => onProgress?.(Math.max(0, Math.min(1, progress)))
    f.on('progress', handler)
    try {
      await f.writeFile(vi, video)
      await f.writeFile(ai, wav)
      onStatus?.('Muxing video and your mix…')
      let args: string[]
      if (opts.format === 'mp4' && videoExt === 'mp4') {
        args = ['-i', vi, '-i', ai, '-map', '0:v:0', '-map', '1:a:0', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-shortest', '-movflags', '+faststart', out]
      } else if (opts.format === 'mp4') {
        args = ['-i', vi, '-i', ai, '-map', '0:v:0', '-map', '1:a:0', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '21', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '192k', '-shortest', '-movflags', '+faststart', out]
      } else {
        args = ['-i', vi, '-i', ai, '-map', '0:v:0', '-map', '1:a:0', '-c:v', 'libvpx', '-deadline', 'realtime', '-cpu-used', '8', '-b:v', '1500k', '-c:a', 'libopus', '-b:a', '128k', '-shortest', out]
      }
      const code = await f.exec(args)
      if (code !== 0) throw new Error('Export failed (ffmpeg ' + code + ')')
      return new Blob([(await f.readFile(out)) as BlobPart], { type: opts.format === 'mp4' ? 'video/mp4' : 'video/webm' })
    } finally {
      f.off('progress', handler)
      await safeDelete(f, vi, ai, out)
    }
  }, onStatus)
}

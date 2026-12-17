import { useEffect, useRef, useState } from 'react'
import { Scissors, Upload, Wand2, Plus, Trash2, Play, Package, Loader2, Image as ImageIcon, CornerDownRight } from 'lucide-react'
import { nanoid } from 'nanoid'
import { useStore } from '../store'
import { decodeBlob, encodeWav, mono, peaks } from '../lib/audio'
import { detectLines, rms } from '../lib/dsp'
import { extractAudio, wavToOgg, runFF, grabFrame } from '../lib/media'
import { buildPackZip } from '../lib/packFormat'
import { importPackZip } from '../lib/importer'
import { Button, Progress, Toggle, Kbd } from '../components/ui'
import { charColor, clamp, downloadBlob, fmtTime, safeName } from '../lib/util'
import { useElementWidth } from '../lib/hooks'

interface MLine {
  id: string
  start: number
  end: number
  character: string
  caption: string
}

export default function Maker() {
  const notify = useStore((s) => s.notify)
  const openPack = useStore((s) => s.openPack)
  const refreshPacks = useStore((s) => s.refreshPacks)
  const [file, setFile] = useState<File | null>(null)
  const [url, setUrl] = useState<string | null>(null)
  const [audio, setAudio] = useState<AudioBuffer | null>(null)
  const [backing, setBacking] = useState<AudioBuffer | null>(null)
  const [muteDialogue, setMuteDialogue] = useState(true)
  const [lines, setLines] = useState<MLine[]>([])
  const [title, setTitle] = useState('')
  const [author, setAuthor] = useState(useStore.getState().settings.playerName)
  const [cover, setCover] = useState<Blob | null>(null)
  const [coverUrl, setCoverUrl] = useState<string | null>(null)
  const [busy, setBusy] = useState<{ p: number; msg: string } | null>(null)
  const [t, setT] = useState(0)
  const [markIn, setMarkIn] = useState<number | null>(null)
  const [sel, setSel] = useState<string | null>(null)
  const vRef = useRef<HTMLVideoElement>(null)
  const wrap = useRef<HTMLDivElement>(null)
  const cv = useRef<HTMLCanvasElement>(null)
  const W = useElementWidth(wrap)
  const stopAt = useRef<number | null>(null)

  const duration = audio?.duration ?? vRef.current?.duration ?? 0

  const load = async (f: File) => {
    setFile(f)
    setTitle(f.name.replace(/\.[^.]+$/, ''))
    setLines([])
    if (url) URL.revokeObjectURL(url)
    setUrl(URL.createObjectURL(f))
    setBusy({ p: 0.1, msg: 'Reading the audio track…' })
    try {
      let buf: AudioBuffer
      try {
        buf = await decodeBlob(f, f.name)
      } catch {
        const wav = await extractAudio(new Uint8Array(await f.arrayBuffer()), f.name.split('.').pop() || 'mp4', (p) => setBusy({ p, msg: 'Extracting audio…' }))
        buf = await decodeBlob(wav, 'a.wav')
      }
      setAudio(buf)
    } catch (e) {
      notify((e as Error).message, 'error')
    } finally {
      setBusy(null)
    }
  }

  const autoDetect = () => {
    if (!audio) return
    let x = mono(audio)
    // With a music-only track loaded, look for dialogue in what the music doesn't explain.
    if (backing && backing.sampleRate === audio.sampleRate) {
      const b = mono(backing)
      const d = x.map((v, i) => v - (b[i] ?? 0))
      if (rms(d) < 0.7 * rms(x)) x = d
    }
    const segs = detectLines(x, audio.sampleRate)
    setLines(segs.map((l) => ({ id: nanoid(6), start: +l.start.toFixed(3), end: +l.end.toFixed(3), character: l.voice ? 'Character B' : 'Character A', caption: '' })))
    notify(segs.length ? `Found ${segs.length} lines. Name the characters and type the captions.` : 'No dialogue found. Mark lines with I / O while watching.', segs.length ? 'ok' : 'error')
  }

  // tick
  useEffect(() => {
    let raf = 0
    const f = () => {
      const v = vRef.current
      if (v) {
        setT(v.currentTime)
        if (stopAt.current != null && v.currentTime >= stopAt.current) {
          v.pause()
          stopAt.current = null
        }
      }
      raf = requestAnimationFrame(f)
    }
    raf = requestAnimationFrame(f)
    return () => cancelAnimationFrame(raf)
  }, [])

  // waveform + regions
  useEffect(() => {
    const c = cv.current
    if (!c || !W || !audio) return
    const H = 120
    const dpr = devicePixelRatio || 1
    c.width = W * dpr
    c.height = H * dpr
    const g = c.getContext('2d')!
    g.setTransform(dpr, 0, 0, dpr, 0, 0)
    g.clearRect(0, 0, W, H)
    const pps = W / audio.duration
    for (const l of lines) {
      const col = charColor(l.character)
      g.fillStyle = col + (l.id === sel ? '55' : '2a')
      g.fillRect(l.start * pps, 0, (l.end - l.start) * pps, H)
      g.fillStyle = col
      g.fillRect(l.start * pps, 0, 2, H)
    }
    const pk = peaks(audio, Math.floor(W))
    let mx = 0.0001
    for (const v of pk) mx = Math.max(mx, Math.abs(v))
    g.fillStyle = '#b9bfd0aa'
    for (let i = 0; i < W; i++) {
      const a = (pk[i * 2] / mx) * 55
      const b = (pk[i * 2 + 1] / mx) * 55
      g.fillRect(i, 60 - b, 1, Math.max(1, b - a))
    }
    if (markIn != null) {
      g.fillStyle = '#ffb020'
      g.fillRect(markIn * pps, 0, 2, H)
    }
    g.fillStyle = '#ff3b30'
    g.fillRect(t * pps, 0, 1.5, H)
  }, [W, audio, lines, t, markIn, sel])

  const seek = (s: number) => {
    if (vRef.current) vRef.current.currentTime = clamp(s, 0, duration)
  }
  const playSeg = (l: MLine) => {
    const v = vRef.current
    if (!v) return
    v.currentTime = l.start
    stopAt.current = l.end
    v.play()
  }
  const upd = (id: string, patch: Partial<MLine>) => setLines((ls) => ls.map((l) => (l.id === id ? { ...l, ...patch } : l)))
  const addLine = (start: number, end: number) => {
    const prev = [...lines].reverse().find((l) => l.start < start)
    const nl = { id: nanoid(6), start: +start.toFixed(3), end: +end.toFixed(3), character: prev?.character ?? 'Character A', caption: '' }
    setLines((ls) => [...ls, nl].sort((a, b) => a.start - b.start))
    setSel(nl.id)
  }

  // drag region edges on the waveform
  const drag = useRef<{ id: string; edge: 'start' | 'end' } | null>(null)
  const onDown = (e: React.PointerEvent) => {
    if (!audio) return
    const r = (e.target as HTMLElement).getBoundingClientRect()
    const s = ((e.clientX - r.left) / r.width) * audio.duration
    const tol = (8 / r.width) * audio.duration
    for (const l of lines) {
      if (Math.abs(l.start - s) < tol) return (drag.current = { id: l.id, edge: 'start' }), setSel(l.id), (e.target as Element).setPointerCapture(e.pointerId)
      if (Math.abs(l.end - s) < tol) return (drag.current = { id: l.id, edge: 'end' }), setSel(l.id), (e.target as Element).setPointerCapture(e.pointerId)
    }
    const hit = lines.find((l) => s >= l.start && s <= l.end)
    setSel(hit?.id ?? null)
    seek(s)
  }
  const onMove = (e: React.PointerEvent) => {
    if (!drag.current || !audio) return
    const r = (e.target as HTMLElement).getBoundingClientRect()
    let s = clamp(((e.clientX - r.left) / r.width) * audio.duration, 0, audio.duration)
    // edges can't cross the neighbouring lines, so two lines never share audio
    const sorted = [...lines].sort((a, b) => a.start - b.start)
    const i = sorted.findIndex((l) => l.id === drag.current!.id)
    const me = sorted[i]
    if (drag.current.edge === 'start') s = clamp(s, (sorted[i - 1]?.end ?? 0) + 0.02, me.end - 0.1)
    else s = clamp(s, me.start + 0.1, (sorted[i + 1]?.start ?? audio.duration) - 0.02)
    upd(drag.current.id, { [drag.current.edge]: +s.toFixed(3) })
  }

  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest('input, textarea, select') || !audio) return
      const v = vRef.current
      if (e.key === ' ') {
        e.preventDefault()
        if (v) v.paused ? v.play() : v.pause()
      } else if (e.key.toLowerCase() === 'i') setMarkIn(v?.currentTime ?? 0)
      else if (e.key.toLowerCase() === 'o' && markIn != null) {
        const out = v?.currentTime ?? 0
        if (out > markIn + 0.1) addLine(markIn, out)
        setMarkIn(null)
      }
    }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  })

  const useFrame = async () => {
    if (!vRef.current) return
    const b = await grabFrame(vRef.current, 960)
    setCover(b)
    if (coverUrl) URL.revokeObjectURL(coverUrl)
    setCoverUrl(URL.createObjectURL(b))
  }

  const build = async (addToLibrary: boolean) => {
    if (!file || !audio || !lines.length) return
    if (lines.some((l) => l.end <= l.start)) return notify('A line ends before it starts', 'error')
    const ordered = [...lines].sort((a, b) => a.start - b.start)
    const overlaps = ordered.filter((l, i) => i < ordered.length - 1 && l.end > ordered[i + 1].start + 0.01).length
    if (overlaps) notify(`${overlaps} line${overlaps > 1 ? 's' : ''} overlapped the next one and ${overlaps > 1 ? 'were' : 'was'} cut where the next line starts`)
    const v = vRef.current!
    v.pause()
    try {
      const sr = audio.sampleRate
      const ch = Array.from({ length: audio.numberOfChannels }, (_, i) => audio.getChannelData(i))
      const sorted = [...lines].sort((a, b) => a.start - b.start)
      const outLines = []
      for (let i = 0; i < sorted.length; i++) {
        const l = sorted[i]
        setBusy({ p: (i / sorted.length) * 0.5, msg: `Cutting line ${i + 1}/${sorted.length}…` })
        // a line's audio stops where the next line starts, with short fades: no voice leaks between lines
        const endS = Math.min(l.end, sorted[i + 1] ? sorted[i + 1].start : l.end)
        const a = Math.floor(l.start * sr)
        const z = Math.max(a + 1, Math.floor(endS * sr))
        const cut = mono(audio).slice(a, z)
        const f = Math.min(Math.floor(0.008 * sr), cut.length >> 1)
        for (let j = 0; j < f; j++) {
          cut[j] *= j / f
          cut[cut.length - 1 - j] *= j / f
        }
        const wav = encodeWav([cut], sr)
        const ogg = await wavToOgg(new Uint8Array(await wav.arrayBuffer()))
        v.currentTime = l.start + 0.05
        await new Promise((r) => v.addEventListener('seeked', r, { once: true }))
        const img = await grabFrame(v, 640)
        outLines.push({
          name: `${String(i + 1).padStart(2, '0')}_${safeName(l.character).replace(/\s+/g, '').toLowerCase() || 'line'}`,
          caption: l.caption || '…',
          start: l.start,
          characters: [l.character],
          audio: { ext: 'ogg', data: ogg },
          image: { ext: 'png', data: new Uint8Array(await img.arrayBuffer()) },
        })
      }
      // backing track
      setBusy({ p: 0.55, msg: 'Building the backing track…' })
      let backingSrc: Float32Array[]
      if (backing) backingSrc = Array.from({ length: backing.numberOfChannels }, (_, i) => backing.getChannelData(i).slice())
      else {
        backingSrc = ch.map((c) => c.slice())
        if (muteDialogue)
          for (const l of sorted) {
            const a = Math.floor(l.start * sr)
            const z = Math.floor(l.end * sr)
            const fade = Math.floor(0.03 * sr)
            for (const c of backingSrc)
              for (let j = a - fade; j < z + fade; j++) {
                if (j < 0 || j >= c.length) continue
                const g = j < a ? (a - j) / fade : j >= z ? (j - z) / fade : 0
                c[j] *= g
              }
          }
      }
      const backingOgg = await wavToOgg(new Uint8Array(await encodeWav(backingSrc, backing?.sampleRate ?? sr).arrayBuffer()))
      // video → Theora .ogv (compatible with the original game); fall back to MP4
      setBusy({ p: 0.6, msg: 'Encoding the video…' })
      const ext = file.name.split('.').pop()?.toLowerCase() || 'mp4'
      const vid = await runFF(async (f) => {
        await f.writeFile(`src.${ext}`, new Uint8Array(await file.arrayBuffer()))
        const h = ({ progress }: { progress: number }) => setBusy({ p: 0.6 + progress * 0.35, msg: `Encoding the video ${Math.round(progress * 100)}%` })
        f.on('progress', h)
        try {
          let code = await f.exec(['-i', `src.${ext}`, '-an', '-vf', "scale='min(854,iw)':-2", '-c:v', 'libtheora', '-q:v', '6', 'dub_video.ogv'])
          if (code === 0) return { name: 'dub_video.ogv', data: (await f.readFile('dub_video.ogv')) as Uint8Array }
          code = await f.exec(['-i', `src.${ext}`, '-an', '-vf', "scale='min(1280,iw)':-2,format=yuv420p", '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-g', '12', '-movflags', '+faststart', 'dub_video.mp4'])
          if (code !== 0) throw new Error('Video encode failed')
          return { name: 'dub_video.mp4', data: (await f.readFile('dub_video.mp4')) as Uint8Array }
        } finally {
          f.off('progress', h)
          for (const n of [`src.${ext}`, 'dub_video.ogv', 'dub_video.mp4']) await f.deleteFile(n).catch(() => {})
        }
      })
      setBusy({ p: 0.97, msg: 'Zipping…' })
      const coverBlob = cover ?? (await (async () => {
        v.currentTime = Math.min(duration / 3, 5)
        await new Promise((r) => v.addEventListener('seeked', r, { once: true }))
        return grabFrame(v, 960)
      })())
      const zip = buildPackZip({
        title: title || 'My dub pack',
        authors: author ? [author] : [],
        icon: { name: 'icon.png', data: new Uint8Array(await coverBlob.arrayBuffer()) },
        video: vid,
        backing: { name: '_backing_track.ogg', data: backingOgg },
        lines: outLines,
      })
      downloadBlob(new Blob([zip as BlobPart], { type: 'application/zip' }), `${safeName(title || 'pack')}.zip`)
      if (vid.name.endsWith('.mp4')) notify('Saved. The video is MP4 (works in DubDub; the original desktop game expects .ogv).', 'ok')
      if (addToLibrary) {
        setBusy({ p: 0.99, msg: 'Adding to your library…' })
        const p = await importPackZip(zip, { type: 'maker' }, { fallbackTitle: title, overwrite: true })
        await refreshPacks()
        await openPack(p.id)
      }
    } catch (e) {
      notify((e as Error).message, 'error')
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="mx-auto max-w-7xl p-4 md:p-8">
      <h1 className="text-3xl font-extrabold tracking-tight md:text-4xl">Pack maker</h1>
      <p className="mt-1 text-ink-300">Turn any clip you have rights to into a dub pack. It outputs the standard Choicer Voicer / GameBanana format, so you can share it there too.</p>

      {!file ? (
        <label className="mt-6 flex cursor-pointer flex-col items-center justify-center gap-3 rounded-3xl border-2 border-dashed border-ink-600 p-16 text-center hover:border-amber" data-own-drop onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); const f = e.dataTransfer.files[0]; if (f) load(f) }}>
          <Upload size={36} className="text-ink-400" />
          <p className="text-lg font-semibold">Choose a video (MP4, WebM, MOV, MKV)</p>
          <p className="text-sm text-ink-400">Processed locally in your browser. Nothing is uploaded.</p>
          <input type="file" accept="video/*,.mkv" hidden onChange={(e) => e.target.files?.[0] && load(e.target.files[0])} />
        </label>
      ) : (
        <div className="mt-6 grid gap-4 lg:grid-cols-[1fr_380px]">
          <div className="flex min-w-0 flex-col gap-3">
            <div className="panel overflow-hidden">
              <video ref={vRef} src={url ?? undefined} className="aspect-video w-full bg-black" controls playsInline />
            </div>
            <div className="panel p-3">
              <div className="mb-2 flex flex-wrap items-center gap-2 text-sm">
                <span className="tc text-ink-300">{fmtTime(t, true)}</span>
                <Button size="sm" variant="primary" onClick={autoDetect} disabled={!audio}>
                  <Wand2 size={14} /> Auto-detect lines
                </Button>
                <Button size="sm" onClick={() => addLine(t, Math.min(duration, t + 2))} disabled={!audio}>
                  <Plus size={14} /> Line at playhead
                </Button>
                <span className="ml-auto text-xs text-ink-400">
                  <Kbd>I</Kbd> mark in · <Kbd>O</Kbd> mark out · <Kbd>Space</Kbd> play · drag edges
                </span>
              </div>
              <div ref={wrap}>
                <canvas ref={cv} className="h-[120px] w-full cursor-pointer rounded-lg bg-ink-950" onPointerDown={onDown} onPointerMove={onMove} onPointerUp={() => (drag.current = null)} />
              </div>
              {!audio && busy && <p className="mt-2 text-sm text-ink-400">{busy.msg}</p>}
            </div>
            <div className="panel max-h-[480px] overflow-y-auto p-2">
              {!lines.length && <p className="p-4 text-sm text-ink-400">No lines yet. Use auto-detect, or mark in/out while watching.</p>}
              {lines.map((l, i) => (
                <div key={l.id} onClick={() => setSel(l.id)} className={`mb-1 grid grid-cols-[auto_1fr] gap-2 rounded-xl p-2 ${sel === l.id ? 'bg-ink-700' : 'hover:bg-ink-800'}`}>
                  <div className="flex flex-col items-center gap-1 pt-1">
                    <span className="tc text-xs text-ink-500">{i + 1}</span>
                    <button onClick={() => playSeg(l)} className="text-ink-300 hover:text-amber">
                      <Play size={14} />
                    </button>
                  </div>
                  <div className="grid gap-1.5 sm:grid-cols-[140px_1fr_auto]">
                    <input list="mk-chars" value={l.character} onChange={(e) => upd(l.id, { character: e.target.value })} className="h-8 rounded-lg border border-ink-600 bg-ink-850 px-2 text-sm" style={{ color: charColor(l.character) }} />
                    <input value={l.caption} onChange={(e) => upd(l.id, { caption: e.target.value })} placeholder="What do they say?" className="h-8 rounded-lg border border-ink-600 bg-ink-850 px-2 text-sm" />
                    <div className="flex items-center gap-1">
                      <input type="number" step={0.01} value={l.start} onChange={(e) => upd(l.id, { start: Number(e.target.value) })} className="tc h-8 w-20 rounded-lg border border-ink-600 bg-ink-850 px-1 text-xs" />
                      <input type="number" step={0.01} value={l.end} onChange={(e) => upd(l.id, { end: Number(e.target.value) })} className="tc h-8 w-20 rounded-lg border border-ink-600 bg-ink-850 px-1 text-xs" />
                      <button title="Set start to playhead" onClick={() => upd(l.id, { start: +t.toFixed(3) })} className="text-ink-400 hover:text-ink-100">
                        <CornerDownRight size={14} />
                      </button>
                      <button onClick={() => setLines((ls) => ls.filter((x) => x.id !== l.id))} className="text-ink-500 hover:text-rec">
                        <Trash2 size={14} />
                      </button>
                    </div>
                  </div>
                </div>
              ))}
              <datalist id="mk-chars">
                {[...new Set(lines.map((l) => l.character))].map((c) => (
                  <option key={c} value={c} />
                ))}
              </datalist>
            </div>
          </div>

          <div className="flex flex-col gap-3">
            <div className="panel flex flex-col gap-3 p-4">
              <label className="text-sm text-ink-300">
                Pack title
                <input value={title} onChange={(e) => setTitle(e.target.value)} className="mt-1 h-10 w-full rounded-xl border border-ink-600 bg-ink-800 px-3 text-ink-100" />
              </label>
              <label className="text-sm text-ink-300">
                Author
                <input value={author} onChange={(e) => setAuthor(e.target.value)} className="mt-1 h-10 w-full rounded-xl border border-ink-600 bg-ink-800 px-3 text-ink-100" />
              </label>
              <div className="flex items-center gap-3">
                {coverUrl ? <img src={coverUrl} className="h-16 w-28 rounded-lg object-cover" alt="" /> : <div className="flex h-16 w-28 items-center justify-center rounded-lg bg-ink-800 text-ink-500"><ImageIcon size={18} /></div>}
                <Button size="sm" onClick={useFrame}>
                  Use current frame as cover
                </Button>
              </div>
            </div>
            <div className="panel p-4">
              <p className="mb-1 text-sm font-semibold">Backing track (music & FX)</p>
              <p className="mb-2 text-xs text-ink-400">Best: a version of the clip without dialogue. Otherwise DubDub mutes the original audio wherever a line is.</p>
              <label className="flex cursor-pointer items-center gap-2 rounded-xl border border-dashed border-ink-600 p-2.5 text-sm text-ink-300 hover:border-ink-400">
                <Upload size={14} /> {backing ? 'Backing track loaded ✓' : 'Upload dialogue-free audio (optional)'}
                <input type="file" accept="audio/*" hidden onChange={async (e) => { const f = e.target.files?.[0]; if (f) setBacking(await decodeBlob(f, f.name)) }} />
              </label>
              {!backing && <Toggle label="Mute dialogue in the original audio" checked={muteDialogue} onChange={setMuteDialogue} />}
            </div>
            <div className="panel flex flex-col gap-2 p-4">
              <Button variant="primary" size="lg" disabled={!lines.length || !!busy} onClick={() => build(true)}>
                {busy ? <Loader2 size={18} className="animate-spin" /> : <Scissors size={18} />} Build & start dubbing
              </Button>
              <Button disabled={!lines.length || !!busy} onClick={() => build(false)}>
                <Package size={16} /> Just download the ZIP
              </Button>
              {busy && (
                <>
                  <p className="text-sm text-ink-300">{busy.msg}</p>
                  <Progress value={busy.p} />
                </>
              )}
              <Button variant="ghost" size="sm" onClick={() => { setFile(null); setAudio(null); setLines([]) }}>
                Start over with another video
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

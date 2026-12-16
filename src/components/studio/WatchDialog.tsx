import { useEffect, useRef, useState } from 'react'
import { Play, Square, Download, Share2, Film, Music, Layers, Archive, Loader2 } from 'lucide-react'
import { useStore } from '../../store'
import { engine } from '../../lib/engine'
import { useBlobUrl, useEngine } from '../../lib/hooks'
import { exportDub, exportSession, exportStems, type ExportFormat } from '../../lib/export'
import { downloadBlob, fmtTime, safeName, charColor } from '../../lib/util'
import { Button, Modal, Progress } from '../ui'

export default function WatchDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const pack = useStore((s) => s.pack)!
  const project = useStore((s) => s.project)!
  const takes = useStore((s) => s.takes)
  const notify = useStore((s) => s.notify)
  const videoUrl = useBlobUrl(open ? pack.videoKey : null)
  const icon = useBlobUrl(open ? pack.iconKey : null)
  const vRef = useRef<HTMLVideoElement>(null)
  useEngine()
  const [busy, setBusy] = useState<{ p: number; msg: string } | null>(null)
  const [result, setResult] = useState<{ blob: Blob; name: string; url: string } | null>(null)
  const recorded = pack.lines.filter((l) => project.lines[l.id]?.activeTakeId).length

  useEffect(() => {
    if (!open) return
    const prev = engine.video
    engine.stop()
    engine.attachVideo(vRef.current)
    return () => {
      engine.stop()
      engine.attachVideo(prev)
    }
  }, [open, videoUrl])

  useEffect(() => () => {
    if (result) URL.revokeObjectURL(result.url)
  }, [result])

  const t = engine.time
  const current = pack.lines.find((l) => t >= l.start && t < l.start + l.duration)
  const play = () => (engine.playing ? engine.stop() : engine.play(pack, project, takes, { from: engine.time >= pack.duration - 0.1 ? 0 : engine.time, useTakes: true }))

  const run = async (kind: 'video' | 'stems' | 'session', fmt: ExportFormat = 'mp4') => {
    engine.stop()
    setResult(null)
    setBusy({ p: 0, msg: 'Starting…' })
    try {
      let blob: Blob
      let name: string
      if (kind === 'video') {
        blob = await exportDub(pack, project, takes, fmt, (p, msg) => setBusy({ p, msg }))
        name = `${safeName(pack.title)} (DubDub).${fmt}`
      } else if (kind === 'stems') {
        setBusy({ p: 0.4, msg: 'Rendering stems…' })
        blob = await exportStems(pack, project, takes)
        name = `${safeName(pack.title)} stems.zip`
      } else {
        blob = await exportSession(pack, project, takes)
        name = `${safeName(pack.title)}.dubdub.zip`
      }
      setResult({ blob, name, url: URL.createObjectURL(blob) })
      downloadBlob(blob, name)
    } catch (e) {
      notify((e as Error).message, 'error')
    } finally {
      setBusy(null)
    }
  }

  const share = async () => {
    if (!result) return
    const file = new File([result.blob], result.name, { type: result.blob.type })
    try {
      if (navigator.canShare?.({ files: [file] })) await navigator.share({ files: [file], title: pack.title })
      else downloadBlob(result.blob, result.name)
    } catch {
      /* cancelled */
    }
  }

  return (
    <Modal open={open} onClose={onClose} title="Watch your dub" wide>
      <div className="grid gap-5 lg:grid-cols-[1fr_280px]">
        <div>
          <div className="relative aspect-video overflow-hidden rounded-xl bg-black">
            {videoUrl ? <video ref={vRef} src={videoUrl} className="h-full w-full object-contain" muted playsInline preload="auto" /> : icon && <img src={icon} className="h-full w-full object-contain" alt="" />}
            {current && (
              <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/85 to-transparent p-4 pt-10 text-center">
                <p className="text-xs font-bold tracking-widest uppercase" style={{ color: charColor(current.characters[0]) }}>
                  {current.characters.join(' & ')}
                </p>
                <p className="text-lg font-semibold">{current.caption}</p>
              </div>
            )}
            {!engine.playing && (
              <button onClick={play} className="absolute inset-0 flex items-center justify-center bg-black/30 transition hover:bg-black/20">
                <span className="flex h-16 w-16 items-center justify-center rounded-full bg-amber text-ink-950">
                  <Play size={28} fill="currentColor" />
                </span>
              </button>
            )}
          </div>
          <div className="mt-3 flex items-center gap-3">
            <Button size="sm" variant="primary" onClick={play}>
              {engine.playing ? <Square size={14} /> : <Play size={14} />} {engine.playing ? 'Stop' : 'Play'}
            </Button>
            <input type="range" className="flex-1" min={0} max={pack.duration} step={0.01} value={t} onChange={(e) => engine.seek(Number(e.target.value))} />
            <span className="tc text-xs text-ink-300">
              {fmtTime(t)} / {fmtTime(pack.duration)}
            </span>
          </div>
          {recorded < pack.lines.length && (
            <p className="mt-2 text-xs text-ink-400">
              {pack.lines.length - recorded} of {pack.lines.length} lines aren’t recorded yet. {project.guideForUnrecorded ? 'They play the original voice.' : 'They’re silent.'}
            </p>
          )}
        </div>
        <div className="flex flex-col gap-2">
          <p className="text-xs font-semibold tracking-widest text-ink-400 uppercase">Export</p>
          <Button variant="primary" disabled={!!busy} onClick={() => run('video', 'mp4')}>
            <Film size={16} /> MP4 video
          </Button>
          <Button disabled={!!busy} onClick={() => run('video', 'webm')}>
            <Film size={16} /> WebM video
          </Button>
          <Button disabled={!!busy} onClick={() => run('video', 'wav')}>
            <Music size={16} /> Audio mix (WAV)
          </Button>
          <Button disabled={!!busy} onClick={() => run('stems')}>
            <Layers size={16} /> Stems + cue sheet
          </Button>
          <Button disabled={!!busy} variant="outline" onClick={() => run('session')}>
            <Archive size={16} /> Back up session
          </Button>
          {busy && (
            <div className="mt-2 rounded-xl border border-ink-700 p-3">
              <p className="flex items-center gap-2 text-sm">
                <Loader2 size={14} className="animate-spin" /> {busy.msg}
              </p>
              <Progress value={busy.p} className="mt-2" />
              <p className="mt-2 text-[11px] text-ink-500">Rendering runs faster than real time — you can switch tabs.</p>
            </div>
          )}
          {result && (
            <div className="mt-2 flex gap-2">
              <Button size="sm" className="flex-1" onClick={() => downloadBlob(result.blob, result.name)}>
                <Download size={14} /> Save again
              </Button>
              <Button size="sm" className="flex-1" onClick={share}>
                <Share2 size={14} /> Share
              </Button>
            </div>
          )}
          <p className="mt-auto pt-3 text-[11px] leading-relaxed text-ink-500">
            Exports are free and watermark-free. Packs often contain copyrighted clips. Check you have the rights before posting publicly.
          </p>
        </div>
      </div>
    </Modal>
  )
}

import { useEffect, useRef } from 'react'
import { Play, Square } from 'lucide-react'
import { useStore } from '../../store'
import { engine } from '../../lib/engine'
import { useBlobUrl, useEngine } from '../../lib/hooks'
import { fmtTime, charColor } from '../../lib/util'
import { Button, Modal } from '../ui'
import ExportPanel from '../ExportPanel'

export default function WatchDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const pack = useStore((s) => s.pack)!
  const project = useStore((s) => s.project)!
  const takes = useStore((s) => s.takes)
  const videoUrl = useBlobUrl(open ? pack.videoKey : null)
  const icon = useBlobUrl(open ? pack.iconKey : null)
  const vRef = useRef<HTMLVideoElement>(null)
  useEngine()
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

  const t = engine.time
  const current = pack.lines.find((l) => t >= l.start && t < l.start + l.duration)
  const play = () => (engine.playing ? engine.stop() : engine.play(pack, project, takes, { from: engine.time >= pack.duration - 0.1 ? 0 : engine.time, useTakes: true }))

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
          <ExportPanel />
          <p className="mt-auto pt-3 text-[11px] leading-relaxed text-ink-500">
            Exports are free and watermark-free. Packs often contain copyrighted clips. Check you have the rights before posting publicly.
          </p>
        </div>
      </div>
    </Modal>
  )
}

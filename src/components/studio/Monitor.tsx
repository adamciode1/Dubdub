import { useEffect, useMemo, useRef, useState } from 'react'
import { useStore } from '../../store'
import { engine } from '../../lib/engine'
import { useBlobUrl, useEngine } from '../../lib/hooks'
import { bufferFor, voicedSegments } from '../../lib/audio'
import { charColor, fmtTime } from '../../lib/util'
import type { PackLine } from '../../lib/types'

/** Word timing for the rhythmo band: spread words across the voiced parts of the original line. */
function useWordTimes(lines: PackLine[]) {
  const [map, setMap] = useState<Map<string, { w: string; t0: number; t1: number }[]>>(new Map())
  useEffect(() => {
    let alive = true
    ;(async () => {
      const m = new Map<string, { w: string; t0: number; t1: number }[]>()
      for (const l of lines) {
        const words = l.caption.replace(/[“”"]/g, '').split(/\s+/).filter(Boolean)
        if (!words.length) continue
        let segs: [number, number][] = [[0, l.duration]]
        if (l.audioKey)
          try {
            const s = voicedSegments(await bufferFor(l.audioKey))
            if (s.length) segs = s
          } catch {
            /* fall back */
          }
        const total = segs.reduce((a, s) => a + s[1] - s[0], 0) || l.duration
        const weights = words.map((w) => Math.max(2, w.length))
        const wsum = weights.reduce((a, b) => a + b, 0)
        let acc = 0
        const toTime = (frac: number) => {
          let rem = frac * total
          for (const s of segs) {
            const len = s[1] - s[0]
            if (rem <= len) return s[0] + rem
            rem -= len
          }
          return segs[segs.length - 1][1]
        }
        m.set(
          l.id,
          words.map((w, i) => {
            const a = acc / wsum
            acc += weights[i]
            return { w, t0: l.start + toTime(a), t1: l.start + toTime(acc / wsum) }
          }),
        )
      }
      if (alive) setMap(m)
    })()
    return () => {
      alive = false
    }
  }, [lines])
  return map
}

function Rhythmo({ lines, words, time, activeId }: { lines: PackLine[]; words: Map<string, { w: string; t0: number; t1: number }[]>; time: number; activeId: string }) {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const c = ref.current
    if (!c) return
    const dpr = devicePixelRatio || 1
    const W = c.clientWidth
    const H = c.clientHeight
    if (c.width !== W * dpr) {
      c.width = W * dpr
      c.height = H * dpr
    }
    const g = c.getContext('2d')!
    g.setTransform(dpr, 0, 0, dpr, 0, 0)
    g.clearRect(0, 0, W, H)
    const pps = 180 // pixels per second
    const bar = W * 0.25
    const x = (t: number) => bar + (t - time) * pps
    g.font = '600 20px "Bricolage Grotesque", sans-serif'
    g.textBaseline = 'middle'
    for (const l of lines) {
      if (x(l.start + l.duration) < -50 || x(l.start) > W + 50) continue
      const col = charColor(l.characters[0])
      const active = l.id === activeId
      g.globalAlpha = active ? 1 : 0.45
      g.fillStyle = col + '22'
      g.fillRect(x(l.start), 6, l.duration * pps, H - 12)
      g.fillStyle = col
      g.fillRect(x(l.start), 6, 3, H - 12)
      const ws = words.get(l.id)
      if (ws) {
        let cursor = -Infinity
        const space = g.measureText(' ').width
        for (const w of ws) {
          const said = time >= w.t0
          g.fillStyle = said ? col : '#e6e8ef'
          // stretch a word across its time slot (rhythmo style), never squash it
          const slot = (w.t1 - w.t0) * pps
          const tw = g.measureText(w.w).width
          const sx = Math.max(1, Math.min(1.5, (slot - space) / tw))
          const x0 = Math.max(x(w.t0) + 4, cursor + space)
          g.save()
          g.translate(x0, H / 2)
          g.scale(sx, 1)
          g.fillText(w.w, 0, 0)
          g.restore()
          cursor = x0 + tw * sx
        }
      }
    }
    g.globalAlpha = 1
    g.fillStyle = '#ff3b30'
    g.fillRect(bar - 1, 0, 2, H)
  })
  return <canvas ref={ref} className="h-12 w-full" />
}

export default function Monitor({ line, showRhythmo }: { line: PackLine; showRhythmo?: boolean }) {
  const pack = useStore((s) => s.pack)!
  const settings = useStore((s) => s.settings)
  const videoUrl = useBlobUrl(pack.videoKey)
  const imageUrl = useBlobUrl(line.imageKey ?? pack.iconKey)
  const vRef = useRef<HTMLVideoElement>(null)
  useEngine()
  const time = engine.time
  const words = useWordTimes(pack.lines)

  useEffect(() => {
    engine.attachVideo(vRef.current)
    return () => engine.attachVideo(null)
  }, [videoUrl])

  // park the playhead at the line when idle
  useEffect(() => {
    if (!engine.playing) engine.seek(line.start)
  }, [line.id, line.start])

  const current = useMemo(() => pack.lines.find((l) => time >= l.start && time < l.start + l.duration) ?? null, [pack.lines, time])
  const shown = engine.playing ? current : line
  const lineProg = shown ? Math.max(0, Math.min(1, (time - shown.start) / shown.duration)) : 0
  const untilLine = line.start - time
  const showCount = engine.recording && engine.phase === 'preroll' && untilLine <= 3.05 && untilLine > 0
  const recLive = engine.recording && engine.phase !== 'preroll'

  return (
    <div className="panel overflow-hidden">
      <div className="relative aspect-video bg-black">
        {videoUrl ? (
          <video ref={vRef} src={videoUrl} className="h-full w-full object-contain" muted playsInline preload="auto" />
        ) : (
          imageUrl && <img src={imageUrl} alt="" className="h-full w-full object-contain" />
        )}
        <div className="scanlines pointer-events-none absolute inset-0" />
        <div className="tc absolute top-3 left-3 rounded-md bg-black/60 px-2 py-1 text-xs text-ink-200">{fmtTime(time, true)}</div>
        {engine.recording && (
          <div className={`absolute top-3 right-3 flex items-center gap-2 rounded-md px-2.5 py-1 text-xs font-bold ${recLive ? 'bg-rec text-white' : 'bg-black/60 text-rec'}`}>
            <span className={`h-2.5 w-2.5 rounded-full bg-current ${recLive ? 'rec-pulse' : ''}`} />
            {recLive ? 'REC' : 'PRE-ROLL'}
          </div>
        )}
        {showCount && (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
            <span key={Math.ceil(untilLine)} className="fade-in text-8xl font-extrabold text-white/90 drop-shadow-[0_4px_24px_rgba(0,0,0,.8)]">
              {Math.ceil(untilLine)}
            </span>
          </div>
        )}
        {shown && (
          <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/90 via-black/60 to-transparent px-4 pt-10 pb-4 text-center md:px-10">
            <p className="mb-1 text-xs font-bold tracking-widest uppercase" style={{ color: charColor(shown.characters[0]) }}>
              {shown.characters.join(' & ')}
            </p>
            <p className="relative text-lg leading-snug font-semibold md:text-2xl">
              <span className="text-white/45">{shown.caption}</span>
              <span
                className="absolute inset-0 overflow-hidden text-white"
                style={{ clipPath: `inset(0 ${100 - lineProg * 100}% 0 0)`, color: shown.id === line.id && engine.recording ? '#ffb020' : undefined }}
              >
                {shown.caption}
              </span>
            </p>
          </div>
        )}
      </div>
      {(showRhythmo ?? settings.rhythmo) && (
        <div className="border-t border-ink-700 bg-ink-950">
          <Rhythmo lines={pack.lines} words={words} time={time} activeId={line.id} />
        </div>
      )}
    </div>
  )
}

import { useEffect, useRef } from 'react'
import { Wand2 } from 'lucide-react'
import { useStore } from '../../store'
import { useBuffer, useElementWidth, useEngine } from '../../lib/hooks'
import { peaks } from '../../lib/audio'
import { editFor } from '../../lib/mixer'
import { engine } from '../../lib/engine'
import type { PackLine, Take } from '../../lib/types'
import { autoAlignOffset, scoreTake } from '../../lib/takes'
import { useState } from 'react'

function drawWave(g: CanvasRenderingContext2D, pk: Float32Array, x0: number, w: number, H: number, color: string, alpha: number) {
  const n = pk.length / 2
  let mx = 0.0001
  for (let i = 0; i < pk.length; i++) mx = Math.max(mx, Math.abs(pk[i]))
  g.fillStyle = color
  g.globalAlpha = alpha
  const mid = H / 2
  for (let i = 0; i < n; i++) {
    const x = x0 + (i / n) * w
    const a = (pk[i * 2] / mx) * mid * 0.9
    const b = (pk[i * 2 + 1] / mx) * mid * 0.9
    g.fillRect(x, mid - b, Math.max(1, w / n), Math.max(1, b - a))
  }
  g.globalAlpha = 1
}

export default function WaveCompare({ line, take }: { line: PackLine; take: Take | null }) {
  const project = useStore((s) => s.project)
  const updateLine = useStore((s) => s.updateLine)
  const commit = useStore((s) => s.commitHistory)
  const edit = editFor(project, line.id)
  const orig = useBuffer(line.audioKey)
  const tb = useBuffer(take?.blobKey)
  const wrap = useRef<HTMLDivElement>(null)
  const ref = useRef<HTMLCanvasElement>(null)
  const W = useElementWidth(wrap)
  const H = 96
  useEngine()
  const [score, setScore] = useState<{ score: number; lagMs: number } | null>(null)

  const winStart = line.start - 0.6
  const winEnd = line.start + Math.max(line.duration, take ? edit.offset + take.duration : 0) + 0.8
  const pps = W / (winEnd - winStart)

  useEffect(() => {
    if (!take) return setScore(null)
    let alive = true
    scoreTake(line, take, edit).then((s) => alive && setScore(s))
    return () => {
      alive = false
    }
  }, [line, take, edit.offset, edit.trimIn, edit.trimOut]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const c = ref.current
    if (!c || !W) return
    const dpr = devicePixelRatio || 1
    c.width = W * dpr
    c.height = H * dpr
    const g = c.getContext('2d')!
    g.setTransform(dpr, 0, 0, dpr, 0, 0)
    g.clearRect(0, 0, W, H)
    g.fillStyle = '#ffffff08'
    g.fillRect((line.start - winStart) * pps, 0, line.duration * pps, H)
    g.fillStyle = '#ffffff10'
    g.fillRect(0, H / 2, W, 1)
    if (orig) drawWave(g, peaks(orig, Math.max(50, Math.floor(line.duration * pps / 2))), (line.start - winStart) * pps, orig.duration * pps, H, '#7aa2ff', 0.75)
    if (tb && take) {
      const clipStart = line.start + edit.offset + edit.trimIn
      const len = tb.duration - edit.trimIn - edit.trimOut
      // handles (trimmed parts) faint
      drawWave(g, peaks(tb, Math.max(50, Math.floor((tb.duration * pps) / 2))), (line.start + edit.offset - winStart) * pps, tb.duration * pps, H, '#38e1b0', 0.15)
      drawWave(g, peaks(tb, Math.max(50, Math.floor((len * pps) / 2)), edit.trimIn, tb.duration - edit.trimOut), (clipStart - winStart) * pps, len * pps, H, '#38e1b0', 0.8)
    }
    const t = engine.time
    if (t >= winStart && t <= winEnd) {
      g.fillStyle = '#ffb020'
      g.fillRect((t - winStart) * pps, 0, 1.5, H)
    }
  })

  // drag the take to slip it
  const drag = useRef<{ x: number; off: number } | null>(null)
  const onDown = (e: React.PointerEvent) => {
    if (!take) return
    commit()
    drag.current = { x: e.clientX, off: edit.offset }
    ;(e.target as HTMLElement).setPointerCapture(e.pointerId)
  }
  const onMove = (e: React.PointerEvent) => {
    if (!drag.current) return
    const dx = (e.clientX - drag.current.x) / pps
    updateLine(line.id, { offset: +(drag.current.off + dx * (e.shiftKey ? 0.2 : 1)).toFixed(3) }, { history: false })
  }
  const onUp = () => (drag.current = null)

  const align = async () => {
    if (!take) return
    const r = await autoAlignOffset(line, take, edit)
    if (r) updateLine(line.id, { offset: +r.offset.toFixed(3) })
  }

  return (
    <div className="panel p-3">
      <div className="mb-2 flex flex-wrap items-center gap-3 text-xs">
        <span className="flex items-center gap-1.5 text-orig">
          <span className="h-2 w-2 rounded-full bg-orig" /> Original
        </span>
        <span className="flex items-center gap-1.5 text-take">
          <span className="h-2 w-2 rounded-full bg-take" /> Your take {take && <span className="text-ink-500">(drag to slip · Shift = fine)</span>}
        </span>
        <span className="ml-auto flex items-center gap-3">
          {score && (
            <>
              <span className="tc text-ink-300">
                {Math.abs(score.lagMs) < 40 ? 'on time' : score.lagMs > 0 ? `${score.lagMs} ms early` : `${-score.lagMs} ms late`}
              </span>
              <span className="rounded-md bg-ink-700 px-2 py-0.5 font-bold">
                Match <span className={score.score > 70 ? 'text-take' : score.score > 45 ? 'text-amber' : 'text-rec'}>{score.score}%</span>
              </span>
            </>
          )}
          <button onClick={align} disabled={!take} className="flex items-center gap-1 rounded-md px-2 py-0.5 text-amber hover:bg-amber/10 disabled:opacity-30" title="Line your take up with the original (cross-correlation)">
            <Wand2 size={13} /> Auto-align
          </button>
        </span>
      </div>
      <div ref={wrap} className="relative">
        <canvas
          ref={ref}
          style={{ height: H }}
          className={`w-full ${take ? 'cursor-ew-resize' : ''}`}
          onPointerDown={onDown}
          onPointerMove={onMove}
          onPointerUp={onUp}
          onPointerCancel={onUp}
        />
        {!take && <p className="pointer-events-none absolute inset-0 flex items-center justify-center text-sm text-ink-400">Record a take to compare it with the original</p>}
      </div>
    </div>
  )
}

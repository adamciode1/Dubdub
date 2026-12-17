import { memo, useEffect, useMemo, useRef, useState } from 'react'
import { MousePointer2, PenLine, Undo2, Redo2, ZoomIn, ZoomOut, VolumeX, Volume2, Wand2 } from 'lucide-react'
import { useStore } from '../../store'
import { useBuffer, useEngine } from '../../lib/hooks'
import { peaks } from '../../lib/audio'
import { editFor, planClips, valueAt } from '../../lib/mixer'
import { engine } from '../../lib/engine'
import { charColor, clamp, fmtTime } from '../../lib/util'
import type { Keyframe, LineEdit, PackLine, Take } from '../../lib/types'
import { autoAlignOffset } from '../../lib/takes'
import { IconBtn, Slider } from '../ui'

const TRACK_H = 64
const HEAD_W = 132

const ClipWave = memo(function ClipWave({ bufferKey, from, to, width, color }: { bufferKey: string; from: number; to?: number; width: number; color: string }) {
  const buf = useBuffer(bufferKey)
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const c = ref.current
    if (!c || !buf || width < 2) return
    const dpr = devicePixelRatio || 1
    const w = Math.min(8000, Math.ceil(width))
    c.width = w * dpr
    c.height = TRACK_H * dpr
    const g = c.getContext('2d')!
    g.setTransform(dpr, 0, 0, dpr, 0, 0)
    const n = Math.max(10, Math.floor(w / 2))
    const pk = peaks(buf, n, from, to ?? buf.duration)
    let mx = 0.0001
    for (const v of pk) mx = Math.max(mx, Math.abs(v))
    g.fillStyle = color
    const mid = TRACK_H / 2
    for (let i = 0; i < n; i++) {
      const a = (pk[i * 2] / mx) * mid * 0.85
      const b = (pk[i * 2 + 1] / mx) * mid * 0.85
      g.fillRect((i / n) * w, mid - b, Math.max(1, w / n - 0.5), Math.max(1, b - a))
    }
  }, [buf, from, to, width, color])
  return <canvas ref={ref} className="pointer-events-none absolute inset-0 h-full w-full" />
})

function Envelope({
  env,
  length,
  pps,
  onChange,
  onCommit,
  editable,
  color,
  origin = 0,
}: {
  origin?: number
  env: Keyframe[]
  length: number
  pps: number
  onChange: (e: Keyframe[]) => void
  onCommit: () => void
  editable: boolean
  color: string
}) {
  const H = TRACK_H
  const yOf = (v: number) => H - 4 - (v / 2) * (H - 8)
  const vOf = (y: number) => clamp(((H - 4 - y) / (H - 8)) * 2, 0, 2)
  const pts = env.length ? env : [{ t: 0, v: 1 }]
  const path = [
    `M0,${yOf(valueAt(env, origin))}`,
    ...pts.filter((k) => k.t > origin && k.t < origin + length).map((k) => `L${(k.t - origin) * pps},${yOf(k.v)}`),
    `L${length * pps},${yOf(valueAt(env, origin + length))}`,
  ].join(' ')
  const drag = useRef<number | null>(null)
  const svgRef = useRef<SVGSVGElement>(null)
  const local = (e: React.PointerEvent) => {
    const r = svgRef.current!.getBoundingClientRect()
    return { t: origin + clamp((e.clientX - r.left) / pps, 0, length), v: vOf(e.clientY - r.top) }
  }
  return (
    <svg
      ref={svgRef}
      className={`absolute inset-0 h-full w-full ${editable ? 'cursor-crosshair' : 'pointer-events-none'}`}
      onPointerDown={(e) => {
        if (!editable || e.button !== 0) return
        e.stopPropagation()
        const p = local(e)
        onCommit()
        const next = [...env, { t: +p.t.toFixed(3), v: +p.v.toFixed(3) }].sort((a, b) => a.t - b.t)
        drag.current = next.findIndex((k) => k.t === +p.t.toFixed(3))
        onChange(next)
        ;(e.currentTarget as Element).setPointerCapture(e.pointerId)
      }}
      onPointerMove={(e) => {
        if (drag.current == null) return
        const p = local(e)
        const next = env.map((k, i) => (i === drag.current ? { t: +p.t.toFixed(3), v: +p.v.toFixed(3) } : k))
        const moved = next[drag.current]
        next.sort((a, b) => a.t - b.t)
        drag.current = next.indexOf(moved)
        onChange(next)
      }}
      onPointerUp={() => (drag.current = null)}
      onDoubleClick={(e) => {
        // pointer capture routes the double-click here, so hit-test the nearest point
        if (!editable) return
        e.stopPropagation()
        const r = svgRef.current!.getBoundingClientRect()
        const x = e.clientX - r.left
        const y = e.clientY - r.top
        let best = -1
        let bd = 12
        env.forEach((k, j) => {
          const dd = Math.hypot((k.t - origin) * pps - x, yOf(k.v) - y)
          if (dd < bd) (bd = dd), (best = j)
        })
        drag.current = null
        if (best >= 0) onChange(env.filter((_, j) => j !== best))
      }}
    >
      <line x1={0} x2={length * pps} y1={yOf(1)} y2={yOf(1)} stroke="#ffffff22" strokeDasharray="3 3" />
      <path d={path} fill="none" stroke={color} strokeWidth={1.5} />
      {editable &&
        env.map((k, i) => (
          <circle
            key={i}
            cx={(k.t - origin) * pps}
            cy={yOf(k.v)}
            r={4.5}
            fill={color}
            stroke="#0b0c10"
            strokeWidth={1.5}
            className="cursor-move"
            onPointerDown={(e) => {
              e.stopPropagation()
              if (e.button !== 0) return
              if (e.altKey) {
                onCommit()
                onChange(env.filter((_, j) => j !== i))
                return
              }
              onCommit()
              drag.current = i
              ;(svgRef.current as Element).setPointerCapture(e.pointerId)
            }}
            onContextMenu={(e) => {
              e.preventDefault()
              e.stopPropagation()
              onCommit()
              onChange(env.filter((_, j) => j !== i))
            }}
          >
            <title>{`${Math.round(20 * Math.log10(Math.max(0.0001, k.v)))} dB · double-click or right-click to delete`}</title>
          </circle>
        ))}
    </svg>
  )
}

type DragMode = 'slip' | 'trimL' | 'trimR'

function TakeClip({ line, take, edit, pps, tool, selected, lane, choked = 0 }: { line: PackLine; take: Take; edit: LineEdit; pps: number; tool: 'select' | 'env'; selected: boolean; lane: number; choked?: number }) {
  const updateLine = useStore((s) => s.updateLine)
  const commit = useStore((s) => s.commitHistory)
  const selectLine = useStore((s) => s.selectLine)
  const color = charColor(line.characters[0])
  const start = line.start + edit.offset + edit.trimIn
  const len = Math.max(0.02, take.duration - edit.trimIn - edit.trimOut)
  const drag = useRef<{ mode: DragMode; x: number; e: LineEdit } | null>(null)

  const down = (mode: DragMode) => (ev: React.PointerEvent) => {
    ev.stopPropagation()
    selectLine(line.id)
    if (tool === 'env' && mode === 'slip') return
    commit()
    drag.current = { mode, x: ev.clientX, e: { ...edit } }
    ;(ev.currentTarget as Element).setPointerCapture(ev.pointerId)
  }
  const move = (ev: React.PointerEvent) => {
    const d = drag.current
    if (!d) return
    const dt = ((ev.clientX - d.x) / pps) * (ev.shiftKey ? 0.2 : 1)
    if (d.mode === 'slip') updateLine(line.id, { offset: +(d.e.offset + dt).toFixed(3) }, { history: false })
    else if (d.mode === 'trimL') {
      const trimIn = clamp(d.e.trimIn + dt, 0, take.duration - d.e.trimOut - 0.05)
      updateLine(line.id, { trimIn: +trimIn.toFixed(3) }, { history: false })
    } else {
      const trimOut = clamp(d.e.trimOut - dt, 0, take.duration - d.e.trimIn - 0.05)
      updateLine(line.id, { trimOut: +trimOut.toFixed(3) }, { history: false })
    }
  }
  const up = () => (drag.current = null)

  return (
    <div
      className={`absolute overflow-hidden rounded-lg border ${selected ? 'z-10 ring-2 ring-amber' : ''} ${edit.muted ? 'opacity-40' : ''}`}
      style={{ left: start * pps, width: len * pps, top: lane * TRACK_H + 4, height: TRACK_H - 8, background: color + '26', borderColor: color + '99' }}
      onPointerDown={down('slip')}
      onPointerMove={move}
      onPointerUp={up}
      title={`${line.characters.join(' & ')}: ${line.caption}`}
    >
      <ClipWave bufferKey={take.blobKey} from={edit.trimIn} to={take.duration - edit.trimOut} width={len * pps} color={color + 'cc'} />
      {edit.fadeIn > 0 && <div className="pointer-events-none absolute top-0 left-0 h-full bg-gradient-to-r from-ink-950/70" style={{ width: edit.fadeIn * pps }} />}
      {edit.fadeOut > 0 && <div className="pointer-events-none absolute top-0 right-0 h-full bg-gradient-to-l from-ink-950/70" style={{ width: edit.fadeOut * pps }} />}
      <Envelope
        origin={edit.trimIn}
        env={edit.envelope}
        length={len}
        pps={pps}
        color="#ffb020"
        editable={tool === 'env'}
        onCommit={commit}
        onChange={(env) => updateLine(line.id, { envelope: env }, { history: false })}
      />
      {choked > 0.005 && (
        <div
          className="pointer-events-none absolute top-0 right-0 h-full bg-ink-950/60"
          style={{ width: Math.min(len, choked) * pps, backgroundImage: 'repeating-linear-gradient(135deg, #ff3b3055 0 3px, transparent 3px 7px)' }}
          title="Not played: this character’s next line starts here"
        />
      )}
      <span className="pointer-events-none absolute top-0.5 left-1.5 truncate text-[10px] font-semibold text-ink-100/90" style={{ maxWidth: len * pps - 8 }}>
        {line.caption}
      </span>
      {tool === 'select' && (
        <>
          <div className="absolute top-0 left-0 h-full w-2 cursor-col-resize hover:bg-white/20" onPointerDown={down('trimL')} onPointerMove={move} onPointerUp={up} />
          <div className="absolute top-0 right-0 h-full w-2 cursor-col-resize hover:bg-white/20" onPointerDown={down('trimR')} onPointerMove={move} onPointerUp={up} />
        </>
      )}
    </div>
  )
}

function GhostClip({ line, pps, selected, lane }: { line: PackLine; pps: number; selected: boolean; lane: number }) {
  const selectLine = useStore((s) => s.selectLine)
  const color = charColor(line.characters[0])
  return (
    <div
      onPointerDown={(e) => {
        e.stopPropagation()
        selectLine(line.id)
      }}
      className={`absolute cursor-pointer overflow-hidden rounded-lg border border-dashed ${selected ? 'z-10 ring-2 ring-amber' : ''}`}
      style={{ left: line.start * pps, width: Math.max(4, line.duration * pps), top: lane * TRACK_H + 4, height: TRACK_H - 8, borderColor: color + '66' }}
      title={`Not recorded — original plays here\n${line.caption}`}
    >
      {line.audioKey && <ClipWave bufferKey={line.audioKey} from={0} width={line.duration * pps} color={'#7aa2ff40'} />}
      <span className="pointer-events-none absolute top-0.5 left-1.5 truncate text-[10px] text-ink-400" style={{ maxWidth: line.duration * pps - 8 }}>
        {line.caption}
      </span>
    </div>
  )
}

function TimeReadout() {
  useEngine()
  return <span className="tc mr-2 text-xs text-ink-400">{fmtTime(engine.time, true)}</span>
}

/** The only part of the timeline that re-renders every frame. */
function Playhead({ pps, scroller }: { pps: number; scroller: React.RefObject<HTMLDivElement | null> }) {
  useEngine()
  const t = engine.time
  useEffect(() => {
    const s = scroller.current
    if (!s || !engine.playing) return
    const x = t * pps
    if (x < s.scrollLeft + 40 || x > s.scrollLeft + s.clientWidth - HEAD_W - 60) s.scrollLeft = Math.max(0, x - 120)
  }, [t, pps, scroller])
  return (
    <div className="pointer-events-none absolute top-0 bottom-0 z-20 w-px bg-amber" style={{ left: HEAD_W + t * pps }}>
      <div className="absolute -top-0 -left-[5px] h-0 w-0 border-x-[5px] border-t-[7px] border-x-transparent border-t-amber" />
    </div>
  )
}

export default function Timeline() {
  const pack = useStore((s) => s.pack)!
  const project = useStore((s) => s.project)!
  const takes = useStore((s) => s.takes)
  const selected = useStore((s) => s.selectedLineId)
  const updateProject = useStore((s) => s.updateProject)
  const updateLine = useStore((s) => s.updateLine)
  const commit = useStore((s) => s.commitHistory)
  const undo = useStore((s) => s.undo)
  const redo = useStore((s) => s.redo)
  const canUndo = useStore((s) => s.history.length > 0)
  const canRedo = useStore((s) => s.future.length > 0)
  const [pps, setPps] = useState(80)
  const [tool, setTool] = useState<'select' | 'env'>('select')
  const scroller = useRef<HTMLDivElement>(null)
  const takeById = useMemo(() => new Map(takes.map((x) => [x.id, x])), [takes])
  // tails the mixer cuts because the same character's next line starts there (shown hatched)
  const choked = useMemo(() => {
    const m = new Map<string, number>()
    for (const c of planClips(pack, project, takes, { from: 0, useTakes: true })) if (c.choked) m.set(c.lineId, c.choked)
    return m
  }, [pack, project, takes])
  const tracks = useMemo(() => {
    const names = pack.characters.length ? pack.characters : ['Voices']
    return names.map((n) => ({ name: n, lines: pack.lines.filter((l) => (pack.characters.length ? l.characters[0] === n : true)) }))
  }, [pack])
  const orphan = pack.characters.length ? pack.lines.filter((l) => !l.characters.length) : []
  const width = (pack.duration + 2) * pps


  const seekFromEvent = (e: React.PointerEvent) => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
    engine.seek(clamp((e.clientX - r.left) / pps, 0, pack.duration))
  }

  const muteChar = (name: string, mute: boolean) => {
    commit()
    for (const l of pack.lines) if (l.characters[0] === name) updateLine(l.id, { muted: mute }, { history: false })
  }

  const alignAll = async () => {
    commit()
    for (const l of pack.lines) {
      const e = editFor(project, l.id)
      const tk = e.activeTakeId ? takeById.get(e.activeTakeId) : undefined
      if (!tk) continue
      const r = await autoAlignOffset(l, tk, e)
      if (r && r.corr > 0.2) updateLine(l.id, { offset: +r.offset.toFixed(3) }, { history: false })
    }
  }

  const ticks = []
  const step = pps > 160 ? 0.5 : pps > 60 ? 1 : pps > 25 ? 5 : 10
  for (let s = 0; s <= pack.duration + 2; s += step) ticks.push(s)

  const backingEnv = project.backing.envelope

  return (
    <div className="panel flex flex-col overflow-hidden">
      <div className="flex flex-wrap items-center gap-1 border-b border-ink-700 px-2 py-1.5">
        <span className="mr-2 pl-1 text-xs font-semibold tracking-widest text-ink-400 uppercase">Pro timeline</span>
        <IconBtn active={tool === 'select'} onClick={() => setTool('select')} title="Select / slip / trim (V)">
          <MousePointer2 size={16} />
        </IconBtn>
        <IconBtn active={tool === 'env'} onClick={() => setTool('env')} title="Volume keyframes (E) — click to add, drag to move, double-click to delete">
          <PenLine size={16} />
        </IconBtn>
        <div className="mx-1 h-5 w-px bg-ink-700" />
        <IconBtn disabled={!canUndo} onClick={undo} title="Undo (Ctrl+Z)">
          <Undo2 size={16} />
        </IconBtn>
        <IconBtn disabled={!canRedo} onClick={redo} title="Redo (Ctrl+Shift+Z)">
          <Redo2 size={16} />
        </IconBtn>
        <div className="mx-1 h-5 w-px bg-ink-700" />
        <button onClick={alignAll} className="flex h-9 items-center gap-1.5 rounded-lg px-2 text-sm text-amber hover:bg-amber/10" title="Auto-align every recorded line to its original">
          <Wand2 size={15} /> Align all
        </button>
        <div className="ml-auto flex items-center gap-1">
          <TimeReadout />
          <IconBtn onClick={() => setPps((p) => Math.max(10, p / 1.4))} title="Zoom out (-)">
            <ZoomOut size={16} />
          </IconBtn>
          <input type="range" min={10} max={400} value={pps} onChange={(e) => setPps(Number(e.target.value))} className="w-24" />
          <IconBtn onClick={() => setPps((p) => Math.min(400, p * 1.4))} title="Zoom in (+)">
            <ZoomIn size={16} />
          </IconBtn>
        </div>
      </div>

      <div
        ref={scroller}
        className="relative overflow-x-auto overflow-y-hidden"
        onWheel={(e) => {
          if (e.ctrlKey || e.metaKey) {
            e.preventDefault()
            setPps((p) => clamp(p * (e.deltaY > 0 ? 0.9 : 1.1), 10, 400))
          }
        }}
      >
        <div style={{ width: width + HEAD_W }} className="relative">
          {/* ruler */}
          <div className="sticky top-0 z-10 flex h-6 border-b border-ink-700 bg-ink-900">
            <div className="sticky left-0 z-20 shrink-0 bg-ink-900" style={{ width: HEAD_W }} />
            <div className="relative flex-1 cursor-pointer" onPointerDown={seekFromEvent} onPointerMove={(e) => e.buttons === 1 && seekFromEvent(e)}>
              {ticks.map((s) => (
                <div key={s} className="absolute top-0 h-full border-l border-ink-700" style={{ left: s * pps }}>
                  <span className="tc absolute top-1 left-1 text-[9px] text-ink-400">{fmtTime(s)}</span>
                </div>
              ))}
            </div>
          </div>

          {[...tracks, ...(orphan.length ? [{ name: 'Other', lines: orphan }] : [])].map((tr) => {
            const allMuted = tr.lines.every((l) => project.lines[l.id]?.muted)
            // stack overlapping clips of the same character into sub-lanes
            const spans = tr.lines.map((l) => {
              const e = editFor(project, l.id)
              const tk = e.activeTakeId ? takeById.get(e.activeTakeId) : undefined
              const a = tk ? l.start + e.offset + e.trimIn : l.start
              const z = tk ? a + Math.max(0.02, tk.duration - e.trimIn - e.trimOut) - (choked.get(l.id) ?? 0) : l.start + l.duration
              return { l, e, tk, a, z }
            })
            const laneEnds: number[] = []
            const lanes = new Map<string, number>()
            for (const sp of [...spans].sort((x, y) => x.a - y.a)) {
              let k = laneEnds.findIndex((end) => end <= sp.a + 0.001)
              if (k < 0) k = laneEnds.push(0) - 1
              laneEnds[k] = sp.z
              lanes.set(sp.l.id, k)
            }
            const nLanes = Math.max(1, laneEnds.length)
            return (
              <div key={tr.name} className="flex border-b border-ink-800" style={{ height: TRACK_H * nLanes }}>
                <div className="sticky left-0 z-10 flex shrink-0 items-center gap-2 border-r border-ink-700 bg-ink-850 px-2" style={{ width: HEAD_W }}>
                  <span className="h-6 w-1.5 rounded-full" style={{ background: charColor(tr.name) }} />
                  <span className="min-w-0 flex-1 truncate text-xs font-semibold">{tr.name}</span>
                  <button onClick={() => muteChar(tr.name, !allMuted)} className={allMuted ? 'text-rec' : 'text-ink-400 hover:text-ink-100'} title="Mute track">
                    {allMuted ? <VolumeX size={14} /> : <Volume2 size={14} />}
                  </button>
                </div>
                <div className="relative flex-1" onPointerDown={seekFromEvent}>
                  {spans.map(({ l, e, tk }) =>
                    tk ? (
                      <TakeClip key={l.id} line={l} take={tk} edit={e} pps={pps} tool={tool} selected={selected === l.id} lane={lanes.get(l.id) ?? 0} choked={choked.get(l.id) ?? 0} />
                    ) : (
                      <GhostClip key={l.id} line={l} pps={pps} selected={selected === l.id} lane={lanes.get(l.id) ?? 0} />
                    ),
                  )}
                  {nLanes > 1 && <span className="pointer-events-none absolute top-1 right-2 text-[9px] text-ink-500">{nLanes} overlapping lanes</span>}
                </div>
              </div>
            )
          })}

          {pack.backingKey && (
            <div className="flex border-b border-ink-800" style={{ height: TRACK_H }}>
              <div className="sticky left-0 z-10 flex shrink-0 items-center gap-2 border-r border-ink-700 bg-ink-850 px-2" style={{ width: HEAD_W }}>
                <span className="h-6 w-1.5 rounded-full bg-ink-400" />
                <span className="flex-1 text-xs font-semibold">Music & FX</span>
                <button
                  onClick={() => updateProject({ backing: { ...project.backing, muted: !project.backing.muted } })}
                  className={project.backing.muted ? 'text-rec' : 'text-ink-400 hover:text-ink-100'}
                  title="Mute backing track"
                >
                  {project.backing.muted ? <VolumeX size={14} /> : <Volume2 size={14} />}
                </button>
              </div>
              <div className="relative flex-1" onPointerDown={tool === 'select' ? seekFromEvent : undefined}>
                <div className="absolute top-1 bottom-1 left-0 rounded-lg bg-ink-700/40" style={{ width: pack.duration * pps }}>
                  <ClipWave bufferKey={pack.backingKey} from={0} width={pack.duration * pps} color="#8b93ab66" />
                  <Envelope
                    env={backingEnv}
                    length={pack.duration}
                    pps={pps}
                    color="#ffb020"
                    editable={tool === 'env'}
                    onCommit={commit}
                    onChange={(env) => updateProject({ backing: { ...project.backing, envelope: env } }, { history: false })}
                  />
                </div>
              </div>
            </div>
          )}

          <Playhead pps={pps} scroller={scroller} />
        </div>
      </div>

      <div className="grid gap-x-6 border-t border-ink-700 px-4 py-2 sm:grid-cols-3">
        <Slider label="Music & FX volume" min={-30} max={6} step={0.5} value={project.backing.gainDb} onCommit={commit} onChange={(v) => updateProject({ backing: { ...project.backing, gainDb: v } }, { history: false })} format={(v) => `${v.toFixed(1)} dB`} />
        <Slider label="Duck music under voices" min={0} max={18} step={0.5} value={project.backing.duckDb} onCommit={commit} onChange={(v) => updateProject({ backing: { ...project.backing, duckDb: v } }, { history: false })} format={(v) => (v ? `-${v} dB` : 'off')} />
        <Slider label="Master" min={-18} max={6} step={0.5} value={project.masterDb} onCommit={commit} onChange={(v) => { engine.masterDb = v; updateProject({ masterDb: v }, { history: false }) }} format={(v) => `${v.toFixed(1)} dB`} />
      </div>
    </div>
  )
}

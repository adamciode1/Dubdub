import { Play, Star, Trash2, Download, Square, Minus, Plus, RotateCcw, Gauge } from 'lucide-react'
import { useMemo } from 'react'
import { useStore } from '../../store'
import { editFor } from '../../lib/mixer'
import { bufferFor, sliceBuffer } from '../../lib/audio'
import { levelMatchDb } from '../../lib/takes'
import { engine } from '../../lib/engine'
import { useEngineStatus } from '../../lib/hooks'
import { getFile } from '../../lib/db'
import { downloadBlob, fmtTime, safeName, timeAgo } from '../../lib/util'
import { FX_PRESETS, type PackLine, type FxPreset } from '../../lib/types'
import { Slider, Toggle, IconBtn } from '../ui'

export default function TakesPanel({ line }: { line: PackLine }) {
  const pack = useStore((s) => s.pack)!
  const project = useStore((s) => s.project)
  const allTakes = useStore((s) => s.takes)
  const takes = useMemo(() => allTakes.filter((t) => t.lineId === line.id), [allTakes, line.id])
  const updateLine = useStore((s) => s.updateLine)
  const commit = useStore((s) => s.commitHistory)
  const deleteTake = useStore((s) => s.deleteTake)
  useEngineStatus()
  const edit = editFor(project, line.id)
  const autoLevel = project?.voiceLevel !== 'off'
  const active = takes.find((t) => t.id === edit.activeTakeId) ?? null

  const audition = (takeId: string) => {
    if (engine.playing) return engine.stop()
    engine.play(pack, project, allTakes, { from: line.start - 0.3, to: line.start + line.duration + 1.2, solo: line.id, override: { lineId: line.id, takeId } })
  }
  const nudge = (ms: number) => updateLine(line.id, { offset: +(edit.offset + ms / 1000).toFixed(3) })

  return (
    <div className="flex flex-col gap-4">
      <section>
        <h3 className="mb-2 flex items-center justify-between text-xs font-semibold tracking-widest text-ink-400 uppercase">
          Takes <span className="tc normal-case">{takes.length}</span>
        </h3>
        {!takes.length && <p className="text-sm text-ink-400">No takes yet. Press Record or hit R.</p>}
        <div className="flex flex-col gap-1">
          {[...takes].reverse().map((t, i) => {
            const isActive = t.id === edit.activeTakeId
            return (
              <div key={t.id} className={`flex items-center gap-1 rounded-xl border p-1.5 pl-3 ${isActive ? 'border-take/50 bg-take/5' : 'border-ink-700'}`}>
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-semibold">
                    Take {takes.length - i}
                    {t.player && <span className="ml-1.5 text-xs font-normal text-ink-400">· {t.player}</span>}
                  </p>
                  <p className="tc text-[11px] text-ink-400">
                    {fmtTime(t.duration, true)} · {timeAgo(t.createdAt)}
                    {t.score != null && <span className={t.score > 70 ? 'text-take' : t.score > 45 ? 'text-amber' : 'text-rec'}> · {t.score}%</span>}
                  </p>
                </div>
                <IconBtn onClick={() => audition(t.id)} title="Audition">
                  {engine.playing ? <Square size={15} /> : <Play size={15} />}
                </IconBtn>
                <IconBtn active={isActive} onClick={() => updateLine(line.id, { activeTakeId: t.id })} title="Use this take in the dub">
                  <Star size={15} fill={isActive ? 'currentColor' : 'none'} />
                </IconBtn>
                <IconBtn
                  onClick={async () => {
                    const b = await getFile(t.blobKey)
                    if (b) downloadBlob(b, `${safeName(pack.title)} - ${line.name} - take.wav`)
                  }}
                  title="Download WAV"
                >
                  <Download size={15} />
                </IconBtn>
                <IconBtn onClick={() => deleteTake(t)} title="Delete take" className="hover:text-rec">
                  <Trash2 size={15} />
                </IconBtn>
              </div>
            )
          })}
        </div>
      </section>

      {active && (
        <section className="flex flex-col gap-1">
          <h3 className="mb-1 flex items-center justify-between text-xs font-semibold tracking-widest text-ink-400 uppercase">
            Clip
            <button
              className="flex items-center gap-1 text-[11px] normal-case hover:text-ink-100"
              onClick={() => updateLine(line.id, { gainDb: 0, envelope: [], fx: 'none', pan: 0, fadeIn: 0.01, fadeOut: 0.03 })}
            >
              <RotateCcw size={11} /> reset
            </button>
          </h3>
          <div className="flex items-center gap-1 text-sm">
            <span className="flex-1 text-ink-300">Sync offset</span>
            <IconBtn onClick={() => nudge(-10)} title="10 ms earlier ( , )">
              <Minus size={14} />
            </IconBtn>
            <input
              className="tc w-20 rounded-md border border-ink-600 bg-ink-800 px-2 py-1 text-right text-sm"
              type="number"
              step={5}
              value={Math.round((edit.offset + edit.trimIn) * 1000)}
              onChange={(e) => updateLine(line.id, { offset: Number(e.target.value) / 1000 - edit.trimIn })}
            />
            <span className="text-xs text-ink-400">ms</span>
            <IconBtn onClick={() => nudge(10)} title="10 ms later ( . )">
              <Plus size={14} />
            </IconBtn>
          </div>
          <button
            className="flex items-center gap-1.5 self-start rounded-md px-2 py-1 text-xs text-amber hover:bg-amber/10 disabled:opacity-40"
            disabled={autoLevel ? edit.gainDb === 0 : !line.audioKey}
            title={autoLevel ? 'Clear your volume change: the take sits at its automatic level above the music' : "Set this take's volume to the original actor's loudness"}
            onClick={async () => {
              if (autoLevel) return updateLine(line.id, { gainDb: 0 })
              const [o, tb] = await Promise.all([bufferFor(line.audioKey!), bufferFor(active.blobKey)])
              updateLine(line.id, { gainDb: levelMatchDb(o, sliceBuffer(tb, edit.trimIn, tb.duration - edit.trimOut)) })
            }}
          >
            <Gauge size={13} /> {autoLevel ? 'Back to auto level' : 'Match original loudness'}
          </button>
          <Slider label={autoLevel ? 'Volume (vs auto level)' : 'Volume'} min={-24} max={12} step={0.5} value={edit.gainDb} onCommit={commit} onChange={(v) => updateLine(line.id, { gainDb: v }, { history: false })} format={(v) => `${v > 0 ? '+' : ''}${v.toFixed(1)} dB`} />
          <Slider label="Pan" min={-1} max={1} step={0.05} value={edit.pan} onCommit={commit} onChange={(v) => updateLine(line.id, { pan: v }, { history: false })} format={(v) => (Math.abs(v) < 0.03 ? 'C' : v < 0 ? `L${Math.round(-v * 100)}` : `R${Math.round(v * 100)}`)} />
          <div className="grid grid-cols-2 gap-3">
            <Slider label="Fade in" min={0} max={1} step={0.01} value={edit.fadeIn} onCommit={commit} onChange={(v) => updateLine(line.id, { fadeIn: v }, { history: false })} format={(v) => `${Math.round(v * 1000)}ms`} />
            <Slider label="Fade out" min={0} max={1} step={0.01} value={edit.fadeOut} onCommit={commit} onChange={(v) => updateLine(line.id, { fadeOut: v }, { history: false })} format={(v) => `${Math.round(v * 1000)}ms`} />
          </div>
          <label className="mt-1 text-sm text-ink-300">
            Voice FX
            <select value={edit.fx} onChange={(e) => updateLine(line.id, { fx: e.target.value as FxPreset })} className="mt-1 block w-full rounded-lg border border-ink-600 bg-ink-800 px-2 py-1.5 text-ink-100">
              {FX_PRESETS.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.label}
                </option>
              ))}
            </select>
          </label>
          <Toggle label="Mute this line" checked={edit.muted} onChange={(v) => updateLine(line.id, { muted: v })} />
          <p className="text-[11px] leading-relaxed text-ink-500">
            Volume keyframes, trims and slips for every line live in the <b>Pro timeline</b> below.
          </p>
        </section>
      )}
    </div>
  )
}

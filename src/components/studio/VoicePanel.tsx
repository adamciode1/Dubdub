import { useEffect, useMemo, useState } from 'react'
import { Play, Square, SlidersHorizontal, Loader2 } from 'lucide-react'
import { useStore } from '../../store'
import { engine } from '../../lib/engine'
import { useEngineStatus } from '../../lib/hooks'
import { bufferFor } from '../../lib/audio'
import { NATURAL, VOICE_PRESETS, presetFor, voicedBuffer, type VoiceParams } from '../../lib/voiceChanger'
import { editFor } from '../../lib/mixer'
import { charColor } from '../../lib/util'
import type { PackLine } from '../../lib/types'
import { Slider } from '../ui'

export default function VoicePanel({ line }: { line: PackLine }) {
  const pack = useStore((s) => s.pack)!
  const project = useStore((s) => s.project)
  const takes = useStore((s) => s.takes)
  const party = useStore((s) => s.partyLines)
  const setCharacterVoice = useStore((s) => s.setCharacterVoice)
  const commit = useStore((s) => s.commitHistory)
  useEngineStatus()
  const chars = pack.characters.length ? pack.characters : ['Other']
  const lineChar = line.characters[0] ?? 'Other'
  const [char, setChar] = useState(lineChar)
  useEffect(() => setChar(lineChar), [lineChar])
  const [fine, setFine] = useState(false)
  const [busy, setBusy] = useState(false)

  // in a room, only show the characters you play
  const myChars = useMemo(
    () => (party ? chars.filter((c) => pack.lines.some((l) => party.has(l.id) && (l.characters[0] ?? 'Other') === c)) : chars),
    [party, chars, pack.lines],
  )
  const voice: VoiceParams = project?.characterVoices?.[char] ?? NATURAL
  const preset = presetFor(voice)

  // a take to audition with: this line if it's the character's, else the character's most recent take
  const sample = useMemo(() => {
    const lines = pack.lines.filter((l) => (l.characters[0] ?? 'Other') === char)
    const pref = lines.find((l) => l.id === line.id) ?? null
    for (const l of [pref, ...lines.filter((x) => x !== pref)]) {
      if (!l) continue
      const e = editFor(project, l.id)
      if (e.activeTakeId && takes.some((t) => t.id === e.activeTakeId)) return l
    }
    return null
  }, [pack.lines, char, line.id, project, takes])

  const set = (v: VoiceParams, history = true) => {
    if (!history) {
      // slider drags: update without stacking undo steps
      const p = useStore.getState().project
      if (!p) return
      const lines = { ...p.lines }
      for (const l of pack.lines) if ((l.characters[0] ?? 'Other') === char) lines[l.id] = { ...editFor(p, l.id), voice: v }
      useStore.getState().updateProject({ lines, characterVoices: { ...(p.characterVoices ?? {}), [char]: v } }, { history: false })
    } else setCharacterVoice(char, v)
  }

  const hear = async () => {
    if (engine.playing) return engine.stop()
    if (!sample) return
    const s = useStore.getState()
    const e = editFor(s.project, sample.id)
    const tk = s.takes.find((t) => t.id === e.activeTakeId)
    if (tk && e.voice) {
      setBusy(true)
      await voicedBuffer(await bufferFor(tk.blobKey), e.voice).catch(() => null)
      setBusy(false)
    }
    engine.play(s.pack!, s.project, s.takes, { from: Math.max(0, sample.start - 0.2), to: sample.start + sample.duration + 0.8, solo: sample.id })
  }

  return (
    <div className="flex flex-col gap-3">
      <div>
        <h3 className="mb-2 text-xs font-semibold tracking-widest text-ink-400 uppercase">Voice for</h3>
        <div className="flex flex-wrap gap-1.5">
          {myChars.map((c) => {
            const p = presetFor(project?.characterVoices?.[c])
            return (
              <button
                key={c}
                onClick={() => setChar(c)}
                className={`flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs ${c === char ? 'border-amber bg-amber/10 text-ink-100' : 'border-ink-700 text-ink-300'}`}
              >
                <span className="h-2 w-2 rounded-full" style={{ background: charColor(c) }} />
                {c}
                <span>{p?.emoji ?? '🎛️'}</span>
              </button>
            )
          })}
        </div>
      </div>

      <div className="grid grid-cols-3 gap-1.5">
        {VOICE_PRESETS.map((p) => {
          const on = preset?.id === p.id
          return (
            <button
              key={p.id}
              title={p.hint}
              onClick={() => set(p.v)}
              className={`flex flex-col items-center gap-0.5 rounded-xl border px-1 py-2 text-[11px] leading-tight transition ${on ? 'border-amber bg-amber/10 text-ink-100' : 'border-ink-700 text-ink-300 hover:border-ink-500'}`}
            >
              <span className="text-2xl">{p.emoji}</span>
              {p.label}
            </button>
          )
        })}
      </div>

      <button
        onClick={hear}
        disabled={!sample}
        className="flex items-center justify-center gap-2 rounded-xl bg-ink-700 py-2.5 text-sm font-semibold hover:bg-ink-600 disabled:opacity-40"
      >
        {busy ? <Loader2 size={15} className="animate-spin" /> : engine.playing ? <Square size={15} /> : <Play size={15} />}
        {sample ? `Hear ${char} ${preset ? `as ${preset.label.toLowerCase()}` : 'with this voice'}` : `Record a ${char} line to hear it`}
      </button>

      <button onClick={() => setFine(!fine)} className="flex items-center gap-1.5 self-start text-xs text-ink-400 hover:text-ink-100">
        <SlidersHorizontal size={13} /> {fine ? 'Hide' : 'Fine-tune'} {preset ? '' : '(custom)'}
      </button>
      {fine && (
        <div className="flex flex-col">
          <Slider label="Pitch" min={-12} max={12} step={0.5} value={voice.pitch} onCommit={commit} onChange={(x) => set({ ...voice, pitch: x }, false)} format={(x) => `${x > 0 ? '+' : ''}${x} st`} />
          <Slider label="Size (bigger ↔ smaller)" min={-8} max={8} step={0.25} value={voice.formant} onCommit={commit} onChange={(x) => set({ ...voice, formant: x }, false)} format={(x) => (Math.abs(x) < 0.1 ? 'natural' : x > 0 ? `smaller ${x}` : `bigger ${-x}`)} />
          <Slider label="Rough" min={0} max={1} step={0.05} value={voice.rough} onCommit={commit} onChange={(x) => set({ ...voice, rough: x }, false)} format={(x) => `${Math.round(x * 100)}%`} />
          <Slider label="Shaky (age)" min={0} max={1} step={0.05} value={voice.tremble} onCommit={commit} onChange={(x) => set({ ...voice, tremble: x }, false)} format={(x) => `${Math.round(x * 100)}%`} />
          <Slider label="Breathy" min={0} max={1} step={0.05} value={voice.breath} onCommit={commit} onChange={(x) => set({ ...voice, breath: x }, false)} format={(x) => `${Math.round(x * 100)}%`} />
          <p className="mt-1 text-[11px] leading-relaxed text-ink-500">
            Applies to every {char} line, in preview, export and for the whole room. Your recordings are never changed, so you can switch voices anytime.
          </p>
        </div>
      )}
    </div>
  )
}

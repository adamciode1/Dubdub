import { useCallback, useEffect, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, Ear, Mic, Play, Square, Clapperboard, SlidersHorizontal, ListMusic, PanelBottomOpen, PanelBottomClose, Upload, Keyboard, Users, Flag, Wand2 } from 'lucide-react'
import { useStore, currentLine } from '../store'
import { engine } from '../lib/engine'
import { mic } from '../lib/recorder'
import { useEngineStatus, useBlobUrl } from '../lib/hooks'
import { makeTake } from '../lib/takes'
import { editFor } from '../lib/mixer'
import { importSession } from '../lib/export'
import { getCtx } from '../lib/audio'
import { charColor } from '../lib/util'
import LineList from '../components/studio/LineList'
import Monitor from '../components/studio/Monitor'
import WaveCompare from '../components/studio/WaveCompare'
import TakesPanel from '../components/studio/TakesPanel'
import SettingsPanel from '../components/studio/SettingsPanel'
import VoicePanel from '../components/studio/VoicePanel'
import Timeline from '../components/studio/Timeline'
import WatchDialog from '../components/studio/WatchDialog'
import { Button, Empty, Kbd, Modal, Progress } from '../components/ui'
import type { Take } from '../lib/types'
import { useParty, setFinished } from '../lib/party'
import { backingVoices } from '../lib/backingVoice'

function PackPicker() {
  const packs = useStore((s) => s.packs)
  const openPack = useStore((s) => s.openPack)
  const go = useStore((s) => s.go)
  return (
    <div className="mx-auto max-w-3xl p-6">
      <Empty icon={<Clapperboard size={48} />} title="Pick a pack to dub">
        {packs.length ? 'Choose one of your packs:' : 'Your library is empty.'}
        <div className="mt-4 flex flex-col gap-2 text-left">
          {packs.slice(0, 8).map((p) => (
            <button key={p.id} onClick={() => openPack(p.id)} className="rounded-xl border border-ink-700 px-4 py-2.5 hover:border-amber">
              <span className="font-semibold text-ink-100">{p.title}</span> <span className="text-xs text-ink-400">· {p.lines.length} lines</span>
            </button>
          ))}
        </div>
        <Button className="mt-4" variant="primary" onClick={() => go('browse')}>
          Browse packs
        </Button>
      </Empty>
    </div>
  )
}

let bleedWarned = false

const SHORTCUTS: [string, string][] = [
  ['R', 'Record / stop'],
  ['Space', 'Play scene from playhead / stop'],
  ['H', 'Hear the original line'],
  ['P', 'Play your take in context'],
  ['← →  or  J K', 'Previous / next line'],
  [', .', 'Nudge take 10 ms earlier / later (Shift: 1 ms)'],
  ['Enter', 'Keep this take and go to the next line'],
  ['W', 'Watch the whole dub'],
  ['E', 'Toggle Pro timeline'],
  ['Ctrl+Z / Ctrl+Shift+Z', 'Undo / redo edits'],
  ['Esc', 'Stop'],
]

export default function Studio() {
  const pack = useStore((s) => s.pack)
  if (!pack) return <PackPicker />
  return <StudioInner key={pack.id} />
}

function StudioInner() {
  const pack = useStore((s) => s.pack)!
  const project = useStore((s) => s.project)
  const takes = useStore((s) => s.takes)
  const line = useStore(currentLine)!
  const lineIndex = useStore((s) => s.lineIndex)
  const setLine = useStore((s) => s.setLine)
  const addTake = useStore((s) => s.addTake)
  const updateLine = useStore((s) => s.updateLine)
  const notify = useStore((s) => s.notify)
  const editorOpen = useStore((s) => s.editorOpen)
  const setEditorOpen = useStore((s) => s.setEditorOpen)
  const party = useStore((s) => s.partyLines)
  const filter = useStore((s) => s.characterFilter)
  const go = useStore((s) => s.go)
  const partyStatus = useParty((s) => s.status)
  const meFinished = useParty((s) => !!s.players.find((p) => p.id === s.meId)?.finished)
  const [tab, setTab] = useState<'takes' | 'voice' | 'settings'>('takes')
  const studioMode = useStore((s) => s.settings.studioMode)
  const simple = studioMode !== 'pro'
  const setSettings = useStore((s) => s.setSettings)
  const [micOpen, setMicOpen] = useState(false)
  // after a take: it plays back, then the player decides (the loop the reference sites use)
  const [review, setReview] = useState<{ lineId: string; movedMs: number } | null>(null)
  const [watch, setWatch] = useState(false)
  const [keys, setKeys] = useState(false)
  const sessionRef = useRef<HTMLInputElement>(null)
  const icon = useBlobUrl(pack.iconKey)
  useEngineStatus()

  const edit = editFor(project, line.id)
  const activeTake = takes.find((t) => t.id === edit.activeTakeId) ?? null
  const recordedCount = pack.lines.filter((l) => project?.lines[l.id]?.activeTakeId).length
  const myLines = pack.lines.filter((l) => (!party || party.has(l.id)) && (!filter || l.characters.includes(filter)))

  useEffect(() => {
    engine.masterDb = project?.masterDb ?? 0
  }, [project?.masterDb])
  useEffect(() => () => engine.stop(), [])
  // find original dialogue baked into the backing track in the background (cached per pack)
  useEffect(() => {
    const id = setTimeout(() => backingVoices(pack).catch(() => {}), 1500)
    return () => clearTimeout(id)
  }, [pack])
  // party mode: jump to my first line (prefer an unrecorded one)
  useEffect(() => {
    if (!party || party.has(line.id)) return
    const s = useStore.getState()
    const mine = s.pack!.lines.filter((l) => party.has(l.id))
    const target = mine.find((l) => !s.project?.lines[l.id]?.activeTakeId) ?? mine[0]
    if (target) setLine(target.index)
  }, [party]) // eslint-disable-line react-hooks/exhaustive-deps

  const nextLine = useCallback(
    (dir: 1 | -1, onlyUnrecorded = false) => {
      const s = useStore.getState()
      const lines = s.pack!.lines
      for (let i = s.lineIndex + dir; i >= 0 && i < lines.length; i += dir) {
        const l = lines[i]
        if (s.partyLines && !s.partyLines.has(l.id)) continue
        if (s.characterFilter && !l.characters.includes(s.characterFilter)) continue
        if (onlyUnrecorded && s.project?.lines[l.id]?.activeTakeId) continue
        return setLine(i)
      }
      if (!onlyUnrecorded) return
      // wrap: first unrecorded anywhere
      const i = lines.findIndex(
        (l) => (!s.partyLines || s.partyLines.has(l.id)) && (!s.characterFilter || l.characters.includes(s.characterFilter)) && !s.project?.lines[l.id]?.activeTakeId,
      )
      if (i >= 0) setLine(i)
    },
    [setLine],
  )

  const record = useCallback(async () => {
    if (engine.recording || engine.playing) return engine.stop()
    const s = useStore.getState()
    const ln = currentLine(s)!
    if (s.partyLines && !s.partyLines.has(ln.id)) return notify('This line belongs to another player', 'error')
    try {
      await getCtx().resume()
      await mic.open(s.settings.mic)
    } catch (e) {
      return notify(`Microphone unavailable: ${(e as Error).message}`, 'error')
    }
    let lastMoved = 0
    setReview(null)
    for (;;) {
      const st = useStore.getState()
      const r = await engine.record(st.pack!, st.project, st.takes, ln, {
        preroll: st.settings.preroll,
        postroll: st.settings.postroll,
        beeps: st.settings.beeps,
        guideInEar: st.settings.guideInEar,
        latencyMs: st.settings.latencyMs,
        quietOthers: st.settings.quietWhileRecording,
        removeBleed: st.settings.removeBleed,
      })
      if (!r) break
      const { take, edit, voiced } = await makeTake(st.pack!.id, ln, r, {
        autoTrim: st.settings.autoTrim,
        autoAlign: st.settings.autoAlign,
        matchLevel: st.project?.voiceLevel === 'off' && st.settings.matchLevel,
        player: st.settings.playerName || undefined,
        cleanUp: st.settings.cleanTakes,
      })
      if (!voiced) notify('No voice detected in that take. Check the mic level in “Mic & record”.', 'error')
      else if (r.bleed?.applied && r.bleed.bleedDb > -35 && !bleedWarned) {
        bleedWarned = true
        notify(`Your mic heard the scene (speakers?). Removed ${Math.round(r.bleed.reductionDb)} dB of it. Headphones give the cleanest takes.`)
      }
      await addTake(take, false)
      lastMoved = Math.round(((edit.offset ?? -r.head) + r.head) * 1000)
      const charVoice = st.project?.characterVoices?.[ln.characters[0] ?? 'Other']
      updateLine(ln.id, st.project?.lines[ln.id]?.voice || !charVoice ? edit : { ...edit, voice: charVoice })
      window.dispatchEvent(new CustomEvent<Take>('dubdub:take', { detail: take }))
      if (!st.settings.loopRecord || r.samples.length / r.sampleRate < ln.duration + st.settings.postroll - 0.2) break
    }
    const st = useStore.getState()
    if (!st.project?.lines[ln.id]?.activeTakeId || st.settings.loopRecord) return
    if (st.settings.autoplayTake) {
      setReview({ lineId: ln.id, movedMs: lastMoved })
      await engine.play(st.pack!, st.project, st.takes, { from: Math.max(0, ln.start - 1), to: ln.start + ln.duration + 0.6, useTakes: true })
    }
    const after = useStore.getState()
    if (after.settings.studioMode === 'pro' && after.settings.autoAdvance && currentLine(after)?.id === ln.id) {
      setReview(null)
      nextLine(1, true)
    } else if (!after.settings.autoplayTake) setReview({ lineId: ln.id, movedMs: lastMoved })
  }, [addTake, updateLine, notify, nextLine])

  const keepNext = useCallback(() => {
    engine.stop()
    setReview(null)
    const s = useStore.getState()
    const left = s.pack!.lines.filter(
      (l) => (!s.partyLines || s.partyLines.has(l.id)) && (!s.characterFilter || l.characters.includes(s.characterFilter)) && !s.project?.lines[l.id]?.activeTakeId,
    )
    if (!left.length) {
      notify('Every line is recorded. Watch your dub!', 'ok')
      setWatch(true)
    } else nextLine(1, true)
  }, [nextLine, notify])

  useEffect(() => {
    if (review && review.lineId !== line.id) setReview(null)
  }, [line.id, review])

  const hearOriginal = useCallback(() => {
    if (engine.playing) return engine.stop()
    const s = useStore.getState()
    const ln = currentLine(s)!
    engine.play(s.pack!, s.project, s.takes, { from: Math.max(0, ln.start - 0.4), to: ln.start + ln.duration + 0.4, useTakes: false })
  }, [])
  const playTake = useCallback(() => {
    if (engine.playing) return engine.stop()
    const s = useStore.getState()
    const ln = currentLine(s)!
    engine.play(s.pack!, s.project, s.takes, { from: Math.max(0, ln.start - 1.5), to: ln.start + ln.duration + 1.5, useTakes: true })
  }, [])
  const playScene = useCallback(() => {
    if (engine.playing) return engine.stop()
    const s = useStore.getState()
    engine.play(s.pack!, s.project, s.takes, { from: engine.time >= s.pack!.duration - 0.05 ? 0 : engine.time, useTakes: true })
  }, [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tg = e.target as HTMLElement
      if (tg.closest('input, textarea, select, [contenteditable]') || watch) return
      const s = useStore.getState()
      const k = e.key.toLowerCase()
      if ((e.ctrlKey || e.metaKey) && k === 'z') {
        e.preventDefault()
        return e.shiftKey ? s.redo() : s.undo()
      }
      if ((e.ctrlKey || e.metaKey) && k === 'y') {
        e.preventDefault()
        return s.redo()
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return
      const ln = currentLine(s)!
      const ed = editFor(s.project, ln.id)
      switch (k) {
        case 'r':
          e.preventDefault()
          record()
          break
        case ' ':
          e.preventDefault()
          engine.recording ? engine.stop() : playScene()
          break
        case 'h':
          hearOriginal()
          break
        case 'p':
          playTake()
          break
        case 'arrowright':
        case 'k':
          e.preventDefault()
          nextLine(1)
          break
        case 'arrowleft':
        case 'j':
          e.preventDefault()
          nextLine(-1)
          break
        case ',':
        case '<':
          if (ed.activeTakeId) s.updateLine(ln.id, { offset: +(ed.offset - (e.shiftKey ? 0.001 : 0.01)).toFixed(3) })
          break
        case '.':
        case '>':
          if (ed.activeTakeId) s.updateLine(ln.id, { offset: +(ed.offset + (e.shiftKey ? 0.001 : 0.01)).toFixed(3) })
          break
        case 'w':
          setWatch(true)
          break
        case 'enter':
          e.preventDefault()
          keepNext()
          break
        case 'e':
          s.setEditorOpen(!s.editorOpen)
          break
        case 'escape':
          engine.stop()
          break
        case '?':
          setKeys(true)
          break
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [record, hearOriginal, playTake, playScene, nextLine, watch, keepNext])

  const recording = engine.recording
  const myIdx = myLines.findIndex((l) => l.id === line.id)

  return (
    <div className="flex min-h-full flex-col">
      <header className="flex flex-wrap items-center gap-3 border-b border-ink-800 px-4 py-3">
        {icon && <img src={icon} alt="" className="h-10 w-14 rounded-md object-cover" />}
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-lg leading-tight font-bold">{pack.title}</h1>
          <div className="flex items-center gap-2 text-xs text-ink-400">
            <Progress value={recordedCount / pack.lines.length} tone="take" className="w-24" />
            <span className="tc">
              {recordedCount}/{pack.lines.length} lines
            </span>
            {pack.authors.length > 0 && <span className="truncate">· pack by {pack.authors.join(', ')}</span>}
            {party && (
              <button onClick={() => go('party')} className="flex items-center gap-1 rounded-full bg-amber/15 px-2 py-0.5 font-semibold text-amber">
                <Users size={11} /> Party mode · {party.size} lines are yours
              </button>
            )}
            {party && partyStatus === 'recording' && (
              <button
                onClick={() => setFinished(!meFinished)}
                className={`flex items-center gap-1 rounded-full px-2 py-0.5 font-semibold ${meFinished ? 'bg-take/15 text-take' : 'bg-ink-700 text-ink-100 hover:bg-ink-600'}`}
                title="When everyone in the room is finished, the premiere starts"
              >
                <Flag size={11} /> {meFinished ? 'Finished ✓' : "I'm finished"}
              </button>
            )}
          </div>
        </div>
        <Button size="sm" variant="ghost" onClick={() => setKeys(true)} title="Keyboard shortcuts (?)">
          <Keyboard size={15} />
        </Button>
        <Button size="sm" variant="ghost" onClick={() => sessionRef.current?.click()} title="Load a .dubdub.zip session backup">
          <Upload size={15} />
        </Button>
        <input
          ref={sessionRef}
          type="file"
          accept=".zip"
          hidden
          onChange={async (e) => {
            const f = e.target.files?.[0]
            e.target.value = ''
            if (!f) return
            try {
              if (await importSession(f, pack)) {
                await useStore.getState().openPack(pack.id, lineIndex)
                notify('Session restored', 'ok')
              }
            } catch (err) {
              notify('Not a DubDub session file: ' + (err as Error).message, 'error')
            }
          }}
        />
        {simple ? (
          <Button size="sm" variant="ghost" onClick={() => setMicOpen(true)} title="Microphone and recording settings">
            <SlidersHorizontal size={15} /> Mic
          </Button>
        ) : (
          <Button size="sm" variant={editorOpen ? 'soft' : 'outline'} onClick={() => setEditorOpen(!editorOpen)}>
            {editorOpen ? <PanelBottomClose size={15} /> : <PanelBottomOpen size={15} />} Timeline
          </Button>
        )}
        <button
          onClick={() => {
            setSettings({ studioMode: simple ? 'pro' : 'simple' })
            if (!simple) setEditorOpen(false)
          }}
          className="flex h-8 items-center gap-2 rounded-xl border border-ink-600 px-3 text-sm text-ink-200 hover:bg-ink-700/60"
          title="Pro tools: waveforms, takes, clip editing, timeline"
        >
          <span className={`relative h-4 w-7 rounded-full transition ${simple ? 'bg-ink-600' : 'bg-amber'}`}>
            <span className={`absolute top-0.5 h-3 w-3 rounded-full bg-white transition ${simple ? 'left-0.5' : 'left-[14px]'}`} />
          </span>
          Pro tools
        </button>
        <Button size="sm" variant="primary" onClick={() => setWatch(true)} disabled={!recordedCount}>
          <Play size={15} /> Watch dub
        </Button>
      </header>

      <div className="grid min-h-0 flex-1 gap-4 p-4 lg:grid-cols-[270px_minmax(0,1fr)_310px]">
        <aside className="panel order-3 max-h-[60vh] min-h-0 overflow-hidden lg:order-1 lg:max-h-[calc(100vh-120px)]">
          <LineList />
        </aside>

        <section className="order-1 flex min-w-0 flex-col gap-3 lg:order-2">
          <Monitor line={line} showRhythmo={simple ? false : undefined} />
          <div className="panel flex flex-wrap items-center gap-2 p-2.5">
            <div className="mr-auto min-w-0 pl-1">
              <p className="text-[11px] text-ink-400">
                Line {myIdx + 1} of {myLines.length} ·{' '}
                <span className="font-semibold" style={{ color: charColor(line.characters[0]) }}>
                  {line.characters.join(' & ')}
                </span>
              </p>
            </div>
            <Button size="sm" variant="ghost" onClick={() => nextLine(-1)} disabled={recording} title="Previous line (←)">
              <ChevronLeft size={18} />
            </Button>
            <Button size="sm" onClick={hearOriginal} disabled={recording} title="Hear the original (H)">
              <Ear size={15} /> Hear
            </Button>
            <Button size="lg" variant="rec" onClick={record} className={`min-w-36 ${recording ? 'ring-4 ring-rec/30' : ''}`} title="Record (R)">
              {recording ? <Square size={18} fill="currentColor" /> : <Mic size={18} />}
              {recording ? (engine.phase === 'preroll' ? 'Get ready…' : 'Stop') : activeTake ? 'Retake' : 'Record'}
            </Button>
            {!simple && (
              <Button size="sm" onClick={playTake} disabled={recording || !activeTake} title="Play your take in context (P)">
                {engine.playing && !recording ? <Square size={15} /> : <Play size={15} />} Take
              </Button>
            )}
            <Button size="sm" variant="ghost" onClick={() => nextLine(1)} disabled={recording} title="Next line (→)">
              <ChevronRight size={18} />
            </Button>
          </div>
          {review && review.lineId === line.id && activeTake && !recording && (
            <div className="panel fade-in flex flex-wrap items-center gap-3 border-take/40 p-3">
              <div className="min-w-0 flex-1">
                <p className="font-semibold">{engine.playing ? 'Playing your take…' : 'How was that?'}</p>
                <p className="text-xs text-ink-400">
                  {Math.abs(review.movedMs) >= 30
                    ? `Lined up automatically: moved ${Math.abs(review.movedMs)} ms ${review.movedMs < 0 ? 'earlier' : 'later'} to match the picture.`
                    : 'Right on time.'}{' '}
                  Your voice is levelled above the music automatically.
                </p>
              </div>
              <Button size="sm" onClick={playTake} title="Hear it again (P)">
                {engine.playing ? <Square size={14} /> : <Play size={14} />} Again
              </Button>
              <Button size="sm" variant="outline" onClick={record} title="Retake (R)">
                <Mic size={14} /> Retake
              </Button>
              <Button size="sm" variant="primary" onClick={keepNext} title="Keep and go to the next line (Enter)">
                Keep & next <ChevronRight size={14} />
              </Button>
            </div>
          )}
          {!simple && <WaveCompare line={line} take={activeTake} />}
        </section>

        <aside className="panel order-2 flex min-h-0 flex-col overflow-hidden lg:order-3 lg:max-h-[calc(100vh-120px)]">
          {simple ? (
            <>
              <div className="flex items-center gap-2 border-b border-ink-700 px-4 py-2.5 text-sm font-semibold">
                <Wand2 size={14} className="text-amber" /> Character voices
              </div>
              <div className="min-h-0 flex-1 overflow-y-auto p-4">
                <VoicePanel line={line} />
              </div>
            </>
          ) : (
            <>
              <div className="flex border-b border-ink-700">
                {(
                  [
                    ['takes', 'Takes', <ListMusic size={14} key="a" />],
                    ['voice', 'Voice', <Wand2 size={14} key="v" />],
                    ['settings', 'Mic', <SlidersHorizontal size={14} key="b" />],
                  ] as const
                ).map(([id, label, ic]) => (
                  <button key={id} onClick={() => setTab(id)} className={`flex flex-1 items-center justify-center gap-1.5 py-2.5 text-sm ${tab === id ? 'border-b-2 border-amber text-ink-100' : 'text-ink-400'}`}>
                    {ic} {label}
                  </button>
                ))}
              </div>
              <div className="min-h-0 flex-1 overflow-y-auto p-4">{tab === 'takes' ? <TakesPanel line={line} /> : tab === 'voice' ? <VoicePanel line={line} /> : <SettingsPanel />}</div>
            </>
          )}
        </aside>
      </div>

      {editorOpen && !simple && (
        <div className="px-4 pb-4">
          <Timeline />
        </div>
      )}

      <WatchDialog open={watch} onClose={() => setWatch(false)} />
      <Modal open={micOpen} onClose={() => setMicOpen(false)} title="Microphone & recording">
        <SettingsPanel />
      </Modal>
      <Modal open={keys} onClose={() => setKeys(false)} title="Keyboard shortcuts">
        <div className="flex flex-col gap-2">
          {SHORTCUTS.map(([k, d]) => (
            <div key={k} className="flex items-center justify-between gap-4 text-sm">
              <span className="text-ink-300">{d}</span>
              <Kbd>{k}</Kbd>
            </div>
          ))}
        </div>
      </Modal>
    </div>
  )
}

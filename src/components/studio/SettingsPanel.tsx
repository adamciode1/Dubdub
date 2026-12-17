import { useEffect, useState } from 'react'
import { Mic } from 'lucide-react'
import { useStore } from '../../store'
import { mic, listInputs } from '../../lib/recorder'
import { Slider, Toggle } from '../ui'

function LevelMeter() {
  const [lvl, setLvl] = useState(0)
  useEffect(() => {
    let raf = 0
    const f = () => {
      setLvl(mic.level)
      mic.level *= 0.92
      raf = requestAnimationFrame(f)
    }
    raf = requestAnimationFrame(f)
    return () => cancelAnimationFrame(raf)
  }, [])
  const db = 20 * Math.log10(Math.max(1e-4, lvl))
  const pct = Math.max(0, Math.min(1, (db + 60) / 60))
  return (
    <div className="h-2 overflow-hidden rounded-full bg-ink-700">
      <div className={`h-full transition-[width] duration-75 ${db > -3 ? 'bg-rec' : db > -12 ? 'bg-amber' : 'bg-take'}`} style={{ width: `${pct * 100}%` }} />
    </div>
  )
}

export default function SettingsPanel() {
  const s = useStore((x) => x.settings)
  const project = useStore((x) => x.project)
  const updateProject = useStore((x) => x.updateProject)
  const set = useStore((x) => x.setSettings)
  const notify = useStore((x) => x.notify)
  const [inputs, setInputs] = useState<MediaDeviceInfo[]>([])
  const [open, setOpen] = useState(!!mic.stream)

  const enable = async () => {
    try {
      await mic.open(s.mic)
      setOpen(true)
      setInputs(await listInputs())
    } catch (e) {
      notify(`Microphone blocked: ${(e as Error).message}. Allow it in your browser's site settings.`, 'error')
    }
  }
  useEffect(() => {
    if (open) listInputs().then(setInputs)
  }, [open])
  const setMic = async (patch: Partial<typeof s.mic>) => {
    const m = { ...s.mic, ...patch }
    set({ mic: m })
    if (open && !('inputGain' in patch && Object.keys(patch).length === 1)) await mic.open(m).catch(() => {})
    if ('inputGain' in patch) mic.setGain(m.inputGain)
  }

  return (
    <div className="flex flex-col gap-4 text-sm">
      <section>
        <h3 className="mb-2 text-xs font-semibold tracking-widest text-ink-400 uppercase">Microphone</h3>
        {!open ? (
          <button onClick={enable} className="flex w-full items-center justify-center gap-2 rounded-xl border border-dashed border-ink-500 p-3 text-ink-200 hover:border-amber hover:text-amber">
            <Mic size={16} /> Enable microphone
          </button>
        ) : (
          <>
            <select value={s.mic.deviceId ?? ''} onChange={(e) => setMic({ deviceId: e.target.value || undefined })} className="mb-2 w-full rounded-lg border border-ink-600 bg-ink-800 px-2 py-1.5">
              <option value="">Default input</option>
              {inputs.map((d) => (
                <option key={d.deviceId} value={d.deviceId}>
                  {d.label || 'Microphone'}
                </option>
              ))}
            </select>
            <LevelMeter />
          </>
        )}
        <Slider label="Input gain" min={0.25} max={6} step={0.05} value={s.mic.inputGain} onChange={(v) => setMic({ inputGain: v })} format={(v) => `${Math.round(v * 100)}%`} />
        <Toggle label="Noise reduction" checked={s.mic.noiseSuppression} onChange={(v) => setMic({ noiseSuppression: v })} />
        <Toggle label="Echo cancellation" hint="Turn on if you're not wearing headphones" checked={s.mic.echoCancellation} onChange={(v) => setMic({ echoCancellation: v })} />
        <Toggle label="Auto volume" checked={s.mic.autoGainControl} onChange={(v) => setMic({ autoGainControl: v })} />
      </section>
      <section>
        <h3 className="mb-2 text-xs font-semibold tracking-widest text-ink-400 uppercase">Record pass (ADR)</h3>
        <Slider label="Pre-roll" min={0} max={8} step={0.5} value={s.preroll} onChange={(v) => set({ preroll: v })} format={(v) => `${v}s`} />
        <Slider label="Post-roll" min={0} max={4} step={0.25} value={s.postroll} onChange={(v) => set({ postroll: v })} format={(v) => `${v}s`} />
        <Toggle label="3 beeps before the line" checked={s.beeps} onChange={(v) => set({ beeps: v })} />
        <Toggle label="Guide (original) in headphones" hint="Plays the original line quietly while you record" checked={s.guideInEar} onChange={(v) => set({ guideInEar: v })} />
        <Toggle label="Quiet the scene while I speak" hint="Mutes other voices and lowers the music during your line, so your mic doesn't pick them up" checked={s.quietWhileRecording} onChange={(v) => set({ quietWhileRecording: v })} />
        <Toggle label="Remove scene bleed" hint="On speakers, learns the echo during the pre-roll and subtracts the scene from your take" checked={s.removeBleed} onChange={(v) => set({ removeBleed: v })} />
        <Toggle label="Clean up takes" hint="Lowers room noise between your words" checked={s.cleanTakes} onChange={(v) => set({ cleanTakes: v })} />
        <Toggle label="Loop record (cycle takes)" checked={s.loopRecord} onChange={(v) => set({ loopRecord: v })} />
        <Toggle label="Auto-trim silence" checked={s.autoTrim} onChange={(v) => set({ autoTrim: v })} />
        <Toggle
          label="Keep my voice above the music"
          hint="Levels every take against the music and effects under it, in preview and export. Your clip volume adjusts on top."
          checked={project?.voiceLevel !== 'off'}
          onChange={(v) => updateProject({ voiceLevel: v ? 'auto' : 'off' })}
        />
        <Toggle label="Auto-align new takes" hint="Snap each new take to the original's timing" checked={s.autoAlign} onChange={(v) => set({ autoAlign: v })} />
        <Toggle label="Advance to next line" checked={s.autoAdvance} onChange={(v) => set({ autoAdvance: v })} />
        <Toggle label="Rhythmo band" checked={s.rhythmo} onChange={(v) => set({ rhythmo: v })} />
        <Slider label="Latency compensation" min={-300} max={300} step={5} value={s.latencyMs} onChange={(v) => set({ latencyMs: v })} format={(v) => `${v} ms`} />
        <p className="text-[11px] text-ink-500">If takes consistently land late, raise this. Bluetooth headphones usually need +150–250 ms.</p>
      </section>
    </div>
  )
}

import { useEffect, useState } from 'react'
import { Download, Share2, Film, Music, Layers, Archive, Loader2 } from 'lucide-react'
import { useStore } from '../store'
import { engine } from '../lib/engine'
import { exportDub, exportSession, exportStems, type ExportFormat } from '../lib/export'
import { downloadBlob, safeName } from '../lib/util'
import { Button, Progress } from './ui'

/** Download buttons for the current dub (used by "Watch your dub" and after a party premiere). */
export default function ExportPanel({ compact = false }: { compact?: boolean }) {
  const pack = useStore((s) => s.pack)
  const project = useStore((s) => s.project)
  const takes = useStore((s) => s.takes)
  const notify = useStore((s) => s.notify)
  const [busy, setBusy] = useState<{ p: number; msg: string } | null>(null)
  const [result, setResult] = useState<{ blob: Blob; name: string; url: string } | null>(null)

  useEffect(() => () => {
    if (result) URL.revokeObjectURL(result.url)
  }, [result])

  if (!pack || !project) return null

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
    <div className="flex flex-col gap-2" data-testid="export-panel">
      <div className={compact ? 'grid grid-cols-2 gap-2 whitespace-nowrap sm:grid-cols-4' : 'flex flex-col gap-2'}>
        <Button variant="primary" disabled={!!busy} onClick={() => run('video', 'mp4')}>
          <Film size={16} /> MP4 video
        </Button>
        {!compact && (
          <Button disabled={!!busy} onClick={() => run('video', 'webm')}>
            <Film size={16} /> WebM video
          </Button>
        )}
        <Button disabled={!!busy} onClick={() => run('video', 'wav')}>
          <Music size={16} /> {compact ? 'Audio (WAV)' : 'Audio mix (WAV)'}
        </Button>
        <Button disabled={!!busy} onClick={() => run('stems')}>
          <Layers size={16} /> {compact ? 'All voices' : 'Stems + cue sheet'}
        </Button>
        <Button disabled={!!busy} variant="outline" onClick={() => run('session')}>
          <Archive size={16} /> {compact ? 'Backup' : 'Back up session'}
        </Button>
      </div>
      {busy && (
        <div className="mt-2 rounded-xl border border-ink-700 p-3">
          <p className="flex items-center gap-2 text-sm">
            <Loader2 size={14} className="animate-spin" /> {busy.msg}
          </p>
          <Progress value={busy.p} className="mt-2" />
          <p className="mt-2 text-[11px] text-ink-500">Rendering runs faster than real time. You can switch tabs.</p>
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
    </div>
  )
}

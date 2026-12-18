import { useEffect, useRef, useState } from 'react'
import { Upload, Trash2, Mic, Link2, Compass, HardDrive, Film } from 'lucide-react'
import { useStore } from '../store'
import { useBlobUrl } from '../lib/hooks'
import { listTakes, storageEstimate } from '../lib/db'
import { Button, Empty, Progress } from '../components/ui'
import { fmtBytes, fmtTime } from '../lib/util'
import type { Pack } from '../lib/types'
import { gamebanana, parseGameBananaUrl } from '../lib/sources/gamebanana'

function PackCard({ p, recorded }: { p: Pack; recorded: number }) {
  const icon = useBlobUrl(p.iconKey)
  const openPack = useStore((s) => s.openPack)
  const del = useStore((s) => s.deletePack)
  const pct = p.lines.length ? recorded / p.lines.length : 0
  return (
    <div className="group panel overflow-hidden transition hover:border-ink-500">
      <button onClick={() => openPack(p.id)} className="relative block aspect-video w-full overflow-hidden bg-ink-800 text-left">
        {(icon || p.thumbUrl) && <img src={icon ?? p.thumbUrl} alt="" className="h-full w-full object-cover transition duration-300 group-hover:scale-105" />}
        <div className="absolute inset-0 bg-gradient-to-t from-ink-950 via-transparent" />
        <span className="tc absolute top-2 right-2 rounded-md bg-ink-950/80 px-1.5 py-0.5 text-[11px]">{fmtTime(p.duration)}</span>
        <span className="absolute bottom-2 left-3 flex items-center gap-1.5 rounded-full bg-amber px-3 py-1 text-xs font-bold text-ink-950 opacity-0 transition group-hover:opacity-100">
          <Mic size={13} /> Dub
        </span>
      </button>
      <div className="p-3">
        <p className="line-clamp-1 font-semibold" title={p.title}>
          {p.title}
        </p>
        <p className="line-clamp-1 text-xs text-ink-400">
          {p.lines.length} lines · {p.characters.slice(0, 3).join(', ') || 'unknown cast'}
          {p.characters.length > 3 ? '…' : ''}
        </p>
        <div className="mt-2.5 flex items-center gap-2">
          <Progress value={pct} tone="take" className="flex-1" />
          <span className="tc text-[11px] text-ink-300">
            {recorded}/{p.lines.length}
          </span>
          <button
            className="text-ink-500 opacity-0 transition group-hover:opacity-100 hover:text-rec"
            title="Delete pack and its takes"
            onClick={() => confirm(`Delete "${p.title}" and all its takes from this browser?`) && del(p.id)}
          >
            <Trash2 size={15} />
          </button>
        </div>
      </div>
    </div>
  )
}

export default function Library() {
  const packs = useStore((s) => s.packs)
  const go = useStore((s) => s.go)
  const importZip = useStore((s) => s.importZip)
  const importUrl = useStore((s) => s.importUrl)
  const importCatalog = useStore((s) => s.importCatalog)
  const notify = useStore((s) => s.notify)
  const fileRef = useRef<HTMLInputElement>(null)
  const [recorded, setRecorded] = useState<Record<string, number>>({})
  const [usage, setUsage] = useState({ used: 0, quota: 0 })
  const [link, setLink] = useState('')

  useEffect(() => {
    ;(async () => {
      const r: Record<string, number> = {}
      for (const p of packs) r[p.id] = new Set((await listTakes(p.id)).map((t) => t.lineId)).size
      setRecorded(r)
      setUsage(await storageEstimate())
    })()
  }, [packs])

  const submitLink = async () => {
    const s = link.trim()
    if (!s) return
    const gb = parseGameBananaUrl(s)
    setLink('')
    if (gb && /\/mods\//.test(s)) {
      try {
        const d = await gamebanana.detail(gb)
        if (!d.files.length) return notify('That GameBanana page has no ZIP files', 'error')
        importCatalog(d, d.files[0])
      } catch (e) {
        notify((e as Error).message, 'error')
      }
    } else if (/^https?:\/\//.test(s)) importUrl(s)
    else notify('Paste a GameBanana mod link or a direct .zip link', 'error')
  }

  return (
    <div className="mx-auto max-w-7xl p-4 md:p-8">
      <header className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-3xl font-extrabold tracking-tight md:text-4xl">My packs</h1>
          <p className="mt-1 flex items-center gap-1.5 text-sm text-ink-400">
            <HardDrive size={14} /> Stored in this browser · {fmtBytes(usage.used)} used
            {usage.quota ? ` of ${fmtBytes(usage.quota)}` : ''}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="primary" onClick={() => go('browse')}>
            <Compass size={16} /> Browse packs
          </Button>
          <Button variant="outline" onClick={() => fileRef.current?.click()}>
            <Upload size={16} /> Import ZIP
          </Button>
          <input
            ref={fileRef}
            type="file"
            accept=".zip,.rar,.7z,application/zip"
            multiple
            hidden
            onChange={(e) => {
              ;[...(e.target.files ?? [])].forEach((f) => importZip(f))
              e.target.value = ''
            }}
          />
        </div>
      </header>

      <div className="panel mb-8 flex items-center gap-2 p-2 pl-4">
        <Link2 size={16} className="shrink-0 text-ink-400" />
        <input
          value={link}
          onChange={(e) => setLink(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && submitLink()}
          placeholder="Paste a GameBanana pack link or a direct .zip URL — it imports without touching your downloads folder"
          className="min-w-0 flex-1 bg-transparent py-2 text-sm outline-none placeholder:text-ink-500"
        />
        <Button size="sm" onClick={submitLink} disabled={!link.trim()}>
          Import
        </Button>
      </div>

      {packs.length ? (
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4">
          {packs.map((p) => (
            <PackCard key={p.id} p={p} recorded={recorded[p.id] ?? 0} />
          ))}
        </div>
      ) : (
        <Empty icon={<Film size={48} />} title="No packs yet">
          Browse thousands of community dub packs and import them in one click, or drop a pack ZIP anywhere on this page.
          <div className="mt-4">
            <Button variant="primary" onClick={() => go('browse')}>
              <Compass size={16} /> Find a scene to dub
            </Button>
          </div>
        </Empty>
      )}
    </div>
  )
}

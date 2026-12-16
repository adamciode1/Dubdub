import { useEffect, useState, type ReactNode } from 'react'
import { Clapperboard, Compass, Library as LibIcon, Users, Scissors, LifeBuoy, CheckCircle2, AlertTriangle, X, Loader2 } from 'lucide-react'
import { useStore, type Route } from './store'
import { kvGet } from './lib/db'
import { Progress } from './components/ui'
import Library from './pages/Library'
import Browse from './pages/Browse'
import Studio from './pages/Studio'
import Party, { Premiere } from './pages/Party'
import { useParty } from './lib/party'
import Maker from './pages/Maker'
import Help from './pages/Help'

const NAV: { id: Route; label: string; icon: ReactNode }[] = [
  { id: 'browse', label: 'Browse packs', icon: <Compass size={20} /> },
  { id: 'library', label: 'My packs', icon: <LibIcon size={20} /> },
  { id: 'studio', label: 'Studio', icon: <Clapperboard size={20} /> },
  { id: 'party', label: 'Dub together', icon: <Users size={20} /> },
  { id: 'maker', label: 'Pack maker', icon: <Scissors size={20} /> },
  { id: 'help', label: 'Help', icon: <LifeBuoy size={20} /> },
]

export function Logo({ small }: { small?: boolean }) {
  return (
    <div className="flex items-center gap-2 select-none">
      <svg viewBox="0 0 64 64" className={small ? 'h-7 w-7' : 'h-8 w-8'}>
        <circle cx="24" cy="32" r="12" fill="#ff3b30" />
        <path d="M40 18c6 3 10 8 10 14s-4 11-10 14" stroke="#ffb020" strokeWidth="5" fill="none" strokeLinecap="round" />
        <path d="M38 25c3 2 4 4 4 7s-1 5-4 7" stroke="#ffb020" strokeWidth="4" fill="none" strokeLinecap="round" />
      </svg>
      {!small && <span className="text-xl font-extrabold tracking-tight">DubDub</span>}
    </div>
  )
}

function ImportQueue() {
  const imports = useStore((s) => s.imports)
  const remove = useStore((s) => s.removeImport)
  const openPack = useStore((s) => s.openPack)
  if (!imports.length) return null
  return (
    <div className="fixed right-3 bottom-20 z-40 flex w-80 max-w-[calc(100vw-1.5rem)] flex-col gap-2 md:bottom-4">
      {imports.slice(-4).map((j) => {
        const done = j.progress.phase === 'done'
        return (
          <div key={j.key} className="panel fade-in flex gap-3 p-3 shadow-xl">
            {j.thumb ? <img src={j.thumb} className="h-12 w-16 shrink-0 rounded-md object-cover" alt="" /> : <div className="h-12 w-16 shrink-0 rounded-md bg-ink-700" />}
            <div className="min-w-0 flex-1">
              <div className="flex items-start gap-2">
                <p className="flex-1 truncate text-sm font-semibold">{j.title}</p>
                <button onClick={() => remove(j.key)} className="text-ink-400 hover:text-ink-100" aria-label="Dismiss">
                  <X size={14} />
                </button>
              </div>
              <p className={`truncate text-xs ${j.error ? 'text-rec' : 'text-ink-300'}`}>
                {j.error ? <AlertTriangle size={11} className="mr-1 inline" /> : !done && <Loader2 size={11} className="mr-1 inline animate-spin" />}
                {j.progress.message}
              </p>
              {!done && !j.error && <Progress className="mt-1.5" value={phaseProgress(j.progress.phase, j.progress.progress)} />}
              {done && j.packId && (
                <button
                  className="mt-1 text-xs font-semibold text-amber hover:underline"
                  onClick={() => {
                    remove(j.key)
                    openPack(j.packId!)
                  }}
                >
                  Dub it now →
                </button>
              )}
            </div>
          </div>
        )
      })}
    </div>
  )
}

const phaseProgress = (phase: string, p: number) => {
  const w: Record<string, [number, number]> = { download: [0, 0.5], unzip: [0.5, 0.55], audio: [0.55, 0.65], video: [0.65, 0.97], save: [0.97, 1] }
  const [a, b] = w[phase] ?? [0, 1]
  return a + (b - a) * p
}

function Toast() {
  const t = useStore((s) => s.toast)
  if (!t) return null
  return (
    <div className="fixed top-4 left-1/2 z-[60] -translate-x-1/2">
      <div className={`panel fade-in flex items-center gap-2 px-4 py-2.5 text-sm shadow-xl ${t.kind === 'error' ? 'border-rec/50' : ''}`}>
        {t.kind === 'error' ? <AlertTriangle size={16} className="text-rec" /> : <CheckCircle2 size={16} className="text-take" />}
        {t.text}
      </div>
    </div>
  )
}

function GlobalDrop() {
  const [over, setOver] = useState(false)
  const importZip = useStore((s) => s.importZip)
  useEffect(() => {
    let depth = 0
    const enter = (e: DragEvent) => {
      if (!e.dataTransfer?.types.includes('Files')) return
      depth++
      setOver(true)
    }
    const leave = () => {
      depth = Math.max(0, depth - 1)
      if (!depth) setOver(false)
    }
    const over = (e: DragEvent) => e.preventDefault()
    const drop = (e: DragEvent) => {
      e.preventDefault()
      depth = 0
      setOver(false)
      const files = [...(e.dataTransfer?.files ?? [])].filter((f) => /\.zip$/i.test(f.name))
      if ((e.target as HTMLElement)?.closest?.('[data-own-drop]')) return
      files.forEach((f) => importZip(f))
    }
    window.addEventListener('dragenter', enter)
    window.addEventListener('dragleave', leave)
    window.addEventListener('dragover', over)
    window.addEventListener('drop', drop)
    return () => {
      window.removeEventListener('dragenter', enter)
      window.removeEventListener('dragleave', leave)
      window.removeEventListener('dragover', over)
      window.removeEventListener('drop', drop)
    }
  }, [importZip])
  if (!over) return null
  return (
    <div className="pointer-events-none fixed inset-0 z-[70] flex items-center justify-center bg-ink-950/80 backdrop-blur">
      <div className="rounded-3xl border-2 border-dashed border-amber px-12 py-10 text-center">
        <p className="text-2xl font-bold">Drop pack ZIPs to import</p>
        <p className="text-ink-300">Keep them zipped — they stay in this browser</p>
      </div>
    </div>
  )
}

export default function App() {
  const route = useStore((s) => s.route)
  const go = useStore((s) => s.go)
  const pack = useStore((s) => s.pack)
  const refreshPacks = useStore((s) => s.refreshPacks)
  const openPack = useStore((s) => s.openPack)
  const partyStatus = useParty((s) => s.status)

  useEffect(() => {
    refreshPacks().then(async () => {
      const m = location.hash.match(/^#\/studio\/(.+)$/)
      if (m) return openPack(decodeURIComponent(m[1]))
      if (route === 'studio') {
        const last = await kvGet<string>('lastPack')
        if (last) openPack(last)
      }
      if (!location.hash) {
        const packs = useStore.getState().packs
        go(packs.length ? 'library' : 'browse')
      }
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const page =
    route === 'browse' ? <Browse /> : route === 'studio' ? <Studio /> : route === 'party' ? <Party /> : route === 'maker' ? <Maker /> : route === 'help' ? <Help /> : <Library />

  return (
    <div className="flex h-full">
      <aside className="hidden w-60 shrink-0 flex-col border-r border-ink-800 bg-ink-950 p-4 md:flex">
        <button onClick={() => go('browse')} className="mb-8 px-2 text-left">
          <Logo />
        </button>
        <nav className="flex flex-col gap-1">
          {NAV.map((n) => (
            <button
              key={n.id}
              onClick={() => go(n.id)}
              className={`flex items-center gap-3 rounded-xl px-3 py-2.5 text-left text-[15px] transition ${route === n.id ? 'bg-ink-800 text-ink-100' : 'text-ink-300 hover:bg-ink-850 hover:text-ink-100'}`}
            >
              <span className={route === n.id ? 'text-amber' : ''}>{n.icon}</span>
              {n.label}
            </button>
          ))}
        </nav>
        {pack && (
          <button onClick={() => go('studio')} className="mt-6 rounded-xl border border-ink-700 bg-ink-850 p-3 text-left hover:border-ink-600">
            <p className="text-[11px] tracking-widest text-ink-400 uppercase">Now dubbing</p>
            <p className="line-clamp-2 text-sm font-semibold">{pack.title}</p>
          </button>
        )}
        <div className="mt-auto px-2 text-xs leading-relaxed text-ink-400">
          Packs are community-made on{' '}
          <a className="underline hover:text-ink-200" href="https://gamebanana.com/mods/cats/44064" target="_blank" rel="noreferrer">
            GameBanana
          </a>
          . Everything you import and record stays in this browser.
        </div>
      </aside>
      <main className="min-w-0 flex-1 overflow-y-auto pb-20 md:pb-0">{page}</main>
      <nav className="fixed right-0 bottom-0 left-0 z-30 flex justify-around border-t border-ink-800 bg-ink-950/95 py-1.5 backdrop-blur md:hidden">
        {NAV.slice(0, 5).map((n) => (
          <button key={n.id} onClick={() => go(n.id)} className={`flex flex-col items-center gap-0.5 px-2 py-1 text-[10px] ${route === n.id ? 'text-amber' : 'text-ink-300'}`}>
            {n.icon}
            {n.label.split(' ')[0]}
          </button>
        ))}
      </nav>
      {partyStatus === 'premiere' && <Premiere />}
      <ImportQueue />
      <Toast />
      <GlobalDrop />
    </div>
  )
}

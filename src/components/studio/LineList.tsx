import { useEffect, useRef } from 'react'
import { CheckCircle2, Circle, Lock } from 'lucide-react'
import { useStore } from '../../store'
import { charColor, fmtTime } from '../../lib/util'

export default function LineList() {
  const pack = useStore((s) => s.pack)!
  const project = useStore((s) => s.project)
  const lineIndex = useStore((s) => s.lineIndex)
  const setLine = useStore((s) => s.setLine)
  const filter = useStore((s) => s.characterFilter)
  const setFilter = useStore((s) => s.setCharacterFilter)
  const party = useStore((s) => s.partyLines)
  const activeRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    activeRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }, [lineIndex])

  return (
    <div className="flex h-full min-h-0 flex-col">
      {pack.characters.length > 1 && (
        <div className="flex flex-wrap gap-1.5 border-b border-ink-700 p-3">
          <button onClick={() => setFilter(null)} className={`rounded-full px-2.5 py-1 text-xs ${!filter ? 'bg-ink-100 text-ink-950' : 'bg-ink-800 text-ink-300'}`}>
            All
          </button>
          {pack.characters.map((c) => (
            <button
              key={c}
              onClick={() => setFilter(filter === c ? null : c)}
              className={`flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs ${filter === c ? 'bg-ink-100 text-ink-950' : 'bg-ink-800 text-ink-300'}`}
            >
              <span className="h-2 w-2 rounded-full" style={{ background: charColor(c) }} />
              {c}
            </button>
          ))}
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-y-auto p-2">
        {pack.lines.map((l, i) => {
          if (filter && !l.characters.includes(filter)) return null
          const done = !!project?.lines[l.id]?.activeTakeId
          const locked = party && !party.has(l.id)
          const active = i === lineIndex
          return (
            <button
              key={l.id}
              ref={active ? activeRef : undefined}
              onClick={() => setLine(i)}
              className={`mb-1 flex w-full gap-2.5 rounded-xl p-2.5 text-left transition ${active ? 'bg-ink-700' : 'hover:bg-ink-800'} ${locked ? 'opacity-45' : ''}`}
            >
              <span className="mt-0.5 shrink-0">
                {locked ? <Lock size={16} className="text-ink-500" /> : done ? <CheckCircle2 size={16} className="text-take" /> : <Circle size={16} className="text-ink-500" />}
              </span>
              <span className="min-w-0 flex-1">
                <span className="flex items-center gap-2 text-[11px]">
                  <span className="font-semibold" style={{ color: charColor(l.characters[0]) }}>
                    {l.characters.join(' & ') || `Line ${i + 1}`}
                  </span>
                  <span className="tc ml-auto text-ink-500">{fmtTime(l.start)}</span>
                </span>
                <span className="line-clamp-2 text-[13px] leading-snug text-ink-200">{l.caption || '…'}</span>
              </span>
            </button>
          )
        })}
      </div>
    </div>
  )
}

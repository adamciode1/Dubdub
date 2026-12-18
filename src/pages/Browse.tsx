import { useEffect, useMemo, useRef, useState } from 'react'
import { Search, Download, ExternalLink, Eye, Heart, Loader2, Check, ShieldCheck, EyeOff, Mic, Users } from 'lucide-react'
import { useStore } from '../store'
import { SOURCES, gbThumb } from '../lib/sources'
import { ROLE_BUCKETS, loadRolesIndex, refreshLive, searchByRoles, type RoleBucket } from '../lib/sources/roles'
import type { CatalogDetail, CatalogItem, CatalogQuery } from '../lib/sources/types'
import { useDebounced } from '../lib/hooks'
import { Button, Modal } from '../components/ui'
import { fmtBytes } from '../lib/util'

function sanitize(html: string) {
  const doc = new DOMParser().parseFromString(html, 'text/html')
  const ok = new Set(['P', 'BR', 'B', 'STRONG', 'I', 'EM', 'U', 'UL', 'OL', 'LI', 'A', 'SPAN', 'DIV', 'H1', 'H2', 'H3', 'BLOCKQUOTE'])
  const walk = (n: Element) => {
    for (const c of [...n.children]) {
      if (!ok.has(c.tagName)) {
        c.replaceWith(...c.childNodes)
        continue
      }
      for (const a of [...c.attributes]) if (!(c.tagName === 'A' && a.name === 'href')) c.removeAttribute(a.name)
      if (c.tagName === 'A') {
        const href = c.getAttribute('href') ?? ''
        if (!/^https?:/i.test(href)) c.removeAttribute('href')
        c.setAttribute('target', '_blank')
        c.setAttribute('rel', 'noreferrer noopener')
      }
      walk(c)
    }
  }
  walk(doc.body)
  return doc.body.innerHTML
}

function Thumb({ item, blur }: { item: CatalogItem; blur: boolean }) {
  const [src, setSrc] = useState(item.thumb)
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (item.thumb || !item.resolveTo || !ref.current) return
    const io = new IntersectionObserver(([e]) => {
      if (e.isIntersecting) {
        gbThumb(item.resolveTo!.id).then(setSrc)
        io.disconnect()
      }
    })
    io.observe(ref.current)
    return () => io.disconnect()
  }, [item])
  return (
    <div ref={ref} className="relative aspect-video overflow-hidden bg-ink-800">
      {src && <img src={src} loading="lazy" alt="" className={`h-full w-full object-cover transition duration-300 group-hover:scale-105 ${blur ? 'scale-110 blur-xl' : ''}`} />}
      {blur && (
        <div className="absolute inset-0 flex items-center justify-center text-xs font-semibold text-ink-200">
          <EyeOff size={14} className="mr-1" /> Mature content
        </div>
      )}
    </div>
  )
}

export default function Browse() {
  const [sourceId, setSourceId] = useState(SOURCES[0].id)
  const source = SOURCES.find((s) => s.id === sourceId)!
  const [q, setQ] = useState('')
  const dq = useDebounced(q, 350)
  const [cat, setCat] = useState('')
  const [roleF, setRoleF] = useState<RoleBucket | ''>(() => (new URLSearchParams(location.hash.split('?')[1] ?? '').get('roles') as RoleBucket) || '')
  const [checking, setChecking] = useState<{ done: number; total: number } | null>(null)
  const [unresolved, setUnresolved] = useState(0)
  const [roleIndex, setRoleIndex] = useState<Map<number, { r?: number; e?: string; ln?: number }>>(new Map())
  useEffect(() => {
    loadRolesIndex().then((d) => setRoleIndex(d.items))
  }, [])
  // when a role filter is used, fold in packs newer than the index (or whose scan failed) in the background,
  // then refresh the list once
  const [liveTick, setLiveTick] = useState(0)
  useEffect(() => {
    if (!roleF) return
    let alive = true
    refreshLive((done, total) => alive && setChecking(total && done < total ? { done, total } : null)).then(() => {
      if (!alive) return
      setChecking(null)
      setLiveTick((t) => t + 1)
    })
    return () => {
      alive = false
    }
  }, [roleF])
  // one search function for both modes: role filter -> role table, otherwise the live source
  const runSearch = (q: CatalogQuery, signal?: AbortSignal) => {
    if (!roleF) {
      setUnresolved(0)
      return source.search(q, signal)
    }
    if (source.id === 'gamebanana')
      return searchByRoles({ ...q, roles: roleF }).then((r) => {
        setUnresolved(r.complete ? r.unresolved : 0)
        return r
      })
    setUnresolved(0)
    return source.search({ ...q, roles: roleF }, signal)
  }
  const [sort, setSort] = useState(source.sorts[0].id)
  const [cats, setCats] = useState<{ id: string; name: string; count: number }[]>([])
  const [items, setItems] = useState<CatalogItem[]>([])
  const [total, setTotal] = useState(0)
  const [page, setPage] = useState(1)
  const [hasMore, setHasMore] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [detail, setDetail] = useState<CatalogDetail | null>(null)
  const [detailLoading, setDetailLoading] = useState<string | null>(null)
  const settings = useStore((s) => s.settings)
  const setSettings = useStore((s) => s.setSettings)
  const packs = useStore((s) => s.packs)
  const imports = useStore((s) => s.imports)
  const importCatalog = useStore((s) => s.importCatalog)
  const openPack = useStore((s) => s.openPack)
  const sentinel = useRef<HTMLDivElement>(null)

  const owned = useMemo(() => {
    const m = new Map<string, string>()
    for (const p of packs) if (p.source.type === 'gamebanana') m.set(String(p.source.modId), p.id)
    return m
  }, [packs])

  useEffect(() => {
    setError('')
    setCat('')
    setSort(source.sorts[0].id)
    setCats([])
    source.categories().then(setCats).catch(() => {})
  }, [source])

  // reset + first page
  useEffect(() => {
    const ac = new AbortController()
    setLoading(true)
    setError('')
    setPage(1)
    runSearch({ query: dq, category: cat, sort, page: 1, perPage: 24 }, ac.signal)
      .then((r) => {
        setItems(r.items)
        setTotal(r.total)
        setHasMore(r.hasMore)
      })
      .catch((e) => e.name !== 'AbortError' && setError(e.message))
      .finally(() => setLoading(false))
    return () => ac.abort()
  }, [source, dq, cat, sort, roleF, liveTick]) // eslint-disable-line react-hooks/exhaustive-deps

  const loadMore = () => {
    if (loading || !hasMore) return
    setLoading(true)
    runSearch({ query: dq, category: cat, sort, page: page + 1, perPage: 24 })
      .then((r) => {
        setItems((it) => [...it, ...r.items.filter((x) => !it.some((y) => y.id === x.id))])
        setHasMore(r.hasMore)
        setPage(page + 1)
      })
      .catch((e) => setError(e.message))
      .finally(() => setLoading(false))
  }

  useEffect(() => {
    if (!sentinel.current) return
    const io = new IntersectionObserver(([e]) => e.isIntersecting && loadMore(), { rootMargin: '600px' })
    io.observe(sentinel.current)
    return () => io.disconnect()
  })

  const openDetail = async (item: CatalogItem) => {
    setDetailLoading(item.id)
    try {
      const d = await source.detail(item.id)
      setDetail({ ...d, thumb: d.thumb ?? item.thumb })
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setDetailLoading(null)
    }
  }

  const quickImport = async (item: CatalogItem) => {
    const d = await source.detail(item.id)
    if (!d.files.length) return setError('No ZIP file on that pack page')
    importCatalog({ ...d, thumb: d.thumb ?? item.thumb }, d.files[0])
  }

  const importing = (id: string) => imports.some((j) => j.modId === id && !j.error && j.progress.phase !== 'done')

  return (
    <div className="mx-auto max-w-7xl p-4 md:p-8">
      <header className="mb-6">
        <h1 className="text-3xl font-extrabold tracking-tight md:text-4xl">Pick a scene. Steal the voices.</h1>
        <p className="mt-1 text-ink-300">
          {total ? total.toLocaleString() : 'Thousands of'} community dub packs, imported straight into your browser. No downloads folder, no unzipping.
        </p>
      </header>

      <div className="mb-4 flex flex-wrap items-center gap-2">
        {SOURCES.map((s) => (
          <button
            key={s.id}
            onClick={() => setSourceId(s.id)}
            className={`rounded-full border px-4 py-1.5 text-sm transition ${s.id === sourceId ? 'border-amber bg-amber/10 text-amber' : 'border-ink-700 text-ink-300 hover:border-ink-500'}`}
          >
            {s.name}
          </button>
        ))}
        <a href={source.homepage} target="_blank" rel="noreferrer" className="ml-1 text-xs text-ink-400 hover:text-ink-200">
          source <ExternalLink size={11} className="inline" />
        </a>
      </div>

      <div className="sticky top-0 z-20 -mx-4 mb-4 flex flex-wrap items-center gap-2 bg-ink-900/95 px-4 py-3 backdrop-blur md:-mx-8 md:px-8">
        <div className="flex min-w-[220px] flex-1 items-center gap-2 rounded-xl border border-ink-700 bg-ink-850 px-3 focus-within:border-amber/60">
          <Search size={16} className="text-ink-400" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Shrek, SpongeBob, Breaking Bad…" className="h-10 flex-1 bg-transparent text-sm outline-none" />
          {loading && <Loader2 size={15} className="animate-spin text-ink-400" />}
        </div>
        <select value={sort} onChange={(e) => setSort(e.target.value)} className="h-10 rounded-xl border border-ink-700 bg-ink-850 px-3 text-sm">
          {source.sorts.map((s) => (
            <option key={s.id} value={s.id}>
              {s.label}
            </option>
          ))}
        </select>
        <button
          onClick={() => setSettings({ showNsfw: !settings.showNsfw })}
          className={`flex h-10 items-center gap-1.5 rounded-xl border px-3 text-sm ${settings.showNsfw ? 'border-rec/50 text-rec' : 'border-ink-700 text-ink-300'}`}
          title="Mature content is blurred by default"
        >
          {settings.showNsfw ? <Eye size={15} /> : <EyeOff size={15} />} Mature
        </button>
        <div className="flex w-full items-center gap-1.5 overflow-x-auto pb-1" data-testid="role-filter">
          <span className="mr-1 shrink-0 text-xs font-semibold tracking-wide text-ink-400 uppercase">Roles</span>
          <Chip active={!roleF} onClick={() => setRoleF('')}>
            Any
          </Chip>
          {ROLE_BUCKETS.map((b) => (
            <Chip key={b} active={roleF === b} onClick={() => setRoleF(roleF === b ? '' : b)}>
              {b === '4+' ? 'More than 4' : b === '1' ? '1 role' : `${b} roles`}
            </Chip>
          ))}
          {checking && (
            <span className="ml-2 flex shrink-0 items-center gap-1 text-xs text-ink-400">
              <Loader2 size={12} className="animate-spin" /> checking {checking.total - checking.done} new packs…
            </span>
          )}
          {roleF && !checking && unresolved > 0 && <span className="ml-2 shrink-0 text-xs text-ink-500">{unresolved} packs couldn’t be read right now</span>}
        </div>
        <div className="flex w-full gap-1.5 overflow-x-auto pb-1">
          <Chip active={!cat} onClick={() => setCat('')}>
            All
          </Chip>
          {cats.map((c) => (
            <Chip key={c.id} active={cat === c.id} onClick={() => setCat(c.id)}>
              {c.name} <span className="text-ink-500">{c.count}</span>
            </Chip>
          ))}
        </div>
      </div>

      {error && <p className="mb-4 rounded-xl border border-rec/40 bg-rec/10 p-3 text-sm text-rec">Couldn’t reach the pack site: {error}</p>}

      <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
        {items.map((it) => {
          const mine = owned.get(it.id)
          const blur = !!it.nsfw && !settings.showNsfw
          return (
            <div key={it.id} className="group panel overflow-hidden transition hover:border-ink-500">
              <button className="block w-full text-left" onClick={() => openDetail(it)}>
                <Thumb item={it} blur={blur} />
              </button>
              <div className="p-3">
                <button className="line-clamp-2 min-h-[2.5rem] text-left text-sm leading-tight font-semibold hover:text-amber" onClick={() => openDetail(it)}>
                  {it.title}
                </button>
                <div className="mt-2 flex items-center gap-2 text-[11px] text-ink-400">
                  <span className="truncate">{it.author}</span>
                  {it.category && <span className="shrink-0 rounded bg-ink-700 px-1.5 py-0.5">{it.category}</span>}
                  {(() => {
                    const ri = it.roles ?? (roleIndex.get(Number(it.resolveTo?.id ?? it.id))?.ln ? roleIndex.get(Number(it.resolveTo?.id ?? it.id))?.r : undefined)
                    return ri ? (
                      <span className="flex shrink-0 items-center gap-1 rounded bg-amber/15 px-1.5 py-0.5 font-semibold text-amber" data-roles={ri} title={it.characters?.join(', ')}>
                        <Users size={10} /> {ri}
                      </span>
                    ) : null
                  })()}
                </div>
                <div className="mt-2.5">
                  {mine ? (
                    <Button size="sm" variant="primary" className="w-full" onClick={() => openPack(mine)}>
                      <Mic size={14} /> Dub
                    </Button>
                  ) : importing(it.id) ? (
                    <Button size="sm" className="w-full" disabled>
                      <Loader2 size={14} className="animate-spin" /> Importing
                    </Button>
                  ) : (
                    <Button size="sm" variant="outline" className="w-full" onClick={() => quickImport(it).catch((e) => setError(e.message))}>
                      {detailLoading === it.id ? <Loader2 size={14} className="animate-spin" /> : <Download size={14} />} Import
                    </Button>
                  )}
                </div>
              </div>
            </div>
          )
        })}
      </div>
      <div ref={sentinel} className="h-10" />
      {!loading && !items.length && !error && <p className="py-12 text-center text-ink-400">No packs match. Try another search.</p>}

      <Modal open={!!detail} onClose={() => setDetail(null)} title={detail?.title} wide>
        {detail && (
          <div className="grid gap-5 md:grid-cols-[1.4fr_1fr]">
            <div>
              <div className="flex snap-x gap-2 overflow-x-auto rounded-xl">
                {(detail.images.length ? detail.images : detail.thumb ? [detail.thumb] : []).map((src) => (
                  <img
                    key={src}
                    src={src}
                    alt=""
                    className={`aspect-video w-full shrink-0 snap-center rounded-xl object-cover ${detail.nsfw && !settings.showNsfw ? 'blur-xl' : ''}`}
                  />
                ))}
              </div>
              {detail.html && (
                <div
                  className="prose-sm mt-4 max-h-60 overflow-y-auto text-sm leading-relaxed text-ink-300 [&_a]:text-amber [&_a]:underline"
                  dangerouslySetInnerHTML={{ __html: sanitize(detail.html) }}
                />
              )}
            </div>
            <div className="flex flex-col gap-3">
              <div className="flex flex-wrap gap-3 text-sm text-ink-300">
                {detail.author && <span>by {detail.author}</span>}
                {detail.views != null && (
                  <span>
                    <Eye size={13} className="inline" /> {detail.views.toLocaleString()}
                  </span>
                )}
                {detail.likes != null && (
                  <span>
                    <Heart size={13} className="inline" /> {detail.likes}
                  </span>
                )}
              </div>
              {detail.description && <p className="text-ink-200 italic">“{detail.description}”</p>}
              <p className="text-xs tracking-widest text-ink-400 uppercase">Files</p>
              {detail.files.map((f) => {
                const mine = packs.find((p) => p.id === `gb-${f.id}`)
                return (
                  <div key={f.id} className="rounded-xl border border-ink-700 p-3">
                    <p className="truncate text-sm font-semibold">{f.name}</p>
                    <p className="mt-0.5 flex items-center gap-2 text-xs text-ink-400">
                      {fmtBytes(f.size)}
                      {f.clean && (
                        <span className="flex items-center gap-1 text-take">
                          <ShieldCheck size={12} /> scanned clean
                        </span>
                      )}
                    </p>
                    {mine ? (
                      <Button className="mt-2 w-full" variant="primary" onClick={() => openPack(mine.id)}>
                        <Check size={16} /> In your library — dub it
                      </Button>
                    ) : (
                      <Button
                        className="mt-2 w-full"
                        variant="primary"
                        onClick={() => {
                          importCatalog(detail, f)
                          setDetail(null)
                        }}
                      >
                        <Download size={16} /> Import to browser
                      </Button>
                    )}
                  </div>
                )
              })}
              {!detail.files.length && <p className="text-sm text-ink-400">This page has no ZIP download.</p>}
              <a href={detail.url} target="_blank" rel="noreferrer" className="mt-auto text-sm text-ink-400 hover:text-ink-100">
                View on GameBanana <ExternalLink size={12} className="inline" />
              </a>
            </div>
          </div>
        )}
      </Modal>
    </div>
  )
}

function Chip({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      onClick={onClick}
      className={`shrink-0 rounded-full px-3 py-1 text-xs capitalize transition ${active ? 'bg-ink-100 text-ink-950' : 'bg-ink-800 text-ink-300 hover:bg-ink-700'}`}
    >
      {children}
    </button>
  )
}

/**
 * Role-count filter for the pack browser.
 * 1) public/roles-index.json: every GameBanana Dub Mode pack, built by scripts/build-roles-index.ts
 *    (refreshed daily by a GitHub Action);
 * 2) packs added after the index was built, found on GameBanana's newest-first listing;
 * 3) packs whose index scan failed;
 * (2) and (3) are resolved live through /api/roles. So no pack is missing from a role bucket.
 */
import { gbJson, DUB_ROOT_CATEGORY } from './gamebanana'
import type { CatalogItem, CatalogPage, CatalogQuery } from './types'

export type RoleBucket = '1' | '2' | '3' | '4' | '4+'
export const ROLE_BUCKETS: RoleBucket[] = ['1', '2', '3', '4', '4+']
export const inBucket = (roles: number, b: RoleBucket) => (b === '4+' ? roles > 4 : roles === Number(b))

export interface IndexItem {
  i: number
  n: string
  s: number
  a: number
  m: number
  v: number
  x: 0 | 1
  t: string
  au: string
  f?: number
  z?: number
  ln?: number
  r?: number
  c?: string[]
  d?: number
  l?: number
  e?: string
  u?: string
}

let indexP: Promise<{ builtAt: number; items: Map<number, IndexItem> }> | null = null
export function loadRolesIndex() {
  return (indexP ??= fetch('/roles-index.json')
    .then((r) => (r.ok ? r.json() : { builtAt: 0, items: [] }))
    .then((d: { builtAt: number; imgBase?: string; cols?: string[]; rows?: unknown[][]; items?: IndexItem[] }) => {
      // compact format: column arrays (see scripts/build-roles-index.ts); plain `items` also accepted
      const items: IndexItem[] =
        d.items ??
        (d.rows ?? []).map((row) => {
          const o: Record<string, unknown> = {}
          d.cols!.forEach((k, j) => {
            if (row[j] !== null && row[j] !== undefined) o[k] = row[j]
          })
          if (o.t && d.imgBase && !String(o.t).startsWith('http')) o.t = d.imgBase + o.t
          return o as unknown as IndexItem
        })
      return { builtAt: d.builtAt, items: new Map(items.map((x) => [x.i, x])) }
    })
    .catch(() => ({ builtAt: 0, items: new Map<number, IndexItem>() })))
}

const live = new Map<number, Promise<IndexItem | null>>()
/** Role info for one pack: from the index, or computed live by /api/roles. */
export function liveRoles(base: IndexItem): Promise<IndexItem | null> {
  let p = live.get(base.i)
  if (!p) {
    p = fetch(`/api/roles?mod=${base.i}&m=${base.m}`)
      .then((r) => r.json())
      .then((d: { r?: number; ln?: number; c?: string[]; f?: number; z?: number; u?: string; error?: string }) =>
        d.error || d.r === undefined ? null : { ...base, r: d.r, ln: d.ln, c: d.c, f: d.f, z: d.z, u: d.u, e: undefined },
      )
      .catch(() => null)
    p.then((v) => !v && live.delete(base.i))
    live.set(base.i, p)
  }
  return p
}

async function pool<T>(items: T[], n: number, fn: (t: T) => Promise<void>) {
  let i = 0
  await Promise.all(Array.from({ length: n }, async () => {
    while (i < items.length) await fn(items[i++])
  }))
}

interface GbRec {
  _idRow: number
  _sName: string
  _tsDateAdded: number
  _tsDateModified: number
  _nViewCount?: number
  _sInitialVisibility?: string
  _aSubCategory?: { _sProfileUrl?: string; _sName?: string }
  _aSubmitter?: { _sName?: string }
  _aPreviewMedia?: { _aImages?: { _sBaseUrl: string; _sFile: string; _sFile530?: string }[] }
}
const fromRec = (r: GbRec): IndexItem => {
  const img = r._aPreviewMedia?._aImages?.[0]
  return {
    i: r._idRow,
    n: r._sName,
    s: Number(r._aSubCategory?._sProfileUrl?.match(/cats\/(\d+)/)?.[1] ?? DUB_ROOT_CATEGORY),
    a: r._tsDateAdded,
    m: r._tsDateModified,
    v: r._nViewCount ?? 0,
    x: r._sInitialVisibility === 'warn' || r._sInitialVisibility === 'hide' ? 1 : 0,
    t: img ? `${img._sBaseUrl}/${img._sFile530 ?? img._sFile}` : '',
    au: r._aSubmitter?._sName ?? '',
  }
}

// The live role table: index rows, upgraded in place as /api/roles resolves newer or failed packs.
let table: Map<number, IndexItem> | null = null
let refreshing: Promise<void> | null = null
let refreshed = false

async function baseTable() {
  if (!table) table = new Map((await loadRolesIndex()).items)
  return table
}

/**
 * Resolve packs the index doesn't cover yet (added/changed since it was built, or failed scans).
 * Runs once per session in the background; results are merged into the table as they arrive.
 */
export function refreshLive(onProgress?: (done: number, total: number) => void): Promise<void> {
  if (refreshed) return Promise.resolve()
  return (refreshing ??= (async () => {
    const { builtAt } = await loadRolesIndex()
    const all = await baseTable()
    const fresh: IndexItem[] = []
    // GameBanana's pagination drops a few packs under any single sort, so walk two sorts: newest added and
    // latest modified, each back to a day before the index was built.
    const seen = new Set<number>()
    for (const [sort, key] of [['Generic_Newest', '_tsDateAdded'], ['Generic_LatestModified', '_tsDateModified']] as const) {
      for (let page = 1; page < 40; page++) {
        const d = await gbJson<{ _aRecords: GbRec[] }>(
          `https://gamebanana.com/apiv11/Mod/Index?_nPerpage=50&_nPage=${page}&_aFilters%5BGeneric_Category%5D=${DUB_ROOT_CATEGORY}&_sSort=${sort}`,
        ).catch(() => ({ _aRecords: [] as GbRec[] }))
        for (const r of d._aRecords) {
          if (seen.has(r._idRow)) continue
          seen.add(r._idRow)
          const known = all.get(r._idRow)
          if (!known || known.m !== r._tsDateModified) fresh.push(fromRec(r))
        }
        const oldest = d._aRecords[d._aRecords.length - 1]?.[key] ?? 0
        if (d._aRecords.length < 50 || oldest < builtAt - 86400) break
      }
    }
    // Only new/changed packs are resolved live. Old rows whose scan failed are left to the daily index
    // job: they are almost all huge files that take minutes to range-read, which would cost every
    // visitor (and the edge function) far more than it is worth.
    const todo = fresh
    let done = 0
    onProgress?.(0, todo.length)
    await pool(todo, 6, async (base) => {
      const v = await liveRoles(base)
      if (v) all.set(v.i, v)
      else if (!all.has(base.i)) all.set(base.i, { ...base, e: 'unresolved' })
      onProgress?.(++done, todo.length)
    })
    refreshed = true
  })().finally(() => {
    refreshing = null
  }))
}

/** Back-compat: the full, up-to-date table (waits for the live refresh). */
export async function allRoles(onProgress?: (done: number, total: number) => void) {
  await refreshLive(onProgress)
  return baseTable()
}

export function toCatalogItem(x: IndexItem): CatalogItem {
  return {
    source: 'gamebanana',
    id: String(x.i),
    title: x.n,
    thumb: x.t || undefined,
    author: x.au,
    addedAt: x.a * 1000,
    views: x.v,
    likes: x.l,
    downloads: x.d,
    nsfw: !!x.x,
    url: `https://gamebanana.com/mods/${x.i}`,
    roles: x.r,
    characters: x.c,
  }
}

/** Search the role table (GameBanana source). */
/** Search the role table as it is right now (call refreshLive() to fold in newer/failed packs). */
export async function searchByRoles(q: CatalogQuery & { roles: RoleBucket }): Promise<CatalogPage & { unresolved: number; complete: boolean }> {
  const all = await baseTable()
  const words = (q.query ?? '').toLowerCase().split(/\s+/).filter(Boolean)
  let list = [...all.values()].filter((x) => (x.ln ?? 0) > 0 && x.r !== undefined && !x.e && inBucket(x.r, q.roles))
  if (q.category && q.category !== String(DUB_ROOT_CATEGORY)) list = list.filter((x) => String(x.s) === q.category)
  if (words.length) list = list.filter((x) => words.every((w) => x.n.toLowerCase().includes(w)))
  const key: Record<string, (x: IndexItem) => number> = {
    Generic_MostDownloaded: (x) => x.d ?? 0,
    Generic_MostLiked: (x) => x.l ?? 0,
    Generic_MostViewed: (x) => x.v,
    Generic_Newest: (x) => x.a,
  }
  const k = key[q.sort ?? ''] ?? key.Generic_MostDownloaded
  list.sort((a, b) => k(b) - k(a) || b.i - a.i)
  const per = q.perPage ?? 24
  const page = q.page ?? 1
  return {
    items: list.slice((page - 1) * per, page * per).map(toCatalogItem),
    total: list.length,
    hasMore: page * per < list.length,
    unresolved: [...all.values()].filter((x) => x.e).length,
    complete: refreshed,
  }
}

/** Filter an arbitrary list of GameBanana mod ids (curated source) by role bucket. */
export async function rolesOfMods(ids: number[]) {
  const all = await baseTable()
  const out = new Map<number, number>()
  const missing: IndexItem[] = []
  for (const id of ids) {
    const x = all.get(id)
    if (x && x.r !== undefined && !x.e) {
      if ((x.ln ?? 0) > 0) out.set(id, x.r)
    } else missing.push(x ?? { i: id, n: '', s: 0, a: 0, m: 0, v: 0, x: 0, t: '', au: '' })
  }
  await pool(missing, 6, async (b) => {
    const v = await liveRoles(b)
    if (v) all.set(v.i, v)
    if (v && (v.ln ?? 0) > 0 && v.r !== undefined) out.set(id(v), v.r)
  })
  return out
}
const id = (v: IndexItem) => v.i

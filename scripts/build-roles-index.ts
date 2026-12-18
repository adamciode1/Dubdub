/**
 * Builds public/roles-index.json: every GameBanana "Dub Mode" pack with its role count.
 * Incremental: packs whose _tsDateModified didn't change are reused from the previous index.
 *
 *   npx tsx scripts/build-roles-index.ts            # incremental
 *   FULL=1 npx tsx scripts/build-roles-index.ts     # rescan everything
 *   CONCURRENCY=16 LIMIT=200 npx tsx ...             # tuning / quick test
 *
 * Behind an HTTP proxy run with NODE_USE_ENV_PROXY=1.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { rolesOfZip } from '../src/lib/packRoles'
import { rolesOfArchiveUrl } from './archive-roles'

const API = 'https://gamebanana.com/apiv11'
const CAT = 44064
const OUT = process.env.OUT || 'data/roles-index.json' // full index (incremental state, audits)
const CLIENT_OUT = process.env.CLIENT_OUT || 'public/roles-index.json' // compact copy the browser loads
const IMG_BASE = 'https://images.gamebanana.com/img/ss/mods/'
const RESCAN = new Set(process.env.RESCAN_IDS ? readFileSync(process.env.RESCAN_IDS, 'utf8').split(/\s+/).filter(Boolean).map(Number) : [])
const SAVE_EVERY = Number(process.env.SAVE_EVERY ?? 500)
const CLIENT_COLS = ['i', 'n', 's', 'a', 'm', 'v', 'x', 't', 'au', 'f', 'z', 'ln', 'r', 'd', 'l', 'e', 'u'] as const
const UA = 'DubDub-indexer/1.0 (+https://github.com/adamciode1/Dubdub)'
const CONC = Number(process.env.CONCURRENCY || 12)
const LIMIT = Number(process.env.LIMIT || 0)
const LISTING_CONC = 6

export interface IndexItem {
  i: number // mod id
  n: string // name
  s: number // subcategory id
  a: number // added (unix s)
  m: number // modified (unix s)
  v: number // views
  x: 0 | 1 // mature content
  t: string // thumbnail url
  au: string // submitter
  f?: number // first zip file id
  z?: number // zip size
  ln?: number // dub lines (0 = not a dub pack)
  r?: number // roles
  c?: string[] // character names
  d?: number // downloads
  l?: number // likes
  e?: string // error (scan failed, will be retried)
  k?: 1 // read by downloading the whole archive (RAR / 7z / LZMA zip)
  u?: string // can't be imported (rar, lzma, unavailable...): ln = 0, never retried
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
/** fetch with a hard timeout: a stalled CDN connection must never hang the indexer */
const tfetch: typeof fetch = (u, i) => fetch(u, { ...i, signal: AbortSignal.timeout(Number(process.env.REQ_TIMEOUT || 30_000)) })
/** whole-file downloads: no per-request timeout (the scan timeout still applies) */
const dlFetch: typeof fetch = (u, i) => fetch(u, i)
const withTimeout = <T,>(p: Promise<T>, ms: number) =>
  Promise.race([p, new Promise<T>((_, rej) => setTimeout(() => rej(new Error('scan timeout')), ms))])
async function json<T>(url: string): Promise<T> {
  for (let k = 0; ; k++) {
    try {
      const r = await tfetch(url, { headers: { 'User-Agent': UA, Accept: 'application/json' } })
      if (!r.ok) throw new Error(`${r.status} ${url}`)
      return (await r.json()) as T
    } catch (e) {
      if (k >= 4) throw e
      await sleep(1000 * (k + 1))
    }
  }
}

interface Rec {
  _idRow: number
  _sName: string
  _tsDateAdded: number
  _tsDateModified: number
  _nViewCount?: number
  _sInitialVisibility?: string
  _aSubCategory?: { _sProfileUrl?: string }
  _aSubmitter?: { _sName?: string }
  _aPreviewMedia?: { _aImages?: { _sBaseUrl: string; _sFile: string; _sFile530?: string }[] }
}

/** When the listing was taken: the client's live refresh looks for packs newer than this. */
let listedAt = Math.floor(Date.now() / 1000)

async function listAll(): Promise<Rec[]> {
  const cacheFile = process.env.LIST_CACHE
  if (cacheFile && existsSync(cacheFile)) {
    const c = JSON.parse(readFileSync(cacheFile, 'utf8')) as { at: number; recs: Rec[] }
    if (Date.now() - c.at < 6 * 3600_000) {
      console.error(`using cached listing (${c.recs.length} packs)`)
      listedAt = Math.floor(c.at / 1000)
      return c.recs
    }
  }
  listedAt = Math.floor(Date.now() / 1000)
  const recs = await listPages()
  if (cacheFile) writeFileSync(cacheFile, JSON.stringify({ at: Date.now(), recs }))
  return recs
}

/**
 * GameBanana's offset pagination is not reliable for a single sort: under Generic_Newest, about 56 of
 * ~8,950 packs come back twice and another 56 never appear at all (tested Dec 2026; MostDownloaded
 * loses ~150). Different sorts lose different packs, so we take the union of several sorts and stop
 * once a full round adds nothing (and we hold at least as many packs as GameBanana reports).
 */
const LIST_SORTS = ['Generic_Oldest', 'Generic_LatestModified', 'Generic_Alphabetically', 'Generic_Newest']
async function listPages(): Promise<Rec[]> {
  const all = new Map<number, Rec>()
  type Page = { _aMetadata: { _nRecordCount: number; _bIsComplete: boolean }; _aRecords: Rec[] }
  const url = (page: number, sort: string) =>
    `${API}/Mod/Index?_nPerpage=50&_nPage=${page}&_aFilters%5BGeneric_Category%5D=${CAT}&_sSort=${sort}`
  let total = 0
  for (let round = 1; round <= 3; round++) {
    const before = all.size
    for (const sort of LIST_SORTS) {
      const first = await json<Page>(url(1, sort))
      total = first._aMetadata._nRecordCount
      for (const r of first._aRecords) all.set(r._idRow, r)
      const pages = LIMIT ? Math.ceil(LIMIT / 50) : Math.ceil(total / 50) + 1
      let nextPage = 2
      await Promise.all(
        Array.from({ length: LISTING_CONC }, async () => {
          while (nextPage <= pages) {
            const d = await json<Page>(url(nextPage++, sort))
            for (const r of d._aRecords) all.set(r._idRow, r)
            process.stderr.write(`\rlisting round ${round} ${sort}: ${all.size}/${total}`)
          }
        }),
      )
      if (LIMIT) return [...all.values()]
    }
    process.stderr.write(`\nlisting round ${round}: ${all.size} packs (${all.size - before} new), GameBanana reports ${total}\n`)
    if (round > 1 && all.size === before && all.size >= total) break
  }
  return [...all.values()]
}

async function scan(r: Rec): Promise<IndexItem> {
  const img = r._aPreviewMedia?._aImages?.[0]
  const base: IndexItem = {
    i: r._idRow,
    n: r._sName,
    s: Number(r._aSubCategory?._sProfileUrl?.match(/cats\/(\d+)/)?.[1] ?? CAT),
    a: r._tsDateAdded,
    m: r._tsDateModified,
    v: r._nViewCount ?? 0,
    x: r._sInitialVisibility === 'warn' || r._sInitialVisibility === 'hide' ? 1 : 0,
    t: img ? `${img._sBaseUrl}/${img._sFile530 ?? img._sFile}` : '',
    au: r._aSubmitter?._sName ?? '',
  }
  try {
    const d = await json<{ _aFiles?: { _idRow: number; _sFile: string; _nFilesize: number }[]; _nDownloadCount?: number; _nLikeCount?: number }>(
      `${API}/Mod/${r._idRow}?_csvProperties=_aFiles,_nDownloadCount,_nLikeCount`,
    )
    base.d = d._nDownloadCount ?? 0
    base.l = d._nLikeCount ?? 0
    // same choice as the importer: the first ZIP, else the first RAR/7z
    const files = (d._aFiles ?? []).filter((f) => /\.(zip|rar|7z)$/i.test(f._sFile))
    const zip = files.find((f) => /\.zip$/i.test(f._sFile)) ?? files[0]
    if (!zip) return { ...base, ln: 0, r: 0, c: [], u: 'no-archive' }
    base.f = zip._idRow
    base.z = zip._nFilesize
    const head = await tfetch(`https://gamebanana.com/dl/${zip._idRow}`, { method: 'HEAD', redirect: 'follow', headers: { 'User-Agent': UA } })
    const size = Number(head.headers.get("content-length")) || zip._nFilesize
    const timeout = Number(process.env.SCAN_TIMEOUT || 120_000)
    let pr = /\.zip$/i.test(zip._sFile) ? await withTimeout(rolesOfZip(tfetch, head.url, size, UA), timeout) : null
    // RAR/7z, or a .zip that is really RAR/7z/LZMA: download it whole and read it with 7-Zip
    if (!pr || (pr.unimportable && pr.unimportable !== 'unavailable' && pr.unimportable !== 'not-zip'))
    {
      pr = await withTimeout(rolesOfArchiveUrl(dlFetch, head.url, UA), Number(process.env.ARCHIVE_TIMEOUT || 1_800_000))
      base.k = 1
    }
    return { ...base, ln: pr.lines, r: pr.roles, c: pr.chars, ...(pr.unimportable ? { u: pr.unimportable } : {}) }
  } catch (e) {
    return { ...base, e: String((e as Error).message ?? e).slice(0, 120) }
  }
}

async function main() {
  mkdirSync('data', { recursive: true })
  const prev = new Map<number, IndexItem>()
  if (existsSync(OUT) && !process.env.FULL)
    for (const it of (JSON.parse(readFileSync(OUT, 'utf8')) as { items: IndexItem[] }).items) prev.set(it.i, it)
  const recs = await listAll()
  const todo = recs.filter((r) => {
    const p = prev.get(r._idRow)
    if (p?.e && process.env.RETRY_ERRORS === '0') return false
    // rows from before RAR/7z support: no archive recorded, or marked as an archive we now can read
    if (RESCAN.has(r._idRow)) return true
    const legacy = p && p.ln === 0 && ((!p.f && !p.u) || p.u === 'rar' || p.u === '7z' || p.u === 'lzma')
    return !p || p.e || legacy || p.m !== r._tsDateModified || p.r === undefined
  })
  console.error(`${recs.length} packs listed, ${todo.length} to scan, ${recs.length - todo.length} reused`)
  const done = new Map<number, IndexItem>()
  let n = 0
  const save = () => {
    const items = recs.map((r) => done.get(r._idRow) ?? prev.get(r._idRow)).filter(Boolean) as IndexItem[]
    const builtAt = listedAt
    writeFileSync(OUT, JSON.stringify({ builtAt, category: CAT, count: items.length, items }))
    // compact client copy: column arrays, image base stripped, no character names (~4x smaller gzipped)
    const rows = items.map((x) => CLIENT_COLS.map((k) => (k === 't' && x.t.startsWith(IMG_BASE) ? x.t.slice(IMG_BASE.length) : (x[k] ?? null))))
    writeFileSync(CLIENT_OUT, JSON.stringify({ builtAt, category: CAT, imgBase: IMG_BASE, cols: CLIENT_COLS, rows }))
  }
  let next = 0
  await Promise.all(
    Array.from({ length: CONC }, async () => {
      while (next < todo.length) {
        const r = todo[next++]
        const it = await scan(r)
        // keep previous good data for transient failures
        const p = prev.get(r._idRow)
        // a transient failure keeps the previous good result (m: -1 forces a retry next run), but only a real
        // dub-pack result: an old "not a dub pack" row may just predate RAR/7z support
        done.set(r._idRow, it.e && p && !p.e && (p.ln ?? 0) > 0 ? { ...p, m: -1 } : it)
        if (++n % 25 === 0) {
          process.stderr.write(`\rscanned ${n}/${todo.length}`)
          if (n % SAVE_EVERY === 0) save()
        }
      }
    }),
  )
  save()
  const items = (JSON.parse(readFileSync(OUT, 'utf8')) as { items: IndexItem[] }).items
  const errs = items.filter((x) => x.e)
  console.error(`\nwrote ${OUT}: ${items.length} packs, ${items.filter((x) => (x.ln ?? 0) > 0).length} dub packs, ${errs.length} errors`)
  if (errs.length) console.error(errs.slice(0, 10).map((x) => `${x.i}: ${x.e}`).join('\n'))
}
// exit explicitly: a scan that hit its timeout may still hold an open download
main().then(
  () => process.exit(0),
  (e) => {
    console.error(e)
    process.exit(1)
  },
)

/**
 * GameBanana adapter — the community home of Choicer Voicer "Dub Mode" packs.
 * API calls go through a small cached edge relay; pack files come straight from GameBanana's CDN,
 * so browsing and importing happen entirely in the user's browser.
 */
import type { CatalogItem, CatalogQuery, CatalogPage, CatalogDetail, PackSourceAdapter } from './types'

const API = 'https://gamebanana.com/apiv11'
export const DUB_ROOT_CATEGORY = 44064

interface GbImage {
  _sBaseUrl: string
  _sFile: string
  _sFile530?: string
  _sFile220?: string
}
interface GbRecord {
  _idRow: number
  _sName: string
  _sProfileUrl: string
  _tsDateAdded: number
  _aPreviewMedia?: { _aImages?: GbImage[] }
  _aSubmitter?: { _sName: string }
  _aSubCategory?: { _sName: string }
  _aRootCategory?: { _sName: string }
  _sInitialVisibility?: string
  _nViewCount?: number
  _nLikeCount?: number
  _nDownloadCount?: number
}

const img = (i?: GbImage, size: 220 | 530 | 0 = 530) =>
  i ? `${i._sBaseUrl}/${(size === 530 ? i._sFile530 : size === 220 ? i._sFile220 : undefined) ?? i._sFile}` : undefined

const toItem = (r: GbRecord): CatalogItem => ({
  source: 'gamebanana',
  id: String(r._idRow),
  title: r._sName,
  thumb: img(r._aPreviewMedia?._aImages?.[0]),
  author: r._aSubmitter?._sName,
  category: r._aSubCategory?._sName,
  addedAt: r._tsDateAdded * 1000,
  views: r._nViewCount,
  likes: r._nLikeCount,
  downloads: r._nDownloadCount,
  nsfw: r._sInitialVisibility === 'warn' || r._sInitialVisibility === 'hide',
  url: r._sProfileUrl,
})

let catsCache: { id: string; name: string; count: number }[] | null = null

/**
 * GameBanana JSON via our edge relay (cached; avoids the Cloudflare bot challenge some browsers,
 * notably iOS Safari, get on direct API calls). Falls back to a direct request.
 */
export async function gbJson<T>(url: string, signal?: AbortSignal): Promise<T> {
  const path = url.replace('https://gamebanana.com', '')
  try {
    const r = await fetch(`/api/gb?p=${encodeURIComponent(path)}`, { signal })
    if (r.ok) return (await r.json()) as T
  } catch (e) {
    if ((e as Error).name === 'AbortError') throw e
  }
  const r = await fetch(url, { signal })
  if (!r.ok) throw new Error(`GameBanana ${r.status}`)
  return r.json() as Promise<T>
}
const getJson = gbJson

export const gamebanana: PackSourceAdapter = {
  id: 'gamebanana',
  name: 'GameBanana',
  homepage: 'https://gamebanana.com/mods/cats/44064',
  sorts: [
    { id: 'Generic_MostDownloaded', label: 'Most downloaded' },
    { id: 'Generic_Newest', label: 'Newest' },
    { id: 'Generic_MostLiked', label: 'Most liked' },
    { id: 'Generic_MostViewed', label: 'Most viewed' },
  ],
  async categories() {
    if (catsCache) return catsCache
    const d = await getJson<{ _idRow: number; _sName: string; _nItemCount: number }[]>(
      `${API}/Mod/Categories?_idCategoryRow=${DUB_ROOT_CATEGORY}&_sSort=a_to_z&_bShowEmpty=true`,
    )
    catsCache = d.map((c) => ({ id: String(c._idRow), name: c._sName, count: c._nItemCount }))
    return catsCache
  },
  async search(q: CatalogQuery, signal?: AbortSignal): Promise<CatalogPage> {
    const per = q.perPage ?? 24
    const p = new URLSearchParams()
    p.set('_nPage', String(q.page ?? 1))
    p.set('_nPerpage', String(per))
    p.set('_aFilters[Generic_Category]', q.category || String(DUB_ROOT_CATEGORY))
    if (q.sort) p.set('_sSort', q.sort)
    if (q.query?.trim()) p.set('_aFilters[Generic_Name]', `contains,${q.query.trim()}`)
    const d = await getJson<{ _aMetadata: { _nRecordCount: number; _bIsComplete: boolean }; _aRecords: GbRecord[] }>(`${API}/Mod/Index?${p}`, signal)
    return { items: d._aRecords.map(toItem), total: d._aMetadata._nRecordCount, hasMore: !d._aMetadata._bIsComplete && d._aRecords.length === per }
  },
  async detail(id: string, signal?: AbortSignal): Promise<CatalogDetail> {
    const d = await getJson<
      GbRecord & {
        _sText?: string
        _sDescription?: string
        _aFiles?: { _idRow: number; _sFile: string; _nFilesize: number; _sDownloadUrl: string; _sAvResult?: string; _nDownloadCount?: number }[]
        _aCategory?: { _sName: string }
      }
    >(`${API}/Mod/${id}/ProfilePage`, signal)
    return {
      ...toItem(d),
      category: d._aCategory?._sName,
      description: d._sDescription,
      html: d._sText,
      images: (d._aPreviewMedia?._aImages ?? []).map((i) => img(i, 0)!).filter(Boolean),
      files: (d._aFiles ?? [])
        .filter((f) => /\.(zip|rar|7z)$/i.test(f._sFile))
        // ZIPs first: they unpack without loading 7-Zip
        .sort((a, b) => Number(!/\.zip$/i.test(a._sFile)) - Number(!/\.zip$/i.test(b._sFile)))
        .map((f) => ({
          id: String(f._idRow),
          name: f._sFile,
          size: f._nFilesize,
          downloadUrl: f._sDownloadUrl,
          clean: f._sAvResult ? f._sAvResult === 'clean' : undefined,
          downloads: f._nDownloadCount,
        })),
    }
  },
}

/** Parse "gamebanana.com/mods/123456" links. */
export function parseGameBananaUrl(s: string): string | null {
  const m = s.match(/gamebanana\.com\/(?:mods|dl)\/(\d+)/i)
  return m ? m[1] : null
}

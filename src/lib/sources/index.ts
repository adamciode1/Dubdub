import { gamebanana, gbJson } from './gamebanana'
import { inBucket, rolesOfMods } from './roles'
import type { CatalogItem, CatalogPage, CatalogQuery, PackSourceAdapter } from './types'

interface MirrorEntry {
  id: string
  gbId: number
  title: string
  creator?: string
  nsfw: boolean
  lineCount?: number
  tags: string[]
  popularity: number
}

let mirror: Promise<MirrorEntry[]> | null = null
const loadMirror = () =>
  (mirror ??= fetch('/api/catalog')
    .then((r) => r.json())
    .then((d: { items: MirrorEntry[] }) => d.items ?? [])
    .catch((e) => {
      mirror = null
      throw e
    }))

const TAG_CATS = ['movie', 'tv-show', 'anime', 'animation', 'video-game', 'meme', 'song', 'comedy', 'english', 'spanish', 'korean', 'german']

/**
 * The curated ChoicerVoicer.games library — every entry resolves to its GameBanana original,
 * so files come from GameBanana's CDN, never the mirror.
 */
export const curated: PackSourceAdapter = {
  id: 'curated',
  name: 'ChoicerVoicer.games picks',
  homepage: 'https://choicervoicer.games/dub-packs/',
  sorts: [
    { id: 'popular', label: 'Most popular' },
    { id: 'newest', label: 'Newest' },
    { id: 'az', label: 'A → Z' },
  ],
  async categories() {
    const items = await loadMirror()
    return TAG_CATS.map((t) => ({ id: t, name: t.replace('-', ' '), count: items.filter((i) => i.tags.includes(t)).length })).filter((c) => c.count)
  },
  async search(q: CatalogQuery): Promise<CatalogPage> {
    let items = await loadMirror()
    if (q.roles) {
      const roles = await rolesOfMods(items.map((i) => i.gbId))
      items = items.filter((i) => roles.has(i.gbId) && inBucket(roles.get(i.gbId)!, q.roles!))
    }
    if (q.category) items = items.filter((i) => i.tags.includes(q.category!))
    if (q.query?.trim()) {
      const words = q.query.toLowerCase().split(/\s+/)
      items = items.filter((i) => words.every((w) => (i.title + ' ' + i.tags.join(' ') + ' ' + (i.creator ?? '')).toLowerCase().includes(w)))
    }
    items = [...items].sort((a, b) =>
      q.sort === 'az' ? a.title.localeCompare(b.title) : q.sort === 'newest' ? b.gbId - a.gbId : b.popularity - a.popularity,
    )
    const per = q.perPage ?? 24
    const page = q.page ?? 1
    const slice = items.slice((page - 1) * per, page * per)
    return {
      total: items.length,
      hasMore: page * per < items.length,
      items: slice.map(
        (i): CatalogItem => ({
          source: 'curated',
          id: String(i.gbId),
          title: i.title,
          author: i.creator,
          nsfw: i.nsfw,
          category: i.lineCount ? `${i.lineCount} lines` : undefined,
          url: `https://gamebanana.com/mods/${i.gbId}`,
          resolveTo: { source: 'gamebanana', id: String(i.gbId) },
        }),
      ),
    }
  },
  detail: (id, signal) => gamebanana.detail(id, signal),
}

export const SOURCES: PackSourceAdapter[] = [gamebanana, curated]
export { gamebanana }

/** Lazy GameBanana thumbnail lookup for catalog entries that have none. */
const thumbCache = new Map<string, Promise<string | undefined>>()
export function gbThumb(id: string) {
  let p = thumbCache.get(id)
  if (!p) {
    p = gbJson<{ _aPreviewMedia?: { _aImages?: { _sBaseUrl: string; _sFile: string; _sFile530?: string }[] } }>(
      `https://gamebanana.com/apiv11/Mod/${id}?_csvProperties=_aPreviewMedia`,
    )
      .then((d) => {
        const i = d?._aPreviewMedia?._aImages?.[0]
        return i ? `${i._sBaseUrl}/${i._sFile530 ?? i._sFile}` : undefined
      })
      .catch(() => undefined)
    thumbCache.set(id, p)
  }
  return p
}

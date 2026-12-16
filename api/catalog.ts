/**
 * Edge function: builds a lightweight index of the curated ChoicerVoicer.games pack library.
 * Only metadata + GameBanana pointers are kept; media is always fetched from GameBanana
 * by the user's browser, never from the mirror's CDN.
 */
export const config = { runtime: 'edge' }

interface Entry {
  id: string
  gbId: number
  title: string
  creator?: string
  nsfw: boolean
  lineCount?: number
  tags: string[]
  popularity: number
}

const SOURCE = 'https://choicervoicer.games/dub-packs/'

function parse(html: string): Entry[] {
  const s = html.replace(/\\"/g, '"')
  const out = new Map<string, Entry>()
  const re = /\{"id":"([a-z0-9-]+)","title":"((?:[^"\\]|\\.)*)"([^{}]*?)"popularityScore":(\d+)\}/g
  let m: RegExpExecArray | null
  while ((m = re.exec(s))) {
    const [, id, rawTitle, body, pop] = m
    const gb = body.match(/gamebanana\.com\/mods\/(\d+)/) ?? id.match(/gb-(\d+)$/)
    if (!gb) continue // not on GameBanana -> skip (we never hotlink mirror media)
    const field = (k: string) => body.match(new RegExp(`"${k}":"((?:[^"\\\\]|\\\\.)*)"`))?.[1]
    const tags = body.match(/"tags":\[([^\]]*)\]/)?.[1]
    let title = rawTitle
    try {
      title = JSON.parse(`"${rawTitle}"`)
    } catch {
      /* keep */
    }
    out.set(id, {
      id,
      gbId: Number(gb[1]),
      title,
      creator: field('creator'),
      nsfw: /"nsfw":true/.test(body),
      lineCount: Number(body.match(/"lineCount":(\d+)/)?.[1] ?? 0) || undefined,
      tags: tags ? [...tags.matchAll(/"([^"]+)"/g)].map((x) => x[1]) : [],
      popularity: Number(pop),
    })
  }
  return [...out.values()]
}

export default async function handler(): Promise<Response> {
  try {
    const r = await fetch(SOURCE, { headers: { 'user-agent': 'DubDub catalog indexer (+https://github.com/adamciode1/Dubdub)' } })
    if (!r.ok) throw new Error('upstream ' + r.status)
    const items = parse(await r.text())
    return new Response(JSON.stringify({ source: SOURCE, fetchedAt: Date.now(), count: items.length, items }), {
      headers: {
        'content-type': 'application/json',
        'cache-control': 'public, s-maxage=21600, stale-while-revalidate=86400',
        'access-control-allow-origin': '*',
      },
    })
  } catch (e) {
    return new Response(JSON.stringify({ error: (e as Error).message, items: [] }), { status: 502, headers: { 'content-type': 'application/json' } })
  }
}

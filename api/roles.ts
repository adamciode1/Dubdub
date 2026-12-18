/**
 * Edge function: role count of one GameBanana pack, read with HTTP Range requests
 * (central directory + the small .ini/.txt line files only). Used for packs newer than
 * public/roles-index.json or whose index scan failed. Cached at the edge for a week.
 */
import { rolesOfZip } from '../src/lib/packRoles'

export const config = { runtime: 'edge' }

const UA = 'DubDub/1.0 (+https://github.com/adamciode1/Dubdub)'
const json = (b: unknown, status = 200, cache = 'public, s-maxage=604800, stale-while-revalidate=86400') =>
  new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json', 'access-control-allow-origin': '*', 'cache-control': cache } })

export default async function handler(req: Request): Promise<Response> {
  const mod = new URL(req.url).searchParams.get('mod') ?? ''
  if (!/^\d{1,8}$/.test(mod)) return json({ error: 'bad mod id' }, 400, 'no-store')
  try {
    const r = await fetch(`https://gamebanana.com/apiv11/Mod/${mod}?_csvProperties=_aFiles,_tsDateModified`, { headers: { 'User-Agent': UA } })
    const d = JSON.parse(await r.text()) as { _aFiles?: { _idRow: number; _sFile: string; _nFilesize: number }[]; _tsDateModified?: number }
    const files = (d._aFiles ?? []).filter((f) => /\.(zip|rar|7z)$/i.test(f._sFile))
    const zip = files.find((f) => /\.zip$/i.test(f._sFile))
    // RAR/7z can't be range-read and are too big to download here: the daily index job reads them
    const later = json({ i: Number(mod), error: 'archive: resolved by the daily index' }, 200, 'public, s-maxage=3600')
    if (!zip) return files.length ? later : json({ i: Number(mod), m: d._tsDateModified, ln: 0, r: 0, c: [], u: 'no-archive' })
    const head = await fetch(`https://gamebanana.com/dl/${zip._idRow}`, { method: 'HEAD', redirect: 'follow', headers: { 'User-Agent': UA } })
    const size = Number(head.headers.get('content-length')) || zip._nFilesize
    const pr = await rolesOfZip(fetch, head.url, size, UA)
    if (pr.unimportable === 'rar' || pr.unimportable === '7z' || pr.unimportable === 'lzma') return later
    return json({ i: Number(mod), m: d._tsDateModified, f: zip._idRow, z: size, ln: pr.lines, r: pr.roles, c: pr.chars, u: pr.unimportable })
  } catch (e) {
    return json({ i: Number(mod), error: String((e as Error).message ?? e).slice(0, 120) }, 502, 'no-store')
  }
}

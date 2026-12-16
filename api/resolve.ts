/**
 * Edge function: follows a download link's redirects and returns the final URL.
 * GameBanana's middle hop (files.gamebanana.com) lacks CORS headers, but the final
 * filecacheNN host has them — so the browser downloads directly after this lookup,
 * and no pack bytes ever pass through our servers.
 */
export const config = { runtime: 'edge' }

const ALLOW = [/(^|\.)gamebanana\.com$/]

export default async function handler(req: Request): Promise<Response> {
  const u = new URL(req.url).searchParams.get('url')
  const json = (b: unknown, status = 200) =>
    new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json', 'access-control-allow-origin': '*', 'cache-control': 'public, s-maxage=3600' } })
  if (!u) return json({ error: 'missing url' }, 400)
  let cur: URL
  try {
    cur = new URL(u)
  } catch {
    return json({ error: 'bad url' }, 400)
  }
  for (let hop = 0; hop < 6; hop++) {
    if (cur.protocol !== 'https:' || !ALLOW.some((r) => r.test(cur.hostname))) return json({ error: 'host not allowed' }, 403)
    const r = await fetch(cur.toString(), { method: 'HEAD', redirect: 'manual' })
    const loc = r.headers.get('location')
    if (r.status >= 300 && r.status < 400 && loc) {
      cur = new URL(loc, cur)
      continue
    }
    if (!r.ok) return json({ error: 'upstream ' + r.status }, 502)
    return json({ url: cur.toString(), size: Number(r.headers.get('content-length') ?? 0) || undefined, cors: r.headers.get('access-control-allow-origin') === '*' })
  }
  return json({ error: 'too many redirects' }, 508)
}

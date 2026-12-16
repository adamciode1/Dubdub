/**
 * Edge relay for GameBanana's JSON API (apiv11 only).
 * GameBanana's Cloudflare shows a bot challenge to some browsers (notably iOS Safari) on API calls,
 * which surfaces as "Load failed". Server-side requests aren't challenged, and responses are cached
 * at the edge. Pack files and images are still fetched directly from GameBanana's CDN.
 */
export const config = { runtime: 'edge' }

export default async function handler(req: Request): Promise<Response> {
  const p = new URL(req.url).searchParams.get('p') ?? ''
  if (!/^\/apiv11\/[A-Za-z0-9/_]+(\?.*)?$/.test(p)) return new Response('bad path', { status: 400 })
  const r = await fetch('https://gamebanana.com' + p, {
    headers: { accept: 'application/json', 'user-agent': 'DubDub/1.0 (+https://github.com/adamciode1/Dubdub)' },
  })
  const body = await r.text()
  let ok = r.ok
  if (ok)
    try {
      JSON.parse(body) // some endpoints send JSON with a text/html content-type
    } catch {
      ok = false
    }
  return new Response(ok ? body : JSON.stringify({ error: `GameBanana ${r.status}`, snippet: body.slice(0, 120) }), {
    status: ok ? 200 : 502,
    headers: {
      'content-type': 'application/json',
      'access-control-allow-origin': '*',
      'cache-control': ok ? 'public, s-maxage=300, stale-while-revalidate=3600' : 'no-store',
    },
  })
}

/**
 * Edge function: streaming pass-through for pack ZIPs on hosts that don't send CORS headers.
 * Strict allowlist so this can't be used as an open proxy.
 */
export const config = { runtime: 'edge' }

const ALLOW = [
  /(^|\.)gamebanana\.com$/,
  /^dl\.dropboxusercontent\.com$/,
  /^www\.dropbox\.com$/,
  /^raw\.githubusercontent\.com$/,
  /^objects\.githubusercontent\.com$/,
  /^github\.com$/,
  /^files\.catbox\.moe$/,
  /^cdn\.discordapp\.com$/,
  /^drive\.usercontent\.google\.com$/,
]
const MAX = 400 * 1024 * 1024

export default async function handler(req: Request): Promise<Response> {
  const u = new URL(req.url).searchParams.get('url')
  if (!u) return new Response('missing url', { status: 400 })
  let target: URL
  try {
    target = new URL(u)
  } catch {
    return new Response('bad url', { status: 400 })
  }
  if (target.protocol !== 'https:' || !ALLOW.some((r) => r.test(target.hostname)))
    return new Response('host not allowed', { status: 403 })
  if (target.hostname === 'www.dropbox.com') target.searchParams.set('dl', '1')
  const r = await fetch(target.toString(), { redirect: 'follow' })
  if (!r.ok || !r.body) return new Response('upstream ' + r.status, { status: 502 })
  const len = Number(r.headers.get('content-length') ?? 0)
  if (len > MAX) return new Response('file too large', { status: 413 })
  const h = new Headers({ 'content-type': r.headers.get('content-type') ?? 'application/zip', 'access-control-allow-origin': '*' })
  if (len) h.set('content-length', String(len))
  return new Response(r.body, { headers: h })
}

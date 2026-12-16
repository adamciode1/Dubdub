export const fmtTime = (s: number, ms = false) => {
  if (!isFinite(s)) s = 0
  const sign = s < 0 ? '-' : ''
  s = Math.abs(s)
  const m = Math.floor(s / 60)
  const sec = s - m * 60
  return sign + String(m).padStart(2, '0') + ':' + (ms ? sec.toFixed(2).padStart(5, '0') : String(Math.floor(sec)).padStart(2, '0'))
}

export const fmtBytes = (b: number) => {
  if (b < 1024) return b + ' B'
  if (b < 1024 ** 2) return (b / 1024).toFixed(0) + ' KB'
  if (b < 1024 ** 3) return (b / 1024 ** 2).toFixed(1) + ' MB'
  return (b / 1024 ** 3).toFixed(2) + ' GB'
}

export const dbToGain = (db: number) => Math.pow(10, db / 20)
export const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v))

export async function sha1Hex(buf: ArrayBuffer | Uint8Array) {
  const view = buf instanceof Uint8Array ? buf : new Uint8Array(buf)
  // hash at most first+last 4MB to keep large zips fast, plus the length
  const sample =
    view.byteLength > 8 << 20
      ? concat([view.subarray(0, 4 << 20), view.subarray(view.byteLength - (4 << 20)), new TextEncoder().encode(String(view.byteLength))])
      : view
  const h = await crypto.subtle.digest('SHA-1', sample as BufferSource)
  return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

export function concat(parts: Uint8Array[]) {
  const n = parts.reduce((a, p) => a + p.byteLength, 0)
  const out = new Uint8Array(n)
  let o = 0
  for (const p of parts) {
    out.set(p, o)
    o += p.byteLength
  }
  return out
}

export function downloadBlob(blob: Blob, name: string) {
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = name
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(a.href), 60_000)
}

export const safeName = (s: string) => s.replace(/[^\p{L}\p{N} ._-]+/gu, '').trim().slice(0, 80) || 'dub'

export function mimeFor(name: string) {
  const ext = name.toLowerCase().split('.').pop() ?? ''
  return (
    {
      ogg: 'audio/ogg',
      oga: 'audio/ogg',
      wav: 'audio/wav',
      mp3: 'audio/mpeg',
      m4a: 'audio/mp4',
      webm: 'video/webm',
      ogv: 'video/ogg',
      mp4: 'video/mp4',
      mov: 'video/quicktime',
      png: 'image/png',
      jpg: 'image/jpeg',
      jpeg: 'image/jpeg',
      webp: 'image/webp',
      gif: 'image/gif',
    } as Record<string, string>
  )[ext] ?? 'application/octet-stream'
}

const PALETTE = ['#ffb020', '#38e1b0', '#7aa2ff', '#ff6b9a', '#b18cff', '#5ad1ff', '#ff8a3d', '#c6e85a', '#ff5e5e', '#4fd1c5']
export function charColor(name: string | undefined) {
  if (!name) return '#8b93ab'
  let h = 0
  for (const c of name.toLowerCase()) h = (h * 31 + c.charCodeAt(0)) >>> 0
  return PALETTE[h % PALETTE.length]
}

export const timeAgo = (ts: number) => {
  const s = (Date.now() - ts) / 1000
  if (s < 60) return 'just now'
  if (s < 3600) return `${Math.floor(s / 60)}m ago`
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`
  return `${Math.floor(s / 86400)}d ago`
}

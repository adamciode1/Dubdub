/**
 * Read only the small text files of a remote ZIP using HTTP Range requests:
 * 1 request for the central directory, 1 multi-range request for all wanted entries.
 * Works in Node (indexer script) and Vercel Edge (api/roles). No DOM APIs.
 */
import { inflateSync } from 'fflate'

export interface ZipEntry {
  name: string
  method: number
  compSize: number
  size: number
  offset: number
}

type Fetcher = (url: string, init?: RequestInit) => Promise<Response>

const u16 = (b: Uint8Array, o: number) => b[o] | (b[o + 1] << 8)
const u32 = (b: Uint8Array, o: number) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16)) + b[o + 3] * 0x1000000
const u64 = (b: Uint8Array, o: number) => u32(b, o) + u32(b, o + 4) * 0x100000000

async function range(f: Fetcher, url: string, a: number, z: number, ua: string): Promise<Uint8Array> {
  for (let attempt = 0; ; attempt++) {
    try {
      const r = await f(url, { headers: { Range: `bytes=${a}-${z}`, 'User-Agent': ua } })
      if (r.status !== 206 && r.status !== 200) throw new Error('range ' + r.status)
      const b = new Uint8Array(await r.arrayBuffer())
      if (r.status === 200) return b.subarray(a, z + 1) // server ignored Range
      return b
    } catch (e) {
      if (attempt >= 2) throw e
      await new Promise((res) => setTimeout(res, 500 * (attempt + 1)))
    }
  }
}

/** Parse the central directory of a remote ZIP of known size. */
export async function listZip(f: Fetcher, url: string, size: number, ua = 'DubDub-indexer/1.0'): Promise<ZipEntry[]> {
  const tailLen = Math.min(size, 65557 + 20)
  const tail = await range(f, url, size - tailLen, size - 1, ua)
  let e = -1
  for (let i = tail.length - 22; i >= 0; i--)
    if (tail[i] === 0x50 && tail[i + 1] === 0x4b && tail[i + 2] === 0x05 && tail[i + 3] === 0x06) {
      e = i
      break
    }
  if (e < 0) throw new Error('not a zip (no EOCD)')
  let count = u16(tail, e + 10)
  let cdSize = u32(tail, e + 12)
  let cdOff = u32(tail, e + 16)
  if (cdOff === 0xffffffff || cdSize === 0xffffffff || count === 0xffff) {
    // ZIP64 locator sits right before the EOCD
    const l = e - 20
    if (l < 0 || u32(tail, l) !== 0x07064b50) throw new Error('zip64 locator missing')
    const z64off = u64(tail, l + 8)
    const z = z64off >= size - tailLen ? tail.subarray(z64off - (size - tailLen)) : await range(f, url, z64off, z64off + 55, ua)
    if (u32(z, 0) !== 0x06064b50) throw new Error('bad zip64 eocd')
    count = u64(z, 32)
    cdSize = u64(z, 40)
    cdOff = u64(z, 48)
  }
  const cd = cdOff >= size - tailLen ? tail.subarray(cdOff - (size - tailLen), cdOff - (size - tailLen) + cdSize) : await range(f, url, cdOff, cdOff + cdSize - 1, ua)
  const out: ZipEntry[] = []
  const dec = new TextDecoder()
  let p = 0
  for (let i = 0; i < count && p + 46 <= cd.length; i++) {
    if (u32(cd, p) !== 0x02014b50) break
    const method = u16(cd, p + 10)
    let compSize = u32(cd, p + 20)
    let usize = u32(cd, p + 24)
    const nl = u16(cd, p + 28)
    const xl = u16(cd, p + 30)
    const cl = u16(cd, p + 32)
    let offset = u32(cd, p + 42)
    const name = dec.decode(cd.subarray(p + 46, p + 46 + nl))
    // zip64 extended info
    let x = p + 46 + nl
    const xe = x + xl
    while (x + 4 <= xe) {
      const id = u16(cd, x)
      const len = u16(cd, x + 2)
      if (id === 1) {
        let q = x + 4
        if (usize === 0xffffffff) (usize = u64(cd, q)), (q += 8)
        if (compSize === 0xffffffff) (compSize = u64(cd, q)), (q += 8)
        if (offset === 0xffffffff) offset = u64(cd, q)
      }
      x += 4 + len
    }
    out.push({ name, method, compSize, size: usize, offset })
    p += 46 + nl + xl + cl
  }
  return out
}

export class UnsupportedZip extends Error {}
function decode(e: ZipEntry, raw: Uint8Array) {
  if (e.method === 0) return raw.slice()
  if (e.method === 8) return inflateSync(raw)
  throw new UnsupportedZip(e.method === 14 ? 'lzma' : `method-${e.method}`)
}

/** Fetch and decompress several small entries with one multi-range request. */
export async function readEntries(f: Fetcher, url: string, entries: ZipEntry[], ua = 'DubDub-indexer/1.0'): Promise<Map<string, Uint8Array>> {
  const out = new Map<string, Uint8Array>()
  if (!entries.length) return out
  // local header = 30 + name + extra; extra is unknown here, allow 1 KB slack
  const ranges = entries.map((e) => [e.offset, e.offset + 30 + 1024 + e.compSize + 1024] as [number, number])
  const fetchGroup = async (group: ZipEntry[]) => {
    const rs = group.map((e) => ranges[entries.indexOf(e)])
    const r = await f(url, { headers: { Range: 'bytes=' + rs.map(([a, z]) => `${a}-${z}`).join(','), 'User-Agent': ua } })
    const body = new Uint8Array(await r.arrayBuffer())
    const ct = r.headers.get('content-type') ?? ''
    const parts: { start: number; data: Uint8Array }[] = []
    if (r.status === 206 && ct.includes('multipart/byteranges')) {
      const boundary = '--' + (ct.match(/boundary="?([^";]+)"?/)?.[1] ?? '')
      const s = new TextDecoder('latin1').decode(body)
      let i = s.indexOf(boundary)
      while (i >= 0) {
        const hEnd = s.indexOf('\r\n\r\n', i)
        if (hEnd < 0) break
        const hdr = s.slice(i, hEnd)
        const m = hdr.match(/content-range:\s*bytes\s+(\d+)-(\d+)/i)
        if (!m) break
        const start = Number(m[1])
        const len = Number(m[2]) - start + 1
        parts.push({ start, data: body.subarray(hEnd + 4, hEnd + 4 + len) })
        i = s.indexOf(boundary, hEnd + 4 + len)
      }
    } else if (r.status === 206) {
      const m = (r.headers.get('content-range') ?? '').match(/bytes\s+(\d+)-/)
      parts.push({ start: m ? Number(m[1]) : rs[0][0], data: body })
    } else if (r.status === 200) parts.push({ start: 0, data: body })
    else throw new Error('multirange ' + r.status)
    for (const e of group) {
      const part = parts.find((pp) => pp.start <= e.offset && pp.start + pp.data.length > e.offset + 30)
      if (!part) continue
      const b = part.data.subarray(e.offset - part.start)
      if (u32(b, 0) !== 0x04034b50) continue
      const dataStart = 30 + u16(b, 26) + u16(b, 28)
      const raw = b.subarray(dataStart, dataStart + e.compSize)
      if (raw.length < e.compSize) continue
      out.set(e.name, decode(e, raw))
    }
  }
  // keep each request's Range header reasonably short
  // and run up to 4 groups at once: on a cold CDN file each multi-range takes 40-120 s, and full-movie
  // packs have 1,000+ line files (20+ groups)
  const groups: ZipEntry[][] = []
  for (let i = 0; i < entries.length; i += 60) groups.push(entries.slice(i, i + 60))
  let gi = 0
  await Promise.all(
    Array.from({ length: Math.min(4, groups.length) }, async () => {
      while (gi < groups.length) {
        const group = groups[gi++]
        try {
          await fetchGroup(group)
        } catch (e) {
          if (e instanceof UnsupportedZip) throw e
          await new Promise((res) => setTimeout(res, 800))
          await fetchGroup(group)
        }
      }
    }),
  )
  // anything the multi-range missed: fetch one by one
  for (const e of entries)
    if (!out.has(e.name)) {
      const b = await range(f, url, e.offset, e.offset + 30 + 1024 + e.compSize + 1024, ua)
      if (u32(b, 0) !== 0x04034b50) continue
      const ds = 30 + u16(b, 26) + u16(b, 28)
      const raw = b.subarray(ds, ds + e.compSize)
      out.set(e.name, decode(e, raw))
    }
  return out
}

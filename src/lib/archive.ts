import { unzip } from 'fflate'
import { sniffArchive } from './packRoles'

/**
 * Unpack a pack archive into { path: bytes }.
 * - ZIP (Deflate/stored): fflate, fast, no extra download.
 * - RAR, 7z, and ZIPs fflate can't read (LZMA, method 14): 7-Zip compiled to WASM (`7z-wasm`, ~670 KB
 *   gzipped), loaded only when needed. About 12% of GameBanana dub packs are RAR or 7z.
 */
export async function unpackArchive(data: Uint8Array): Promise<Record<string, Uint8Array>> {
  const kind = sniffArchive(data)
  if (kind === 'unavailable') throw new Error("The pack site sent a web page instead of the file. The download may have been removed. Try another file on the pack's page.")
  if (kind === null) {
    try {
      return await new Promise((res, rej) => unzip(data, (err, out) => (err ? rej(err) : res(out))))
    } catch (e) {
      if (!/compression type|invalid zip|unexpected EOF/i.test((e as Error).message)) throw e
      // fall through to 7-Zip (LZMA zips, odd encoders)
    }
  } else if (kind !== 'rar' && kind !== '7z') {
    throw new Error("This file isn't a ZIP, RAR or 7z archive.")
  }
  return unpackWith7z(data, kind ?? 'zip')
}

async function unpackWith7z(data: Uint8Array, kind: string): Promise<Record<string, Uint8Array>> {
  const [{ default: SevenZip }, { default: wasmUrl }] = await Promise.all([import('7z-wasm'), import('7z-wasm/7zz.wasm?url')])
  const log: string[] = []
  const sz = await SevenZip({ locateFile: () => wasmUrl, print: (s: string) => log.push(s), printErr: (s: string) => log.push(s) })
  const name = `/in.${kind}`
  sz.FS.writeFile(name, data)
  sz.FS.mkdir('/out')
  try {
    sz.callMain(['x', name, '-o/out', '-y', '-bd', '-p-'])
  } catch (e) {
    // emscripten throws ExitStatus on non-zero exit; the log says why
    if (!(e && typeof e === 'object' && 'status' in e)) throw e
  }
  const out: Record<string, Uint8Array> = {}
  const walk = (dir: string, rel: string) => {
    for (const n of sz.FS.readdir(dir) as string[]) {
      if (n === '.' || n === '..') continue
      const p = `${dir}/${n}`
      const r = rel ? `${rel}/${n}` : n
      if (sz.FS.isDir(sz.FS.stat(p).mode)) walk(p, r)
      else out[r] = sz.FS.readFile(p) as Uint8Array
    }
  }
  walk('/out', '')
  if (!Object.keys(out).length) {
    const why = log.find((l) => /error|wrong password|unsupported|can not open/i.test(l))
    throw new Error(why?.includes('assword') ? 'This archive is password-protected.' : `Couldn't unpack this ${kind.toUpperCase()} archive${why ? `: ${why}` : '.'}`)
  }
  return out
}

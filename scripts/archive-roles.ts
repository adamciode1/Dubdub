/**
 * Role count for packs that can't be range-read: RAR, 7z, and ZIPs fflate can't decode (LZMA).
 * Downloads the whole file to a temp dir, lists it and extracts only the .ini/.txt files with 7-Zip (WASM),
 * then runs the importer's own parser. Node only (used by the indexer).
 */
import SevenZip from '7z-wasm'
import { createWriteStream, mkdtempSync, rmSync, readdirSync, statSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { isLineMeta, rolesOfListing, sniffArchive, type PackRoles } from '../src/lib/packRoles'

export async function rolesOfArchiveUrl(f: typeof fetch, url: string, ua: string): Promise<PackRoles> {
  const dir = mkdtempSync(join(process.env.ARCHIVE_TMP || tmpdir(), 'dd-'))
  try {
    const r = await f(url, { headers: { 'User-Agent': ua } })
    if (!r.ok || !r.body) throw new Error(`download ${r.status}`)
    await pipeline(Readable.fromWeb(r.body as never), createWriteStream(join(dir, 'a')))
    const head = new Uint8Array(readFileSync(join(dir, 'a')).subarray(0, 16))
    const kind = sniffArchive(head)
    if (kind === 'unavailable' || kind === 'not-zip') return { lines: 0, roles: 0, chars: [], unimportable: kind }
    const log: string[] = []
    const sz = await SevenZip({ print: (s: string) => log.push(s), printErr: (s: string) => log.push('ERR ' + s) })
    sz.FS.mkdir('/w')
    sz.FS.mount(sz.NODEFS, { root: dir }, '/w')
    const run = (args: string[]) => {
      try {
        sz.callMain(args)
      } catch (e) {
        if (!(e && typeof e === 'object' && 'status' in e)) throw e
      }
    }
    run(['l', '-slt', '-ba', '-p-', '/w/a'])
    const names: string[] = []
    let path = ''
    let isDir = false
    const flush = () => {
      if (path && !isDir) names.push(path.replace(/\\/g, '/'))
      path = ''
      isDir = false
    }
    for (const l of log) {
      const m = l.match(/^(Path|Folder|Attributes) = (.*)$/)
      if (!m) continue
      if (m[1] === 'Path') {
        flush()
        path = m[2]
      } else if (m[1] === 'Folder' && m[2] === '+') isDir = true
      else if (m[1] === 'Attributes' && m[2].startsWith('D')) isDir = true
    }
    flush()
    if (!names.length) {
      const err = log.find((l) => l.startsWith('ERR') || /error/i.test(l))
      throw new Error(`7z: ${err ?? 'empty listing'}`.slice(0, 120))
    }
    run(['x', '/w/a', '-o/w/x', '-y', '-bd', '-p-', '-r', '-i!*.ini', '-i!*.txt', '-i!*.INI', '-i!*.TXT'])
    const texts = new Map<string, Uint8Array>()
    const walk = (d: string, rel: string) => {
      for (const n of readdirSync(d)) {
        const p = join(d, n)
        const rp = rel ? `${rel}/${n}` : n
        if (statSync(p).isDirectory()) walk(p, rp)
        else if (isLineMeta(rp)) texts.set(rp, new Uint8Array(readFileSync(p)))
      }
    }
    try {
      walk(join(dir, 'x'), '')
    } catch {
      /* nothing extracted */
    }
    return rolesOfListing(names, texts)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

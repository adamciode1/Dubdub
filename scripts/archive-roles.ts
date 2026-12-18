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
import { isLineMeta, rolesOfListing, sniffArchive, type PackRoles } from '../src/lib/packRoles'

/** Stream a URL to disk, resuming with Range requests when the connection drops (big packs, flaky CDN). */
async function download(f: typeof fetch, url: string, ua: string, file: string) {
  const out = createWriteStream(file)
  let got = 0
  let total = -1
  try {
    for (let attempt = 0; ; attempt++) {
      try {
        const r = await f(url, { headers: { 'User-Agent': ua, ...(got ? { Range: `bytes=${got}-` } : {}) } })
        if (got && r.status !== 206) throw new Error(`resume ${r.status}`)
        if (!r.ok || !r.body) throw new Error(`download ${r.status}`)
        if (total < 0) total = Number(r.headers.get('content-length') || -1)
        for await (const chunk of Readable.fromWeb(r.body as never)) {
          if (!out.write(chunk)) await new Promise((res) => out.once('drain', res))
          got += (chunk as Uint8Array).length
        }
        if (total < 0 || got >= total) return
        throw new Error('short read')
      } catch (e) {
        if (attempt >= 8 || /download 4|resume/.test(String((e as Error).message))) throw e
        await new Promise((res) => setTimeout(res, 2000 * (attempt + 1)))
      }
    }
  } finally {
    await new Promise((res) => out.end(res))
  }
}

export async function rolesOfArchiveUrl(f: typeof fetch, url: string, ua: string): Promise<PackRoles> {
  const dir = mkdtempSync(join(process.env.ARCHIVE_TMP || tmpdir(), 'dd-'))
  try {
    await download(f, url, ua, join(dir, 'a'))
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
    run(['l', '-slt', '-ba', '-bd', '-p-', '/w/a'])
    const names: string[] = []
    let path = ''
    let isDir = false
    const flush = () => {
      if (path && !isDir) names.push(path.replace(/\\/g, '/'))
      path = ''
      isDir = false
    }
    for (const l of log) {
      // unanchored: 7-Zip can print a progress fragment in front of the first "Path = "
      const m = l.match(/(?:^|\s)(Path|Folder|Attributes) = (.*)$/)
      if (!m) continue
      if (m[1] === 'Path') {
        flush()
        path = m[2]
      } else if (m[1] === 'Folder' && m[2] === '+') isDir = true
      else if (m[1] === 'Attributes' && m[2].startsWith('D')) isDir = true
    }
    flush()
    if (!names.length) {
      const err = log.find((l) => l.startsWith('ERR') || /error|cannot open|can not open/i.test(l))
      if (err) throw new Error(`7z: ${err}`.slice(0, 120))
      return { lines: 0, roles: 0, chars: [] } // an archive with only folders: not a dub pack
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

/**
 * Count a remote pack's roles without downloading it. Uses the same normalizeEntries/parsePack
 * as the importer, so the count always equals what the Studio and party rooms will show.
 *
 * roles = distinct named characters across lines, +1 if some lines have no character
 * (those become an "Other" role). A ZIP with no dub lines -> lines = 0 (not a dub pack).
 */
import { normalizeEntries, parsePack } from './packFormat'
import { listZip, readEntries, UnsupportedZip } from './zipRange'

type Fetcher = (url: string, init?: RequestInit) => Promise<Response>

export interface PackRoles {
  lines: number
  roles: number
  chars: string[]
  /** why the importer can't open this file: 'rar' | 'lzma' | 'unavailable' | 'not-zip' | ... */
  unimportable?: string
}

/** Identify files the importer can't open from their first bytes. */
export function sniffArchive(head: Uint8Array): string | null {
  const s = new TextDecoder('latin1').decode(head.subarray(0, 16))
  if (s.startsWith('PK')) return null
  if (s.startsWith('Rar!')) return 'rar'
  if (s.startsWith('7z\xBC\xAF')) return '7z'
  if (/^\s*<(!doctype|html)/i.test(s)) return 'unavailable'
  return 'not-zip'
}

export const isLineMeta = (n: string) => /\.(ini|txt)$/i.test(n)

export async function rolesOfZip(f: Fetcher, url: string, size: number, ua?: string): Promise<PackRoles> {
  const none = (why: string): PackRoles => ({ lines: 0, roles: 0, chars: [], unimportable: why })
  let list
  try {
    list = await listZip(f, url, size, ua)
  } catch (e) {
    if (!/not a zip/.test((e as Error).message)) throw e
    const r = await f(url, { headers: { Range: 'bytes=0-15', ...(ua ? { 'User-Agent': ua } : {}) } })
    return none(sniffArchive(new Uint8Array(await r.arrayBuffer())) ?? 'not-zip')
  }
  const files = list.filter((e) => !e.name.endsWith('/'))
  // Every text file the parser might read (line meta + _pack_info); everything else is a placeholder,
  // which is all the parser needs to resolve audio/image paths.
  const wanted = files.filter((e) => isLineMeta(e.name) && e.size < 256 * 1024)
  let data
  try {
    data = await readEntries(f, url, wanted, ua)
  } catch (e) {
    if (e instanceof UnsupportedZip) return none(e.message)
    throw e
  }
  return rolesOfListing(files.map((e) => e.name), data)
}

/** Role count from an archive listing plus the text files' contents (other files are placeholders). */
export function rolesOfListing(names: string[], texts: Map<string, Uint8Array>): PackRoles {
  const entries: Record<string, Uint8Array> = {}
  for (const n of names) entries[n] = texts.get(n) ?? new Uint8Array(0)
  const parsed = parsePack(normalizeEntries(entries), 'x')
  return summarize(parsed.lines.map((l) => l.characters))
}

export function summarize(lineChars: string[][]): PackRoles {
  const named = new Set<string>()
  let orphan = false
  for (const cs of lineChars) {
    if (!cs.length) orphan = true
    for (const c of cs) named.add(c)
  }
  const chars = [...named]
  if (orphan && lineChars.length) chars.push('Other')
  return { lines: lineChars.length, roles: chars.length, chars }
}

export const roleBucket = (roles: number) => (roles >= 5 ? '4+' : String(roles))

/**
 * Count a remote pack's roles without downloading it. Uses the same normalizeEntries/parsePack
 * as the importer, so the count always equals what the Studio and party rooms will show.
 *
 * roles = distinct named characters across lines, +1 if some lines have no character
 * (those become an "Other" role). A ZIP with no dub lines -> lines = 0 (not a dub pack).
 */
import { normalizeEntries, parsePack } from './packFormat'
import { listZip, readEntries } from './zipRange'

type Fetcher = (url: string, init?: RequestInit) => Promise<Response>

export interface PackRoles {
  lines: number
  roles: number
  chars: string[]
}

const isLineMeta = (n: string) => /\.(ini|txt)$/i.test(n)

export async function rolesOfZip(f: Fetcher, url: string, size: number, ua?: string): Promise<PackRoles> {
  const list = await listZip(f, url, size, ua)
  const files = list.filter((e) => !e.name.endsWith('/'))
  // Every text file the parser might read (line meta + _pack_info); everything else is a placeholder,
  // which is all the parser needs to resolve audio/image paths.
  const wanted = files.filter((e) => isLineMeta(e.name) && e.size < 256 * 1024)
  const data = await readEntries(f, url, wanted, ua)
  const entries: Record<string, Uint8Array> = {}
  for (const e of files) entries[e.name] = data.get(e.name) ?? new Uint8Array(0)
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

/**
 * Index exactness: download packs in full, parse them exactly like the importer does after a normal
 * import, and compare roles + character names with public/roles-index.json.
 *   NODE_USE_ENV_PROXY=1 SAMPLE=40 npx tsx tests/audit/roles-exactness.ts [dir with p<fileId>/x unzipped packs]
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { unzipSync } from 'fflate'
import { normalizeEntries, parsePack } from '../../src/lib/packFormat'
import { summarize } from '../../src/lib/packRoles'

interface Item { i: number; n: string; f?: number; z?: number; ln?: number; r?: number; c?: string[]; e?: string }
const idx = JSON.parse(readFileSync('public/roles-index.json', 'utf8')) as { items: Item[] }
const byFile = new Map(idx.items.filter((x) => x.f).map((x) => [x.f!, x]))
const SAMPLE = Number(process.env.SAMPLE || 40)
const MAXMB = Number(process.env.MAXMB || 120)

const fullRoles = (entries: Record<string, Uint8Array>) => summarize(parsePack(normalizeEntries(entries), 'x').lines.map((l) => l.characters))
let checked = 0
let bad = 0
const report = (src: string, it: Item, got: ReturnType<typeof summarize>) => {
  checked++
  const same = it.r === got.roles && (it.ln ?? 0) === got.lines && JSON.stringify([...(it.c ?? [])].sort()) === JSON.stringify([...got.chars].sort())
  if (!same) bad++
  console.log(`${same ? 'OK  ' : 'DIFF'} ${src.padEnd(9)} ${String(it.i).padEnd(7)} index r=${it.r} ln=${it.ln}  full r=${got.roles} ln=${got.lines}  ${it.n.slice(0, 40)}${same ? '' : `\n      index: ${JSON.stringify(it.c)}\n      full:  ${JSON.stringify(got.chars)}`}`)
}

async function main() {
  // 1) packs already on disk (unzipped)
  const dir = process.argv[2]
  if (dir && existsSync(dir))
    for (const d of readdirSync(dir).filter((x) => /^p\d+$/.test(x))) {
      const it = byFile.get(Number(d.slice(1)))
      if (!it || it.e) continue
      const root = join(dir, d, 'x')
      if (!existsSync(root)) continue
      const walk = (p: string, out: string[] = []) => {
        for (const f of readdirSync(p)) {
          const q = join(p, f)
          statSync(q).isDirectory() ? walk(q, out) : out.push(q)
        }
        return out
      }
      const ents: Record<string, Uint8Array> = {}
      for (const f of walk(root)) ents[relative(root, f)] = readFileSync(f)
      report('on disk', it, fullRoles(ents))
    }
  // 2) random sample, downloaded in full
  const pool = idx.items.filter((x) => x.f && !x.e && (x.z ?? 0) < MAXMB * 1048576)
  let seed = 7
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647)
  const pick = new Set<Item>()
  // make sure the sample spans every bucket, then random
  for (const want of [0, 1, 2, 3, 4, 5, 8]) {
    const c = pool.filter((x) => (want === 0 ? x.ln === 0 : want === 8 ? (x.r ?? 0) >= 8 : x.r === want))
    for (let k = 0; k < 3 && c.length; k++) pick.add(c[Math.floor(rnd() * c.length)])
  }
  while (pick.size < SAMPLE) pick.add(pool[Math.floor(rnd() * pool.length)])
  for (const it of pick) {
    try {
      const r = await fetch(`https://gamebanana.com/dl/${it.f}`, { redirect: 'follow', signal: AbortSignal.timeout(300_000) })
      const zip = new Uint8Array(await r.arrayBuffer())
      report('download', it, fullRoles(unzipSync(zip)))
    } catch (e) {
      console.log(`SKIP ${it.i}: ${(e as Error).message}`)
    }
  }
  console.log(`\n${checked - bad}/${checked} packs match the index exactly${bad ? ` — ${bad} MISMATCHES` : ''}`)
  process.exit(bad ? 1 : 0)
}
main()

import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
// Usage: npx tsx tests/audit/parser-check.ts <dir with p*/x unzipped packs>
import { normalizeEntries, parsePack } from '../../src/lib/packFormat.ts'
const ROOT = process.argv[2] || '/tmp/audit'
const walk = (d: string, out: string[] = []) => { for (const f of readdirSync(d)) { const p = join(d, f); statSync(p).isDirectory() ? walk(p, out) : out.push(p) } return out }
for (const pk of readdirSync(ROOT).filter((x) => x.startsWith('p'))) {
  const root = `${ROOT}/${pk}/x`
  try { statSync(root) } catch { continue }
  const ents: Record<string, Uint8Array> = {}
  for (const f of walk(root)) ents[relative(root, f)] = readFileSync(f)
  const p = parsePack(normalizeEntries(ents), 'x')
  const noTs = p.lines.filter((l) => !l.timestamps.length).length
  const noAudio = p.lines.filter((l) => !l.audioPath).length
  console.log(`${p.title.slice(0, 34).padEnd(34)} lines=${String(p.lines.length).padStart(2)} noTs=${noTs} noAudio=${noAudio} video=${!!p.videoPath} backing=${!!p.backingPath} chars=${[...new Set(p.lines.flatMap((l) => l.characters))].length} order=${p.characterOrder.join('/')} first=${p.lines[0]?.timestamps[0]}`)
}

// RAR / 7z / LZMA-zip packs import in the browser (7-Zip WASM) and give the same line + role counts
// as the indexer. Needs network (GameBanana) and the dev server.
import { chromium } from 'playwright-core'
const PROXY_ARGS = process.env.HTTPS_PROXY ? [`--proxy-server=${process.env.HTTPS_PROXY.replace(/\/\/[^@]*@/, '//')}`, '--proxy-bypass-list=localhost;127.0.0.1'] : []
const BASE = process.env.BASE || 'http://localhost:4173'
// mod id, what it is, expected lines / roles (from the indexer's 7-Zip path, which reuses the importer's parser)
const CASES = [
  [711736, 'RAR', 26, 4],
  [687745, '7z', 16, 1],
  [712977, 'ZIP with LZMA (method 14)', 63, 7],
  [701580, 'RAR named .zip', 8, 3],
  [675293, 'RAR whose first entry is a line file (regression: the indexer once dropped it)', 46, 1],
  [704882, 'normal ZIP (control)', null, null],
]
const b = await chromium.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', args: [...PROXY_ARGS, '--no-sandbox'] })
const p = await (await b.newContext()).newPage()
p.on('pageerror', (e) => console.log('[pageerror]', e.message))
await p.goto(BASE + '/#/browse')
await p.waitForTimeout(800)
let ok = true
for (const [id, what, wantLines, wantRoles] of CASES) {
  const r = await p.evaluate(async (id) => {
    try {
      const { gamebanana } = await import('/src/lib/sources/gamebanana.ts')
      const I = await import('/src/lib/importer.ts')
      const t0 = performance.now()
      const d = await gamebanana.detail(String(id))
      const f = d.files[0]
      if (!f) return { err: 'no importable file listed' }
      const data = await I.fetchPackZip(f.downloadUrl, () => {})
      const pack = await I.importPackZip(data, { type: 'gamebanana', modId: id, fileId: Number(f.id), url: d.url }, { overwrite: true, fallbackTitle: d.title })
      const chars = new Set()
      let orphan = false
      for (const l of pack.lines) {
        if (!l.characters.length) orphan = true
        for (const c of l.characters) chars.add(c)
      }
      return { file: f.name, mb: Math.round(f.size / 1e6), lines: pack.lines.length, roles: chars.size + (orphan ? 1 : 0), ms: Math.round(performance.now() - t0) }
    } catch (e) {
      return { err: String(e.message ?? e) }
    }
  }, id)
  const pass = !r.err && r.lines > 0 && (wantLines == null || (r.lines === wantLines && r.roles === wantRoles))
  ok &&= pass
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${what} (${id}): ${r.err ?? `${r.file}, ${r.mb} MB, ${r.lines} lines, ${r.roles} roles, ${r.ms} ms`}${wantLines != null ? ` (want ${wantLines}/${wantRoles})` : ''}`)
}
console.log(ok ? '\nALL PASS' : '\nSOME FAILED')
await b.close()

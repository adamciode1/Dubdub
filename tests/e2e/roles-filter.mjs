// Roles filter correctness: for every bucket, the browser's results contain every pack the index puts
// in that bucket (0 missed), nothing outside it (0 wrong), and packs outside the index (newer, or whose
// scan failed) are resolved live. Then the real UI chips are clicked and each card's badge is checked.
import { readFileSync } from 'node:fs'
import { chromium } from 'playwright-core'
const PROXY_ARGS = process.env.HTTPS_PROXY ? [`--proxy-server=${process.env.HTTPS_PROXY.replace(/\/\/[^@]*@/, '//')}`, '--proxy-bypass-list=localhost;127.0.0.1'] : []
const BASE = process.env.BASE || 'http://localhost:4173'
const idx = JSON.parse(readFileSync('data/roles-index.json', 'utf8'))
const BUCKETS = ['1', '2', '3', '4', '4+']
const inB = (r, b) => (b === '4+' ? r > 4 : r === Number(b))
const expected = Object.fromEntries(BUCKETS.map((b) => [b, new Set(idx.items.filter((x) => (x.ln ?? 0) > 0 && !x.e && x.r !== undefined && inB(x.r, b)).map((x) => String(x.i)))]))
const notDub = idx.items.filter((x) => x.ln === 0 && !x.e).length
const failed = idx.items.filter((x) => x.e).length
console.log(`index: ${idx.items.length} packs, ${notDub} are not dub packs, ${failed} failed scans (left to the daily job); buckets ${BUCKETS.map((b) => `${b}:${expected[b].size}`).join(' ')}`)

const b = await chromium.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', args: [...PROXY_ARGS, '--no-sandbox'] })
const p = await (await b.newContext({ viewport: { width: 1400, height: 900 } })).newPage()
p.on('pageerror', (e) => console.log('[pageerror]', e.message))
await p.goto(BASE + '/#/browse')
await p.waitForTimeout(1000)
let ok = true
const res = await p.evaluate(async (BUCKETS) => {
  const R = await import('/src/lib/sources/roles.ts')
  const t0 = performance.now()
  await R.searchByRoles({ roles: '2', perPage: 24, page: 1 })
  const firstMs = Math.round(performance.now() - t0)
  await R.refreshLive()
  const out = { firstMs }
  for (const b of BUCKETS) {
    const r = await R.searchByRoles({ roles: b, perPage: 100000, page: 1, sort: 'Generic_MostDownloaded' })
    out[b] = { ids: r.items.map((x) => x.id), roles: r.items.map((x) => x.roles), total: r.total, unresolved: r.unresolved }
  }
  // coverage: every pack GameBanana lists right now is in the table, and is either bucketed, not a dub pack, or unresolved
  const all = await R.allRoles()
  const G = await import('/src/lib/sources/gamebanana.ts')
  const live = await G.gamebanana.search({ page: 1, perPage: 1, sort: 'Generic_Newest' })
  const vals = [...all.values()]
  out.cov = {
    gbTotal: live.total,
    table: all.size,
    ids: [...all.keys()],
    dub: vals.filter((x) => (x.ln ?? 0) > 0 && !x.e).length,
    notDub: vals.filter((x) => x.ln === 0 && !x.e && !x.u).length,
    unimportable: vals.filter((x) => x.u).map((x) => `${x.i}:${x.u}`),
    unresolved: vals.filter((x) => x.e).map((x) => `${x.i}:${x.e}`),
  }
  return out
}, BUCKETS)
console.log(`first results (index only) in ${res.firstMs} ms`)
for (const bk of BUCKETS) {
  const got = new Set(res[bk].ids)
  const missed = [...expected[bk]].filter((id) => !got.has(id))
  const wrong = res[bk].roles.filter((r) => !inB(r, bk)).length
  const extra = res[bk].ids.filter((id) => !expected[bk].has(id))
  const pass = missed.length === 0 && wrong === 0 && res[bk].total === res[bk].ids.length
  ok &&= pass
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${bk.padEnd(2)} roles: ${res[bk].ids.length} packs  missed ${missed.length}  wrong ${wrong}  live-resolved extras ${extra.length}  unresolved ${res[bk].unresolved}${missed.length ? '  e.g. ' + missed.slice(0, 5).join(',') : ''}`)
}
// every listed pack in exactly one bucket
const seen = new Map()
for (const bk of BUCKETS) for (const id of res[bk].ids) seen.set(id, (seen.get(id) ?? 0) + 1)
const dup = [...seen.values()].filter((n) => n > 1).length
ok &&= dup === 0
console.log(`${dup === 0 ? 'PASS' : 'FAIL'}  every pack lands in exactly one bucket (${dup} duplicates)`)
const c = res.cov
const bucketed = BUCKETS.reduce((s, bk) => s + res[bk].ids.length, 0)
// independent full listing of the category: union of four sorts (any single sort's pagination drops ~1% of packs)
const listed = new Map()
const lurl = (pg, sort) => `https://gamebanana.com/apiv11/Mod/Index?_nPerpage=50&_nPage=${pg}&_aFilters%5BGeneric_Category%5D=44064&_sSort=${sort}`
for (const sort of ['Generic_Newest', 'Generic_Oldest', 'Generic_LatestModified', 'Generic_ReverseAlphabetically']) {
  const pages = Math.ceil(c.gbTotal / 50) + 1
  for (let pg = 1; pg <= pages; pg += 8)
    await Promise.all([...Array(8)].map(async (_, k) => {
      if (pg + k > pages) return
      const d = await (await fetch(lurl(pg + k, sort))).json()
      for (const r of d._aRecords ?? []) listed.set(r._idRow, r._sName)
    }))
}
const tableIds = new Set(c.ids)
const notInTable = [...listed.keys()].filter((id) => !tableIds.has(id))
console.log(`      independent listing: ${listed.size} unique packs, ${notInTable.length} missing from the table${notInTable.length ? ': ' + notInTable.map((id) => `${id} (${listed.get(id)})`).join(', ') : ''}`)
const covPass = notInTable.length === 0 && bucketed === c.dub && c.dub + c.notDub + c.unimportable.length + c.unresolved.length === c.table
ok &&= covPass
console.log(`${covPass ? 'PASS' : 'FAIL'}  coverage: GameBanana lists ${c.gbTotal}, table has ${c.table} = ${c.dub} dub packs (all ${bucketed} bucketed) + ${c.notDub} not dub packs + ${c.unimportable.length} unimportable + ${c.unresolved.length} unresolved`)
if (c.unimportable.length) console.log('      unimportable:', c.unimportable.join(' '))
if (c.unresolved.length) console.log('      unresolved:', c.unresolved.slice(0, 20).join(' '))

// the real UI: click each chip, check the total in the header and the badges on the first cards
for (const bk of BUCKETS) {
  const label = bk === '4+' ? 'More than 4' : bk === '1' ? '1 role' : `${bk} roles`
  await p.locator('[data-testid=role-filter] button', { hasText: new RegExp(`^${label}$`) }).click()
  await p.waitForFunction(() => document.querySelectorAll('main [data-roles]').length > 0, null, { timeout: 120000 })
  await p.waitForTimeout(500)
  const badges = await p.locator('main [data-roles]').evaluateAll((els) => els.map((e) => Number(e.getAttribute('data-roles'))))
  const header = await p.locator('main header p').first().textContent()
  const total = Number((header.match(/^([\d,]+)/)?.[1] ?? '0').replace(/,/g, ''))
  const pass = badges.length > 0 && badges.every((r) => inB(r, bk)) && total === res[bk].total
  ok &&= pass
  console.log(`${pass ? 'PASS' : 'FAIL'}  UI "${label}": header says ${total}, ${badges.length} cards shown, badges ${[...new Set(badges)].join('/')}`)
}
await p.locator('[data-testid=role-filter] button', { hasText: /^Any$/ }).click()
// curated source + role filter
await p.locator('button', { hasText: 'ChoicerVoicer.games picks' }).click()
// and the source itself, all pages: every curated pack with exactly 2 roles, nothing else
const cur = await p.evaluate(async () => {
  const S = await import('/src/lib/sources/index.ts')
  const R = await import('/src/lib/sources/roles.ts')
  const all = await S.curated.search({ page: 1, perPage: 100000, sort: 'popular' })
  const two = await S.curated.search({ page: 1, perPage: 100000, sort: 'popular', roles: '2' })
  const map = await R.rolesOfMods(all.items.map((i) => Number(i.id)))
  const want = all.items.filter((i) => map.get(Number(i.id)) === 2).map((i) => i.id)
  const got = two.items.map((i) => i.id)
  const unknown = all.items.filter((i) => !map.has(Number(i.id))).map((i) => i.id)
  return { unknown, all: all.total, known: map.size, want: want.length, missed: want.filter((id) => !got.includes(id)).length, wrong: got.filter((id) => map.get(Number(id)) !== 2).length }
})
await p.waitForFunction(() => document.querySelectorAll('main [data-roles]').length > 0, null, { timeout: 60000 }).catch(() => {})
const unfilteredCount = await p.locator('main header p').first().textContent()
await p.locator('[data-testid=role-filter] button', { hasText: /^2 roles$/ }).click()
// wait for the filtered page to replace the unfiltered one (header total changes)
await p.waitForFunction((want) => document.querySelector('main header p')?.textContent?.startsWith(String(want)) && document.querySelectorAll('main [data-roles]').length > 0, cur.want, { timeout: 180000 }).catch(() => {})
await p.waitForTimeout(500)
const cb = await p.locator('main [data-roles]').evaluateAll((els) => els.map((e) => Number(e.getAttribute('data-roles'))))
const cpass = cb.length > 0 && cb.every((r) => r === 2) && cur.missed === 0 && cur.wrong === 0 && cur.want > 0
ok &&= cpass
console.log("      curated picks without a role count:", cur.unknown.length, cur.unknown.slice(0, 30).join(" "))
console.log(`${cpass ? 'PASS' : 'FAIL'}  curated list + "2 roles": UI ${cb.length} cards, badges ${[...new Set(cb)].join('/')}; source: ${cur.want} of ${cur.all} picks have 2 roles (${cur.known} with a known count), missed ${cur.missed}, wrong ${cur.wrong}`)
await p.screenshot({ path: 'test-output/roles-filter.png' })
console.log(ok ? '\nALL PASS' : '\nSOME FAILED')
await b.close()

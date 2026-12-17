// Roles filter correctness: for every bucket, the browser's results contain every pack the index puts
// in that bucket (0 missed), nothing outside it (0 wrong), and packs outside the index (newer, or whose
// scan failed) are resolved live. Then the real UI chips are clicked and each card's badge is checked.
import { readFileSync } from 'node:fs'
import { chromium } from 'playwright-core'
const PROXY_ARGS = process.env.HTTPS_PROXY ? [`--proxy-server=${process.env.HTTPS_PROXY.replace(/\/\/[^@]*@/, '//')}`, '--proxy-bypass-list=localhost;127.0.0.1'] : []
const BASE = process.env.BASE || 'http://localhost:4173'
const idx = JSON.parse(readFileSync('public/roles-index.json', 'utf8'))
const BUCKETS = ['1', '2', '3', '4', '4+']
const inB = (r, b) => (b === '4+' ? r > 4 : r === Number(b))
const expected = Object.fromEntries(BUCKETS.map((b) => [b, new Set(idx.items.filter((x) => (x.ln ?? 0) > 0 && !x.e && x.r !== undefined && inB(x.r, b)).map((x) => String(x.i)))]))
const notDub = idx.items.filter((x) => x.ln === 0 && !x.e).length
const failed = idx.items.filter((x) => x.e).length
console.log(`index: ${idx.items.length} packs, ${notDub} are not dub packs, ${failed} failed scans (resolved live); buckets ${BUCKETS.map((b) => `${b}:${expected[b].size}`).join(' ')}`)

const b = await chromium.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', args: [...PROXY_ARGS, '--no-sandbox'] })
const p = await (await b.newContext({ viewport: { width: 1400, height: 900 } })).newPage()
p.on('pageerror', (e) => console.log('[pageerror]', e.message))
await p.goto(BASE + '/#/browse')
await p.waitForTimeout(1000)
let ok = true
const res = await p.evaluate(async (BUCKETS) => {
  const R = await import('/src/lib/sources/roles.ts')
  const out = {}
  for (const b of BUCKETS) {
    const r = await R.searchByRoles({ roles: b, perPage: 100000, page: 1, sort: 'Generic_MostDownloaded' })
    out[b] = { ids: r.items.map((x) => x.id), roles: r.items.map((x) => x.roles), total: r.total, unresolved: r.unresolved }
  }
  return out
}, BUCKETS)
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
await p.locator('[data-testid=role-filter] button', { hasText: /^2 roles$/ }).click()
await p.waitForFunction(() => document.querySelectorAll('main [data-roles]').length > 0, null, { timeout: 120000 }).catch(() => {})
const cb = await p.locator('main [data-roles]').evaluateAll((els) => els.map((e) => Number(e.getAttribute('data-roles'))))
const cpass = cb.length > 0 && cb.every((r) => r === 2)
ok &&= cpass
console.log(`${cpass ? 'PASS' : 'FAIL'}  curated list + "2 roles": ${cb.length} cards, badges ${[...new Set(cb)].join('/')}`)
await p.screenshot({ path: 'test-output/roles-filter.png' })
console.log(ok ? '\nALL PASS' : '\nSOME FAILED')
await b.close()

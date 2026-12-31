// Browser check for the service directory (#187): filters with counts, sorting, 15 rows per page.
//   node tests/directory.cjs <brand-assets> <screenshot dir>
const { chromium } = require('playwright'), fs = require('fs'), path = require('path'), assert = require('node:assert/strict');
const [brand, out] = process.argv.slice(2), root = path.join(__dirname, '../static');
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };
const file = (r, f) => fs.existsSync(f) && fs.statSync(f).isFile()
  ? r.fulfill({ body: fs.readFileSync(f), contentType: types[path.extname(f)] || 'application/octet-stream', headers: { 'access-control-allow-origin': '*' } }) : r.abort();
const context = { userId: 'u-demo', activeTenantRef: 'demo-org', memberships: [{ tenantRef: 'demo-org', displayName: '示例组织', status: 'active', role: 'owner' }] };
// 18 synthetic services: 6 own, 5 software, 3 paused.
const items = Array.from({ length: 18 }, (_, i) => ({
  owner_tenant_ref: i < 6 ? 'demo-org' : i === 6 ? 'personal-00000000-0000-4000-8000-000000000000-workspace' : 'provider', service_ref: `platform/${['compute', 'storage', 'model'][i % 3]}.demo-${i + 1}.v1`, name: `示例服务 ${i + 1}`,
  service_kind: i % 4 === 1 ? 'software' : 'platform', lifecycle: i % 7 === 3 ? 'paused' : 'published', provider_healthy: i % 2 === 0, endpoint_ref: i % 3 ? 'https://example.test/v1' : 'finops:demo',
  pricing_mode: i % 2 ? 'fixed' : 'metered', price: { version: 1, components: i % 2 ? [] : [{ meter_code: 'cpu' }] }, interfaces: Array.from({ length: i % 5 }, (_, n) => ({ method: 'GET', path: '/v1/' + n })) }));
const answers = { catalog_services: { items }, billing_wallets: { context, asOf: '2026-12-31T00:00:00Z', wallets: [], journal: [], services: [], periods: [] } };

(async () => {
  const browser = await chromium.launch();
  async function open(width, scheme) {
    const page = await browser.newPage({ viewport: { width, height: 844 }, colorScheme: scheme, deviceScaleFactor: 2 });
    await page.addInitScript((t) => { sessionStorage.setItem('re8ch.catalog.access-token', 'fixture'); localStorage.setItem('re8ch-product-theme', t); }, scheme);
    await page.route('**/*', (r) => {
      const u = new URL(r.request().url());
      if (u.host === 'catalog.re8ch.com') return file(r, path.join(root, u.pathname === '/' ? 'index.html' : u.pathname));
      if (u.host === 'brand-assets.re8ch.com') return file(r, path.join(brand, u.pathname));
      const answer = answers[u.pathname.split('/').pop()];
      return r.fulfill({ status: answer ? 200 : 404, json: answer || {}, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' } });
    });
    await page.goto('https://catalog.re8ch.com/#services');
    await page.locator('[data-keep=owner-demo-org][aria-pressed=true]').waitFor();
    return page;
  }
  const page = await open(1288, 'light'), rows = page.locator('table.directory tbody tr'), names = () => page.locator('table.directory tbody b').allInnerTexts();
  const pick = (group, name) => page.getByRole('group', { name: group }).getByRole('button', { name: new RegExp('^' + name) });
  assert.equal(await rows.count(), 6, 'starts with the own organization');
  assert.equal(await pick('范围', '全部可见').innerText().then((t) => t.replace(/\s/g, '')), '全部可见18');
  await pick('范围', '全部可见').click();
  assert.equal(await rows.count(), 15);
  assert.deepEqual((await names()).slice(0, 3), ['示例服务 1', '示例服务 2', '示例服务 3'], 'numbers sort as numbers');
  for (const group of ['类型', '状态']) for (const b of await page.getByRole('group', { name: group }).getByRole('button').all()) {
    const n = Number(await b.locator('i').innerText()), key = await b.getAttribute('data-keep');
    await page.locator(`[data-keep="${key}"]`).click();
    assert.equal(await rows.count(), Math.min(n, 15), key + ' shows its count');
    assert.equal(await page.evaluate(() => document.activeElement.dataset.keep), key, 'focus stays');
    await pick(group, '全部').click();
  }
  const head = (name) => page.getByRole('columnheader', { name: new RegExp(name) });
  await head('服务').getByRole('button').click();
  assert.equal(await head('服务').getAttribute('aria-sort'), 'descending');
  assert.equal((await names())[0], '示例服务 18');
  await head('计价').getByRole('button').press('Enter');
  assert.equal(await head('计价').getAttribute('aria-sort'), 'ascending');
  assert.equal(await head('服务').getAttribute('aria-sort'), 'none');
  await page.getByRole('button', { name: '下一页' }).click(); assert.equal(await rows.count(), 3);
  await page.close();
  for (const [name, w, scheme] of [['desk-light', 1288, 'light'], ['desk-dark', 1288, 'dark'], ['phone-light', 390, 'light'], ['phone-dark', 390, 'dark']]) {
    const p = await open(w, scheme); await p.locator('[data-keep=owner-all]').click(); await p.waitForTimeout(400);
    assert.equal(await p.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0, name + ' overflows');
    if (w < 500) { await p.locator('.sort-pick select').selectOption('status'); assert(await p.locator('.sort-pick').isVisible()); }
    const tall = await p.locator('table.directory .chip').evaluateAll((all) => all.filter((c) => c.offsetHeight > 30).length);
    assert.equal(tall, 0, name + ' endpoint labels wrap');
    await p.screenshot({ path: path.join(out, `directory-${name}.png`) }); await p.close();
  }
  await browser.close(); console.log('ok');
})().catch((e) => { console.error(e); process.exit(1); });

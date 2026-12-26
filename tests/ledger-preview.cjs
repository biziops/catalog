// Local preview of the book area with synthetic data, for screenshots before the book read
// RPCs are deployed. Usage: node tests/ledger-preview.cjs <brand-assets checkout> <out dir> [fallback]
// The page is served from static/, brand-assets from a local checkout, and every Identity RPC
// is answered from tests/fixtures/book-read.examples.json (contract examples, synthetic).
// With "fallback", the book_* RPCs answer 404 so the billing_wallets/my_journal path shows.
const { chromium } = require('playwright');
const { readFileSync, existsSync } = require('node:fs');
const path = require('node:path');
const [brand, out = '/tmp/ledger-shots', mode] = process.argv.slice(2);
const root = path.join(__dirname, '..', 'static');
const ex = JSON.parse(readFileSync(path.join(__dirname, 'fixtures', 'book-read.examples.json'), 'utf8'));
const context = { userId: 'u-demo', activeTenantRef: 'demo-org', memberships: [{ tenantRef: 'demo-org', displayName: '示例组织', status: 'active', role: 'owner' }] };
const wallets = { context, asOf: '2026-12-21T05:00:00Z', journal: [], services: [], periods: [],
  wallets: [{ id: 'w-personal', ownerKind: 'personal', ownerRef: 'u-demo', unit: 'CREDITS', scale: 0, atoms: '1200', reserved: '300' },
    { id: 'w-org', ownerKind: 'organization', ownerRef: 'demo-org', unit: 'CREDITS', scale: 0, atoms: '8200', reserved: '450' }] };
const register = ex.book_register.response;
const more = Array.from({ length: 9 }, (_, i) => ({ ...register.items[0], tx: register.items[0].tx.slice(0, -2) + String(10 + i), split: 's' + i,
  posted: new Date(Date.parse('2026-12-19T09:00:00Z') - i * 36e5 * 7).toISOString(), num: String(1000 - i).padStart(20, '0'),
  description: `Harbor 存储 r1 · 结算 第 ${i + 2} 小时`, debit: String(300 + i * 17), balance: String(8200 - 3240 - i * 300) }));
const answers = {
  billing_wallets: wallets,
  catalog_usage: { items: ['settled','rated','refunded'].map((status, i) => ({
    serviceRef: 'platform/compute.workload.v1', meterCode: 'cpu_core_hour', status,
    sourceQuantity: 2, ratedQuantity: 2, creditsAmount: 12 + i,
    periodStart: '2026-12-19T08:00:00Z', periodEnd: '2026-12-19T09:00:00Z' })) },
  bifurcate_resource_usage: { items: [
    { tenant_ref: 'demo-org', resource_ref: 'compute/workload', meter: 'CPU', quantity: 42, measurement_unit: '核时' },
    { tenant_ref: 'demo-org', resource_ref: 'compute/workload', meter: '内存', quantity: 96, measurement_unit: 'GiB·时' },
    { tenant_ref: 'demo-org', resource_ref: 'storage/volume', meter: '存储', quantity: 80, measurement_unit: 'GiB·时' },
    { tenant_ref: 'other', resource_ref: 'other-private-resource', meter: 'CPU', quantity: 7 }] },
  bifurcate_resource_quotas: { allocations: [
    { tenant_ref: 'demo-org', namespace: 'demo-workload', opencost: { cpuCoreHours: 42, ramByteHours: 1048576, pvByteHours: 0, end: '2026-12-19T09:00:00Z' } },
    { tenant_ref: 'other', namespace: 'other-private-resource', opencost: {} }], items: [{ tenant_ref: 'demo-org', resource_ref: 'compute/workload',
    meter: 'CPU', used: 3, capacity: 8, measurement_unit: '核', observed_at: '2026-12-19T09:00:00Z' }] },
  my_journal: { count: 2, next: null, items: [{ transaction: 'f'.repeat(32), posted: '2026-12-18T02:00:00Z', kind: 'purchase', delta: '1000', balance: '1200' }, { transaction: 'e'.repeat(32), posted: '2026-12-10T02:00:00Z', kind: 'reserve', delta: '-300', balance: '200' }] },
  book_accounts: ex.book_accounts.response,
  book_register: { ...register, count: register.items.length + more.length, items: [...register.items, ...more] },
  book_transaction: ex.book_transaction.response,
  book_report: ex.book_report.response,
};
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };
(async () => {
  const browser = await chromium.launch();
  for (const [name, w, theme, hash] of mode === 'flow' ? [
    ['usage', 1440, 'light', '#usage'], ['usage-mobile', 390, 'dark', '#usage']
  ] : [
    ['accounts-light', 1440, 'light', '#ledger/org/accounts'], ['accounts-dark', 1440, 'dark', '#ledger/org/accounts'],
    ['register-dark', 1440, 'dark', '#ledger/org/register/p:consumer-wallet'], ['transaction-light', 1440, 'light', '#ledger/org/register/p:consumer-wallet?tx=' + register.items[0].tx],
    ['income-light', 1440, 'light', '#ledger/org/reports/income'], ['search-dark', 1440, 'dark', '#ledger/org/search?q=Harbor'],
    ['register-phone-light', 390, 'light', '#ledger/org/register/p:consumer-wallet'], ['accounts-phone-dark', 390, 'dark', '#ledger/org/accounts'],
    ['legacy-book-redirect', 1440, 'light', '#book'],
  ]) {
    const page = await browser.newPage({ viewport: { width: w, height: w < 500 ? 844 : 1000 }, deviceScaleFactor: 1, colorScheme: theme });
    await page.addInitScript(([t]) => { sessionStorage.setItem('re8ch.catalog.access-token', 'fixture'); localStorage.setItem('re8ch-product-theme', t); }, [theme]);
    await page.route('**/*', async (route) => {
      const url = new URL(route.request().url());
      if (url.hostname === 'catalog.test') {
        const file = path.join(root, url.pathname === '/' ? 'index.html' : url.pathname);
        return existsSync(file) ? route.fulfill({ body: readFileSync(file), contentType: types[path.extname(file)] || 'application/octet-stream' }) : route.fulfill({ status: 404 });
      }
      if (url.hostname === 'brand-assets.re8ch.com') {
        const file = path.join(brand, url.pathname);
        return existsSync(file) ? route.fulfill({ body: readFileSync(file), contentType: types[path.extname(file)] }) : route.fulfill({ status: 404 });
      }
      const rpc = url.pathname.match(/\/rpc\/(\w+)$/);
      if (rpc) {
        if (mode === 'fallback' && rpc[1].startsWith('book_')) return route.fulfill({ status: 404, body: '{"code":"PGRST202"}' });
        return answers[rpc[1]] ? route.fulfill({ json: answers[rpc[1]] }) : route.fulfill({ status: 404, body: '{}' });
      }
      return route.fulfill({ status: 204 });
    });
    page.on('pageerror', (e) => console.error(name, e.message));
    await page.goto('http://catalog.test/' + hash);
    await page.waitForTimeout(1200);
    if (name.startsWith('accounts-')) {
      const amounts = await page.locator('.credit-overview dd').allTextContents();
      require('node:assert/strict').deepEqual(amounts, ['8,200', '450', '8,650']);
    }
    await page.screenshot({ path: path.join(out, (mode ? mode + '-' : '') + name + '.png'), fullPage: true });
    console.log(name, page.url().replace('http://catalog.test/', ''));
    if (mode === 'flow') {
      const assert = require('node:assert/strict');
      assert.equal(await page.locator('.bf-branch').count(), 3);
      assert.equal(await page.getByText('demo-workload').count(), 1);
      assert.equal(await page.locator('[data-label="已结算 Credits"]').first().textContent(), '12');
      assert.ok(!(await page.locator('body').textContent()).includes('other-private-resource'));
      await page.getByLabel('切换资源').selectOption('storage/volume');
      assert.equal(await page.locator('.bf-branch').count(), 1);
      assert.match(await page.locator('.bf-branch').textContent(), /80 GiB/);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    }
    await page.close();
  }
  await browser.close();
})();

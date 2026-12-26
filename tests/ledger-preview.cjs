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
if (mode === 'org') {
  context.activeTenantRef = 'admin';
  context.memberships.push({tenantRef:'revoked',status:'inactive'});
  context.memberships.push({tenantRef:'admin',displayName:'admin',status:'active',role:'admin'});
  wallets.rootCosts = [
    {payer:'demo-org',provider:'admin',start_shanghai:'2026-12-25T00:00:00',ref:'app',cny:'1.25',gaps:[]},
    {payer:'outside',provider:'outside',start_shanghai:'2026-12-25T00:00:00',ref:'hidden',cny:'3',gaps:[]}
  ];
  wallets.organizationFlow = {
    contracts: [{payer:'demo-org',payee:'provider',service:'compute'}],
    transfers: [{payer:'demo-org',payee:'provider',kind:'metered',atoms:'24',records:2},
      {payer:'outside',payee:'hidden',kind:'metered',atoms:'999',records:1}],
    dependencies: [{org:'demo-org',service:'app',target:'compute',provider:'provider',relationship:'requires'}],
    outstanding: [{org:'demo-org',service:'app',pending:3}],
  };
  wallets.services = [{org:'demo-org',ref:'app',name:'Demo',statements:[]}];
  wallets.periods = [{start:'2026-12-24T16:00:00Z',end:'2026-12-25T16:00:00Z',balances:[],cash:[],
    services:[{org:'demo-org',ref:'app',profit:'-1.25',rate:'0.01',gross:'0',fees:'0',refunds:'0',cost:{amounts:{5110:'1',5160:'0.25'}}}]}];
}
const register = ex.book_register.response;
const more = Array.from({ length: 9 }, (_, i) => ({ ...register.items[0], tx: register.items[0].tx.slice(0, -2) + String(10 + i), split: 's' + i,
  posted: new Date(Date.parse('2026-12-19T09:00:00Z') - i * 36e5 * 7).toISOString(), num: String(1000 - i).padStart(20, '0'),
  description: `Harbor 存储 r1 · 结算 第 ${i + 2} 小时`, debit: String(300 + i * 17), balance: String(8200 - 3240 - i * 300) }));
const answers = {
  catalog_services: {items:['demo-org','other'].map(owner_tenant_ref => ({
    owner_tenant_ref, service_ref: owner_tenant_ref + '-service', service_kind:'api'
  }))},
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
  const browser = await chromium.launch(process.env.PREVIEW_CHROME ? {executablePath:process.env.PREVIEW_CHROME} : {});
  for (const [name, w, theme, hash] of mode === 'org' ? [
    ['org', 1440, 'light', '#ledger/org/reports/service'], ['phone', 390, 'dark', '#ledger/org/reports/service']
  ] : mode === 'flow' ? [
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
    if (mode === 'org') {
      const assert = require('node:assert/strict');
      const panel = await page.locator('#panel').innerText();
      for (const value of ['24 Credits','必需','3 笔未结算','-1.25']) assert.ok(panel.includes(value), value);
      assert.ok(!panel.includes('hidden'));
      const picker=page.getByLabel('查看组织',{exact:true});
      assert.equal(await picker.locator('option').count(),2);
      await picker.selectOption({label:'示例组织'});
      assert.equal(await picker.inputValue(),'demo-org');
      assert.equal(await page.locator('#rows').getByText('Demo').count(),1);
      assert.equal(page.url(),'http://catalog.test/#ledger/org/reports/service');
      assert.equal(await page.locator('.loop-service').count(),1);
      await page.locator('button[data-cost="5160"]').click();
      assert.match(await page.locator('.loop-service').innerText(),/网络 ¥0.25 · 100.00%/);
      assert.match(await page.locator('.loop-service').innerText(),/损益 ¥-1.25/);
      await page.locator('button[data-cost="5130"]').click();
      assert.match(await page.locator('.loop-service').innerText(),/存储 —/);
      await page.locator('.loop-service summary').click();
      assert.match(await page.locator('.cost-detail').innerText(),/¥1.00/);
      assert.match(await page.locator('.loop-service').innerText(),/收入 ¥0.00/);
      await page.goto('http://catalog.test/#overview');
      await page.getByText('当前可用 Credits',{exact:true}).waitFor({timeout:3000});
      assert.match(await page.locator('#panel').innerText(),/8,200/);
      await page.locator('#panel a[href="#flow"]').click();
      await page.locator('.loop-service').waitFor({timeout:3000});
      assert.equal(await picker.inputValue(),'demo-org');
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await page.addInitScript(() => sessionStorage.setItem('re8ch.sso.pending',
        JSON.stringify({state:'navigator',back:location.origin+'/#services'})));
      await page.route('**/re8ch-navigator.js', r => r.fulfill({contentType:'text/javascript',body:''}));
      await page.route('**/rpc/catalog_services', r => r.fulfill({status:503,body:'{}'}), {times:1});
      await page.goto('http://catalog.test/?code=fixture&state=navigator');
      assert.equal(page.url(),'http://catalog.test/?code=fixture&state=navigator#services');
      await page.getByRole('button',{name:'重试',exact:true}).click({timeout:3000});

      await page.locator('.directory').waitFor({timeout:3000});
      assert.equal(await page.locator('.directory tbody tr').count(),2);
      await picker.selectOption({label:'示例组织'});
      assert.equal(await page.locator('.directory tbody tr').count(),1);
      await page.getByText('浏览全部可见服务',{exact:true}).click({timeout:3000});
      assert.equal(await page.locator('.directory tbody tr').count(),2);
    }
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

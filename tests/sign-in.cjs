// Browser check for sign-in failures (#185). Needs Playwright and a brand-assets checkout:
//   node tests/sign-in.cjs <brand-assets> <screenshot dir> [static dir]
// User Hub is stubbed: it returns a code at once and the token exchange fails or succeeds.
const { chromium } = require('playwright'), fs = require('fs'), path = require('path'), assert = require('node:assert/strict');
const [brand, out, root = path.join(__dirname, '../static')] = process.argv.slice(2);
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };
const file = (r, f) => fs.existsSync(f) && fs.statSync(f).isFile()
  ? r.fulfill({ body: fs.readFileSync(f), contentType: types[path.extname(f)] || 'application/octet-stream', headers: { 'access-control-allow-origin': '*' } }) : r.abort();
const jwt = 'x.' + Buffer.from(JSON.stringify({ sub: 'u1', exp: Math.floor(Date.now() / 1000) + 3600 })).toString('base64url') + '.x';

(async () => {
  const browser = await chromium.launch();
  async function open({ exchange, hint = true, scheme = 'light', width = 1288, height = 684 }) {
    const context = await browser.newContext({ userAgent: 'Mozilla/5.0 (Macintosh) Chrome/140 Safari/537.36', viewport: { width, height }, colorScheme: scheme, deviceScaleFactor: 2 });
    if (hint) await context.addCookies([{ name: 're8ch_hub', value: '1', domain: '.re8ch.com', path: '/' }]);
    await context.addInitScript(() => Object.defineProperty(navigator, 'webdriver', { get: () => false }));
    const seen = { hub: 0, token: 0 };
    await context.route('**/*', (r) => {
      const u = new URL(r.request().url()), cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'authorization, content-type' };
      if (u.host === 'catalog.re8ch.com') return file(r, path.join(root, u.pathname === '/' ? 'index.html' : u.pathname));
      if (u.host === 'brand-assets.re8ch.com') return file(r, path.join(brand, u.pathname));
      if (u.host === 'auth.re8ch.com' && u.pathname.endsWith('/oauth/token')) { seen.token++; return exchange === 'ok' ? r.fulfill({ json: { access_token: jwt, expires_in: 3600 }, headers: cors }) : r.abort(); }
      if (u.host === 'auth.re8ch.com' && u.pathname.endsWith('/user')) return r.fulfill({ json: { id: 'u1' }, headers: cors });
      if (u.host === 'auth.re8ch.com' && r.request().isNavigationRequest()) {
        seen.hub++;
        const back = new URL(u.searchParams.get('redirect_uri')); back.searchParams.set('code', 'c' + seen.hub); back.searchParams.set('state', u.searchParams.get('state'));
        return r.fulfill({ contentType: 'text/html', body: `<script>location.replace(${JSON.stringify(back.href)})</script>` });
      }
      return r.abort();
    });
    const page = await context.newPage();
    await page.goto('https://catalog.re8ch.com/#services').catch(() => {});
    await page.waitForTimeout(3500);
    return { page, seen, close: () => context.close() };
  }
  let t = await open({ exchange: 'fail' });
  console.log('silent sign-on fails: visits to User Hub =', t.seen.hub);
  if (process.env.COUNT_ONLY) return browser.close();
  assert.equal(t.seen.hub, 1);
  assert.match(await t.page.locator('[role=alert]').innerText(), /自动登录没有成功/);
  assert.equal(await t.page.getByRole('link', { name: /用自己的身份服务登录/ }).getAttribute('href'), 'https://bifurc.org/app/?lang=zh');
  await t.page.reload(); await t.page.waitForTimeout(1200);
  assert.equal(t.seen.hub, 1, 'a reload does not start again');
  await t.page.getByRole('button', { name: /通过 User Hub 登录/ }).click(); await t.page.waitForTimeout(3000);
  assert.equal(t.seen.hub, 2, 'a person can still sign in by hand');
  assert.match(await t.page.locator('[role=alert]').innerText(), /认证服务没有正常响应/);
  await t.close();
  t = await open({ exchange: 'ok' });
  assert.equal(t.seen.hub, 1);
  assert(await t.page.evaluate(() => !!sessionStorage.getItem('re8ch.catalog.access-token') && !sessionStorage.getItem('re8ch.catalog.silent-tried')), 'success signs in and lifts the pause');
  await t.close();
  for (const [name, o] of Object.entries({ 'desk-light': {}, 'desk-dark': { scheme: 'dark' }, 'phone-light': { width: 390, height: 844 }, 'failed-dark': { scheme: 'dark', hint: true } })) {
    t = await open({ exchange: 'fail', hint: false, ...o });
    assert.equal(await t.page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0, name + ' overflows');
    await t.page.screenshot({ path: path.join(out, `signin-${name}.png`) }); await t.close();
  }
  await browser.close(); console.log('ok');
})().catch((e) => { console.error(e); process.exit(1); });

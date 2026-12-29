const assert = require('node:assert/strict');
const publishAccess = require('../static/publish-access.js');
const seat = (tenantRef, role, status = 'active') => ({ tenantRef, role, status });
const grant = (scopeRef, role = 'operator', scopeType = 'project') => ({ scopeRef, role, scopeType });
const context = { activeTenantRef: 'team', memberships: [seat('team', 'operator'), seat('home', 'admin'), seat('gone', 'admin', 'suspended'), seat('read', 'viewer')] };
const orgs = [
  { tenantRef: 'team', role: 'member', permissions: [grant('catalog/team/tools/price'), grant('catalog/team/web'), grant('catalog/team/ops/publish', 'viewer'), grant('catalog/team/ops/publish', 'operator', 'resource'), grant('catalog/home/x')] },
  { tenantRef: 'read', role: 'viewer', permissions: [grant('catalog/read/tools/price')] },
];
const a = publishAccess(context, orgs);

// Operators: one exact stage of one project; a bare project scope only registers.
assert(a.can('price', 'team', 'team/tools/a'));
for (const stage of ['publish', 'interfaces', 'register', 'details']) assert(!a.can(stage, 'team', 'team/tools/a'), stage);
assert(a.can('register', 'team', 'team/web/a') && !a.can('price', 'team', 'team/web/a'));
assert(!a.can('publish', 'team', 'team/ops/a'));
for (const ref of ['team/tools', 'team/tools/a/b', 'home/tools/a', 'team/tools/..']) assert(!a.can('price', 'team', ref), ref);
assert.deepEqual(a.registerProjects('team'), ['web']);

// Admin of another organization: every stage that takes ownerTenantRef, not details.
for (const stage of ['register', 'price', 'interfaces', 'publish']) assert(a.can(stage, 'home', 'home/a.v1'), stage);
assert(!a.can('details', 'home', 'home/a.v1') && !a.can('price', 'home', 'app:legacy'));
assert(!a.can('price', 'gone', 'gone/a') && !a.can('price', 'read', 'read/tools/a'));
assert.deepEqual(a.owners(), ['team', 'home']);
assert.equal(a.owner('home'), 'home');
assert.equal(a.owner('team'), undefined);

// Admin of the active organization keeps everything, legacy references and unread grants included.
const b = publishAccess({ activeTenantRef: 'home', memberships: context.memberships }, null);
for (const stage of ['register', 'details', 'price', 'interfaces', 'publish']) assert(b.can(stage, 'home', 'app:legacy'), stage);
assert(!b.can('price', 'team', 'team/tools/a'));
assert.deepEqual(publishAccess(null, null).owners(), []);

async function testDesktopControls() {
  const controls = require('../static/desktop.js');
  const ref = 're8ch/merchant/desktop-a';
  const uid = 'b8aadd00-8dde-45c6-b462-54e7ba729aa9';
  const service = { service_ref: ref, owner_tenant_ref: 're8ch' };
  const membership = { activeTenantRef: 're8ch', memberships: [seat('re8ch', 'operator')] };
  const permissions = [{ tenantRef: 're8ch', role: 'member', permissions: [grant('catalog/re8ch/merchant/workload')] }];
  const access = publishAccess(membership, permissions);
  assert(access.any('re8ch', ref));
  assert(!access.desktop('re8ch', 're8ch/merchant/unrelated'));
  assert(!access.desktop('other', ref));
  assert(!publishAccess(membership, []).desktop('re8ch', ref));
  assert(!publishAccess({ ...membership, activeTenantRef: 'other' }, permissions).desktop('re8ch', ref));
  assert.equal(controls(service, a), '');
  const node = (tag, attrs, ...children) => ({
    tag, attrs, children, append(...items) { this.children.push(...items); },
    replaceChildren(...items) { this.children = items; }
  });
  let phase = 'Absent', approval = false, networkMode;
  const calls = [];
  global.window = { confirm: (message) => approval && message.includes(ref) };
  global.catalogApi = async (op, { body }) => {
    assert.equal(op, 'desktopWorkload');
    calls.push(body);
    return { serviceRef: ref, tenantRef: 're8ch', namespace: 're8ch-desktop', phase, networkMode, uid: phase === 'Absent' ? '' : uid };
  };
  const panel = controls(service, access, node);
  const buttons = panel.children.at(-1);
  const click = (label) => buttons.children.find((btn) => btn.attrs.text === label).attrs.on.click();
  const labels = () => buttons.children.map((btn) => btn.attrs.text);
  await click('查询状态');
  phase = 'Provisioning';
  await click('创建桌面');
  assert.deepEqual(calls.at(-1), { serviceRef: ref, action: 'create' });
  assert.deepEqual(labels(), ['查询状态']);
  phase = 'Stopped';
  await click('查询状态');
  await click('删除虚拟机');
  await click('离线升级鼠标定位');
  await click('接入 Google 受控网络');
  assert.equal(calls.length, 3);
  approval = true;
  await click('离线升级鼠标定位');
  assert.match(panel.children.at(-2).textContent, /未能确认/);
  await click('查询状态');
  networkMode = 'offline';
  await click('离线升级鼠标定位');
  assert.deepEqual(calls.at(-1), { serviceRef: ref, action: 'network_detach', expectedUid: uid });
  assert.match(panel.children.at(-2).textContent, /已配置绝对定位鼠标/);
  assert.deepEqual(labels(), ['查询状态']);
  await click('查询状态');
  await click('接入 Google 受控网络');
  assert.match(panel.children.at(-2).textContent, /未能确认/);
  await click('查询状态');
  networkMode = 'google-relay';
  await click('接入 Google 受控网络');
  assert.deepEqual(calls.at(-1), { serviceRef: ref, action: 'network_attach', expectedUid: uid });
  assert.match(panel.children.at(-2).textContent, /已配置 Google 专用代理网络/);
  assert.deepEqual(labels(), ['查询状态']);
  await click('查询状态');
  phase = 'Starting';
  await click('启动桌面');
  assert.deepEqual(calls.at(-1), { serviceRef: ref, action: 'start', expectedUid: uid });
  phase = 'Running';
  await click('查询状态');
  assert.deepEqual(labels(), ['查询状态', '关闭桌面']);
  phase = 'Stopping';
  await click('关闭桌面');
  assert.deepEqual(calls.at(-1), { serviceRef: ref, action: 'stop', expectedUid: uid });
  phase = 'Stopped';
  await click('查询状态');
  approval = true;
  phase = 'Deleting';
  await click('删除虚拟机');
  assert.deepEqual(calls.at(-1), { serviceRef: ref, action: 'delete', expectedUid: uid });
  global.catalogApi = async () => ({ serviceRef: ref, tenantRef: 'other', phase: 'Stopped', uid });
  await click('查询状态');
  assert.deepEqual(labels(), ['查询状态']);
  const privateRef = 're8ch/merchant/codex-owner';
  const ownerService = { service_ref: privateRef, owner_tenant_ref: 're8ch' };
  const admin = publishAccess({ activeTenantRef: 're8ch', memberships: [seat('re8ch', 'admin')] }, []);
  assert.equal(controls(ownerService, access, node), '');
  assert.equal(controls({ ...ownerService, owner_tenant_ref: 'admin' }, admin, node), '');
  const ownerPanel = controls(ownerService, admin, node);
  const row = ownerPanel.children[2];
  const ownerActions = () => row.children.map((x) => x.attrs.text);
  const invoke = (n) => row.children[n].attrs.on.click();
  const result = { serviceRef: privateRef, name: 'catalog-8730a939f4e5fc173bc9b708',
    namespace: 're8ch-merchant-owner', image: 'ghcr.io/8iops/merchant-codex@sha256:' + 'a'.repeat(64),
    available: false, present: false };
  const sent = [];
  global.catalogApi = async (op, { body }) => {
    assert.equal(op, 'codexOwnerWorkload');
    assert.deepEqual(body, { serviceRef: privateRef, action: body.action });
    sent.push(body.action);
    return { ...result, applied: body.action === 'create' };
  };
  await invoke(0);
  assert.deepEqual(ownerActions(), ['查询状态', '预览配置']);
  await invoke(1);
  assert.deepEqual(ownerActions(), ['查询状态', '创建专属工作负载']);
  const create = row.children[1].attrs.on.click;
  await Promise.all([create(), create()]);
  await create();
  assert.deepEqual(sent, ['status', 'preview', 'create']);
  result.available = result.present = true;
  await invoke(0);
  assert.deepEqual(ownerActions(), ['查询状态', '打开商家工作台']);
  result.namespace = 'foreign';
  await invoke(0);
  assert.deepEqual(ownerActions(), ['查询状态']);
}

testDesktopControls().catch((error) => { console.error(error); process.exitCode = 1; });

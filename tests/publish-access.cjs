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

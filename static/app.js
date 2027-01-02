const DATA_RO = 'https://db-ro.re8ch.com/catalog/v1', DATA_RW = 'https://db-rw.re8ch.com/catalog/v1', AUTH = 'https://auth.re8ch.com/auth/v1';
const OAUTH_CLIENT_ID = '78b8cdcf-444a-43c1-aa22-c7947046e481';
const KEY = 're8ch.catalog.access-token', PKCE_KEY = 're8ch.catalog.pkce';
// Shared session plumbing for the Catalog pages (catalog.js, console.js, books.js, bifurcate.js):
// the User Hub OAuth sign-in, the Identity PostgREST RPC caller and the Catalog BFF caller.
const $ = s => document.querySelector(s), token = () => sessionStorage.getItem(KEY) || '';
const esc = v => { const d = document.createElement('div'); d.textContent = String(v ?? ''); return d.innerHTML; };

// Every request the pages send goes through ledgerRpc, catalogApi or an annotated fetch below.
// CI (internal/contract) reads these files and checks each call against its contract:
// ledgerRpc names against identity-gitops api/contracts.json, catalogApi operation IDs against
// openapi/catalog-bff.yaml. Name operations with string literals so the check can read them.
async function ledgerRpc(name, body = {}, signal) {
  if (!token()) throw Error('AUTH_REQUIRED');
  // contract: wrapper ledgerRpc
  const response = await fetch('https://db-rw.re8ch.com/identity/rest/v1/rpc/' + name, {
    method: 'POST', cache: 'no-store', redirect: 'error', signal,
    headers: { Authorization: 'Bearer ' + token(), 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    // PostgREST explains a refused call in "message"; pages translate it for the person.
    const body = await response.json().catch(() => ({}));
    throw Object.assign(Error('Ledger ' + response.status), { status: response.status, detail: String(body.message || body.error || '').slice(0, 300) });
  }
  return response.json();
}

// The Catalog BFF operations the pages call, by operationId in openapi/catalog-bff.yaml
// (paths relative to /catalog/v1). TestFrontendOperationTable keeps this table equal to the contract.
const CATALOG_API = {
  codexOwnerWorkload: ['POST', '/workloads/codex-owner'],
  desktopWorkload: ['POST', '/workloads/desktop'],
  getContext: ['GET', '/context'],
  registerService: ['POST', '/services'],
  updateService: ['PATCH', '/services/{serviceRef}'],
  publishServicePrice: ['POST', '/services/{serviceRef}/prices'],
  putServiceDependency: ['POST', '/services/{serviceRef}/dependencies'],
  setServiceInterfaces: ['PUT', '/services/{serviceRef}/interfaces'],
  publishService: ['POST', '/services/{serviceRef}/publish'],
  listResources: ['GET', '/resources'],
  createResource: ['POST', '/resources'],
};
async function catalogApi(operationId, { params = {}, query = {}, body } = {}) {
  if (!token()) throw Error('AUTH_REQUIRED');
  const [method, template] = CATALOG_API[operationId] || [];
  if (!method) throw Error('Unknown Catalog operation ' + operationId);
  const path = template.replace(/\{(\w+)\}/g, (_, name) => {
    if (params[name] == null) throw Error('Missing ' + name);
    return encodeURIComponent(params[name]);
  });
  const search = new URLSearchParams(Object.entries(query).filter(([, v]) => v !== undefined)).toString();
  const headers = { Authorization: `Bearer ${token()}` };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const base = method === 'GET' ? DATA_RO : DATA_RW;
  // contract: wrapper catalogApi
  const r = await fetch(base + path + (search ? '?' + search : ''), { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined, cache: 'no-store', redirect: 'error' });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) {
    const error = Error(d.error || `Catalog API ${r.status}`);
    error.status = r.status;
    error.detail = String(d.error || d.message || '').slice(0, 300);
    throw error;
  }
  return d;
}

const sessionRejected = error => error?.status === 401 || error?.status === 403 || error?.message === 'AUTH_REQUIRED';

const base64url = bytes => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
async function startLogin() {
  if (token()) { location.href = 'https://auth.re8ch.com/#home'; return; }
  const verifier = base64url(crypto.getRandomValues(new Uint8Array(48)));
  const challenge = base64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
  const state = base64url(crypto.getRandomValues(new Uint8Array(24)));
  sessionStorage.setItem(PKCE_KEY, JSON.stringify({ verifier, state, back: /^#((services|orders|usage|publish|ledger)(\/[^#]*)?|overview|flow|subscriptions|api|statements|book)$/.test(location.hash) ? location.hash : '', modelRoute: location.hash.match(/^#bifurcate(?:\/[a-f0-9-]{36})?$/i)?.[0] }));
  const authorize = new URL(AUTH + '/oauth/authorize');
  authorize.search = new URLSearchParams({ response_type: 'code', client_id: OAUTH_CLIENT_ID, redirect_uri: location.origin + '/', scope: 'openid profile', code_challenge: challenge, code_challenge_method: 'S256', state }).toString();
  location.assign(authorize);
}
async function finishLogin() {
  const url = new URL(location.href), code = url.searchParams.get('code'), returnedState = url.searchParams.get('state');
  if (!code) return;
  let pending = null;
  try { pending = JSON.parse(sessionStorage.getItem(PKCE_KEY) || 'null'); } catch { /* handled below */ }
  // The shared navigator uses its own OAuth client on the same callback URL.
  if (!pending?.state || pending.state !== returnedState) return;
  sessionStorage.removeItem(PKCE_KEY);
  url.searchParams.delete('code'); url.searchParams.delete('state');
  history.replaceState(null, '', url.pathname + url.search + url.hash);
  if (!pending.verifier) throw Error('登录状态校验失败，请重新登录。');
  // contract: user-hub-auth POST /oauth/token
  const exchange = () => fetch(AUTH + '/oauth/token?grant_type=authorization_code', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'authorization_code', code, client_id: OAUTH_CLIENT_ID, redirect_uri: location.origin + '/', code_verifier: pending.verifier }),
  });
  // From abroad the edge can spend its first seconds on an origin that does not answer. It retries
  // GET itself but fails POST, so a request without an answer is sent again: the code works only once.
  let response;
  for (const pause of [800, 1500, 3000, 0]) {
    response = await exchange().catch(() => null);
    if (response || !pause) break;
    await new Promise(done => setTimeout(done, pause));
  }
  if (!response) throw Error('认证服务没有正常响应，登录没有完成。请稍后重试。');
  const session = await response.json().catch(() => ({}));
  if (!response.ok || !session.access_token) throw Error(session.error_description || 'User Hub 登录失败');
  if (!session.access_token) throw Error('没有取得有效登录会话');
  sessionStorage.setItem(KEY, session.access_token);
  window.catalogSession?.publish(session);
  if (pending.modelRoute) location.hash = pending.modelRoute;
  else if (pending.back) location.replace('/' + pending.back);
}
// The honeycomb explorer that lived at /?explore is replaced by the service directory, usage and
// publishing pages (biziops/catalog#76); old links land on the call reference.
if (new URLSearchParams(location.search).has('explore')) location.replace('/#api');

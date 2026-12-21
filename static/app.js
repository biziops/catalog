const DATA_RO = 'https://db-ro.re8ch.com/catalog/v1', DATA_RW = 'https://db-rw.re8ch.com/catalog/v1', AUTH = 'https://auth.re8ch.com/auth/v1';
const OAUTH_CLIENT_ID = '78b8cdcf-444a-43c1-aa22-c7947046e481';
const KEY = 're8ch.catalog.access-token', PKCE_KEY = 're8ch.catalog.pkce';
// Shared session plumbing for the Catalog pages (catalog.js, console.js, books.js, bifurcate.js):
// the User Hub OAuth sign-in, the Identity PostgREST RPC caller and the Catalog BFF caller.
const $ = s => document.querySelector(s), token = () => sessionStorage.getItem(KEY) || '';
const esc = v => { const d = document.createElement('div'); d.textContent = String(v ?? ''); return d.innerHTML; };

async function ledgerRpc(name, body = {}) {
  if (!token()) throw Error('AUTH_REQUIRED');
  const response = await fetch('https://db-rw.re8ch.com/identity/rest/v1/rpc/' + name, {
    method: 'POST', cache: 'no-store', redirect: 'error',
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
async function request(path, options = {}) {
  if (path === '/context') return (await ledgerRpc('billing_wallets')).context;
  if (['/services', '/subscriptions', '/usage', '/earnings', '/orders'].includes(path)
      && (options.method || 'GET') === 'GET') return ledgerRpc('catalog_' + path.slice(1));
  if (options.method === 'POST') {
    if (path === '/quotes') {
      const {accountId, serviceRef, scopeHash, expiresAt, idempotencyKey} = options.body;
      return ledgerRpc('catalog_reserve', {p_account: accountId, p_service_ref: serviceRef,
        p_scope_hash: scopeHash, p_expires: expiresAt, p_idempotency_key: idempotencyKey});
    }
    const confirm = path.match(/^\/quotes\/([^/]+)\/confirm$/);
    if (confirm) return ledgerRpc('catalog_confirm', {p_quote: decodeURIComponent(confirm[1])});
  }
  if (path === '/credits') return ledgerRpc('billing_wallets');
  if (!token()) throw Error('AUTH_REQUIRED');
  const method = options.method || 'GET', headers = { Authorization: `Bearer ${token()}` };
  if (options.body) headers['Content-Type'] = 'application/json';
  const base = method === 'GET' || method === 'HEAD' ? DATA_RO : DATA_RW;
  const r = await fetch(base + path, { method, headers, body: options.body ? JSON.stringify(options.body) : undefined, cache: 'no-store' }), d = await r.json().catch(() => ({}));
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
  sessionStorage.setItem(PKCE_KEY, JSON.stringify({ verifier, state, book: location.hash === '#book', back: /^#((services|orders|usage|publish)(\/[^#]*)?|subscriptions|api|statements)$/.test(location.hash) ? location.hash : '', modelRoute: location.hash.match(/^#bifurcate(?:\/[a-f0-9-]{36})?$/i)?.[0] }));
  const authorize = new URL(AUTH + '/oauth/authorize');
  authorize.search = new URLSearchParams({ response_type: 'code', client_id: OAUTH_CLIENT_ID, redirect_uri: location.origin + '/', scope: 'openid profile', code_challenge: challenge, code_challenge_method: 'S256', state }).toString();
  location.assign(authorize);
}
async function finishLogin() {
  const url = new URL(location.href), code = url.searchParams.get('code'), returnedState = url.searchParams.get('state');
  if (!code) return;
  let pending = null;
  try { pending = JSON.parse(sessionStorage.getItem(PKCE_KEY) || 'null'); } catch { /* handled below */ }
  sessionStorage.removeItem(PKCE_KEY);
  url.searchParams.delete('code'); url.searchParams.delete('state');
  history.replaceState(null, '', url.pathname + url.search + url.hash);
  if (!pending?.verifier || !pending?.state || pending.state !== returnedState) throw Error('登录状态校验失败，请重新登录。');
  const response = await fetch(AUTH + '/oauth/token?grant_type=authorization_code', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'authorization_code', code, client_id: OAUTH_CLIENT_ID, redirect_uri: location.origin + '/', code_verifier: pending.verifier }),
  });
  const session = await response.json().catch(() => ({}));
  if (!response.ok || !session.access_token) throw Error(session.error_description || 'User Hub 登录失败');
  if (!session.access_token) throw Error('没有取得有效登录会话');
  sessionStorage.setItem(KEY, session.access_token);
  window.catalogSession?.publish(session);
  if (pending.modelRoute) location.hash = pending.modelRoute;
  else if (pending.book) history.replaceState(null, '', '/#book');
  else if (pending.back) history.replaceState(null, '', '/' + pending.back);
}
// The honeycomb explorer that lived at /?explore is replaced by the service directory, usage and
// publishing pages (biziops/catalog#76); old links land on the call reference.
if (new URLSearchParams(location.search).has('explore')) location.replace('/#api');

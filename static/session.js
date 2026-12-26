// Session bridge between Catalog and User Hub, loaded before every other script.
//
// The shared contract is the Re8ch navigator's: User Hub hands a verified GoTrue session to
// this origin (opener postMessage), the navigator stores it under re8ch.gotrue.session.v1 and
// announces it with a `re8ch-gotrue-session` window event. Catalog pages keep reading the
// access token from their own sessionStorage key, so this file only keeps the two in step:
//   handoff or other tab signs in  -> the token is copied into this tab
//   Catalog's own PKCE sign-in     -> the session is handed to the navigator (account chip, other tabs)
//   sign-out in Catalog            -> the navigator copy is cleared too (User Hub stays signed in)
// Catalog never refreshes a handed-off session: its refresh token belongs to User Hub, and
// rotating it here would revoke User Hub's own session. An expired session is simply dropped.
(() => {
  const KEY = 're8ch.catalog.access-token', SHARED = 're8ch.gotrue.session.v1', EVENT = 're8ch-gotrue-session';
  // Navigator restores paths and queries, but drops hash-only routes on its root callback.
  try {
    const params = new URLSearchParams(location.search);
    const pending = JSON.parse(sessionStorage.getItem('re8ch.sso.pending') || 'null');
    if (pending?.state && pending.state === params.get('state') && !location.hash &&
        (params.has('code') || params.has('error'))) {
      const back = new URL(pending.back);
      if (back.origin === location.origin && back.pathname === '/' && !back.search &&
          /^#(services|subscriptions|orders|overview|flow|ledger|usage|publish|api|bifurcate)(\/|$)/.test(back.hash))
        history.replaceState(null, '', location.pathname + location.search + back.hash);
    }
  } catch { /* Ignore invalid navigator metadata. */ }
  const root = document.documentElement;
  try {
    const pref = localStorage.getItem('re8ch-product-theme') || 'auto';
    const dark = pref === 'dark' || (pref !== 'light' && matchMedia('(prefers-color-scheme: dark)').matches);
    root.dataset.theme = dark ? 'dark' : 'light';
  } catch { root.dataset.theme = 'light'; }

  const claims = (jwt) => {
    try { return JSON.parse(atob(jwt.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))); } catch { return null; }
  };
  const live = (s) => !!(s?.access_token && s?.user?.id) &&
    !(s.expires_at && Number(s.expires_at) * 1000 <= Date.now() + 5000);
  const shared = () => { try { const s = JSON.parse(localStorage.getItem(SHARED) || 'null'); return live(s) ? s : null; } catch { return null; } };
  const announce = () => window.dispatchEvent(new CustomEvent('catalog-session-change'));

  function adopt(session) {
    const before = sessionStorage.getItem(KEY) || '';
    if (live(session)) sessionStorage.setItem(KEY, session.access_token); else sessionStorage.removeItem(KEY);
    if ((sessionStorage.getItem(KEY) || '') !== before) announce();
  }

  // Build a navigator-shaped session from a bare OAuth token response.
  function fromToken(response) {
    const c = claims(response.access_token);
    if (!c?.sub) return null;
    const user = response.user?.id ? response.user : {
      id: c.sub, email: c.email || '', phone: c.phone || '', user_metadata: c.user_metadata || {},
    };
    return { access_token: response.access_token, token_type: 'bearer', expires_at: c.exp, user };
  }

  window.catalogSession = {
    // Called after Catalog's own PKCE exchange: tell the navigator, which stores and broadcasts it.
    publish(response) {
      const session = fromToken(response);
      if (!session) return;
      // The navigator module may not be running yet; it reads this key when it connects.
      try { localStorage.setItem(SHARED, JSON.stringify(session)); } catch { /* storage blocked */ }
      window.dispatchEvent(new CustomEvent(EVENT, { detail: { session } }));
    },
    // Sign out of Catalog on this origin only.
    clear() {
      sessionStorage.removeItem(KEY);
      window.dispatchEvent(new CustomEvent(EVENT, { detail: { session: null } }));
      try { localStorage.removeItem(SHARED); } catch { /* storage blocked */ }
    },
    user() {
      const c = claims(sessionStorage.getItem(KEY) || '');
      return c ? { id: c.sub, email: c.email || '', expiresAt: c.exp } : null;
    },
  };

  // A tab opened after sign-in elsewhere on this origin starts signed in.
  const stored = shared();
  if (stored && !sessionStorage.getItem(KEY)) sessionStorage.setItem(KEY, stored.access_token);
  const mine = claims(sessionStorage.getItem(KEY) || '');
  if (mine?.exp && mine.exp * 1000 <= Date.now()) sessionStorage.removeItem(KEY);

  window.addEventListener(EVENT, (event) => adopt(event.detail?.session ?? null));
  // The navigator syncs other tabs over BroadcastChannel without a window event; storage events cover them.
  window.addEventListener('storage', (event) => { if (event.key === SHARED) adopt(shared()); });
  // Drop the token at expiry instead of letting a request fail half-way through a page.
  setInterval(() => {
    const c = claims(sessionStorage.getItem(KEY) || '');
    if (c?.exp && c.exp * 1000 <= Date.now() + 5000) { sessionStorage.removeItem(KEY); announce(); }
  }, 30000);
})();

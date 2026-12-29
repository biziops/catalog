// What the signed-in person may change on the publishing pages. Mirrors authorizeStage in
// internal/catalog/project.go so the page offers what the BFF accepts; the BFF still decides.
// context: the BFF's getContext. organizations: identity_center's list, or null when unread.
function publishAccess(context, organizations) {
  const active = context?.activeTenantRef || '';
  const seat = (org) => { const m = (context?.memberships || []).filter((x) => x.tenantRef === org && x.status === 'active'); return m.length === 1 ? m[0].role : ''; };
  const scopes = (org) => (organizations || []).filter((o) => o.tenantRef === org && o.role === 'member')
    .flatMap((o) => o.permissions || []).filter((p) => p.scopeType === 'project' && p.role === 'operator').map((p) => String(p.scopeRef));
  const segment = /^[a-z0-9][a-z0-9._-]*$/;

  // stage: register, price, interfaces, publish, or details (basic information and dependencies,
  // which the BFF accepts only from an admin of the active organization).
  function can(stage, org, ref) {
    const role = seat(org);
    if (org !== active && (stage === 'details' || !ref.startsWith(org + '/'))) return false;
    if (role === 'admin') return true;
    if (role !== 'operator' || stage === 'details') return false;
    const parts = ref.split('/');
    if (parts.length !== 3 || parts[0] !== org || !segment.test(parts[1]) || !segment.test(parts[2])) return false;
    const base = `catalog/${org}/${parts[1]}`;
    return scopes(org).some((s) => s === `${base}/${stage}` || (stage === 'register' && s === base));
  }

  // Projects an operator may register in; the reference must then be org/project/service.
  const registerProjects = (org) => seat(org) !== 'operator' ? [] : [...new Set(scopes(org)
    .map((s) => s.split('/')).filter((p) => p[0] === 'catalog' && p[1] === org && segment.test(p[2] || '') && (p.length === 3 || (p.length === 4 && p[3] === 'register')))
    .map((p) => p[2]))];
  // Organizations to offer when registering, the active one first.
  const owners = () => [...new Set((context?.memberships || []).map((m) => m.tenantRef))]
    .filter((org) => seat(org) === 'admin' || registerProjects(org).length)
    .sort((a, b) => (b === active) - (a === active));

  const desktop = (org, ref) => active === 're8ch' && org === active &&
    /^re8ch\/merchant\/desktop-[a-z0-9][a-z0-9_-]*$/.test(ref) && can('workload', org, ref);

  return {
    desktop, active, can, owners, registerProjects,
    role: seat,
    any: (org, ref) => desktop(org, ref) || ['details', 'price', 'interfaces', 'publish'].some((stage) => can(stage, org, ref)),
    // Sent only for another organization's service: the BFF defaults to the active one.
    owner: (org) => org && org !== active ? org : undefined,
  };
}

if (typeof module !== 'undefined') module.exports = publishAccess;

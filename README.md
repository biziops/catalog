# RE8CH Catalog

Organization product, pricing, external-resource and consumption workspace for `catalog.re8ch.com`.
The browser is static. It calls the Catalog BFF and Identity PostgREST RPCs with the User Hub
session; every request it can send is listed in `contracts/frontend-inventory.md`. User Hub's GoTrue session and
`my_tenant_runtime_contexts` RPC are authoritative for the signed-in user, memberships and the
single active organization. Billing Supabase remains authoritative for products, prices and Credits.

The BFF never accepts a tenant header as authority and never exposes its Billing PostgREST tokens.
External provider credentials remain with Bifurcate, ConnecTool or AmongClusters providers.
For Bifurcate, the BFF signs the verified active organization with
`BIFURCATE_TENANT_CONTEXT_SECRET`; browser tenant headers are ignored. Mutations additionally use
the server-only `BIFURCATE_WRITE_TOKEN`.

To use other metering, billing or resource services, set `CATALOG_PROVIDERS`. It replaces the three
default providers. Any service with the interface described in `internal/catalog/providers.go` works:

```json
[{"kind": "my_billing", "name": "My billing", "url": "https://billing.example.org", "path": "api/v1/resources",
  "list": true, "contextSecretEnv": "MY_BILLING_CONTEXT_SECRET", "writeTokenEnv": "MY_BILLING_WRITE_TOKEN"}]
```

The two `Env` fields name the variables that hold the secrets. Catalog does not start with an invalid entry.

## API contracts (closed and complete)

The static release generates [openapi.json](https://catalog.re8ch.com/openapi.json)
from the BFF contract. Fetch it without credentials. Send UserHub sessions only
to the trusted Catalog API origins.

- `openapi/catalog-bff.yaml` is the BFF contract. The route table in `internal/catalog/handlers.go`
  must match it operation for operation (`TestRoutesMatchContract`); the BFF refuses any request body
  the schemas do not accept before calling an upstream, and answers only with the declared statuses.
  Each operation's `x-frontend` says whether the page calls it, and if not, why.
- `internal/contract` parses `static/*.js` and finds every request: `ledgerRpc('name')` (Identity RPC),
  `catalogApi('operationId')` (BFF) and `fetch` calls carrying a `// contract:` note. Operation names
  must be string literals; any other network call fails the test.
- Each call must be declared by `openapi/catalog-bff.yaml` or by the identity-gitops inventory pinned in
  `contracts/upstream/identity-gitops.json`. Calls still without a contract are listed under `pending` in
  `contracts/frontend-calls.json`, each with the issue that owns the gap; the test fails as soon as one is
  declared upstream, so the list only shrinks. In the other direction, every operation of a contract
  Catalog owns (`owns`) needs a caller or a `notCalled` reason.
- CI also runs Schemathesis 4.29.1 (examples, coverage, fuzzing, all checks) against the BFF with disposable
  upstreams: `SCHEMATHESIS_BIN=$(command -v schemathesis) go test -tags schemathesis -run TestSchemathesis ./internal/catalog`.
- After identity-gitops changes `api/contracts.json`: `python3 scripts/identity_contracts.py pin`, then
  `go run ./cmd/contract-inventory > contracts/frontend-inventory.md` and `go test ./...`.

## Database HTTP boundaries

Plain database resources and RPCs are published through PostgREST by database domain:

- `https://db-ro.re8ch.com/auth` and `https://db-rw.re8ch.com/auth` target `re8ch_identity`.
- `https://db-ro.re8ch.com/payment` and `https://db-rw.re8ch.com/payment` target the Billing `payment_api` schema.
- `https://db-ro.re8ch.com/commerce` and `https://db-rw.re8ch.com/commerce` target the Billing `commerce_api` schema.

Identity owns sessions, users, memberships, and the active organization. Payments, orders,
wallets, Credit top-ups, usage charges, and supplier earnings remain in `re8ch_billing`; they must
not be copied into Identity. Browser access to a database route requires a user-scoped JWT/RLS
contract for that PostgREST instance. Service-role tokens stay server-side in the Catalog BFF.
Credit top-ups are purchase/ledger activity and are deliberately separate from supplier earnings.

## Runtime identity contract

Configure `IDENTITY_USER_URL` for the User Hub/GoTrue `/user` endpoint and
`IDENTITY_REST_URL` for the User Hub PostgREST base. The BFF calls
`POST /rpc/my_tenant_runtime_contexts` with the user's bearer token and accepts exactly one row with
`is_active=true`. User Hub's normalized `admin`, `operator`, and `viewer` roles drive Catalog
authorization. The logical organization reference, never a shared runtime class or browser-selected
header, is the Bifurcate ownership key.

Configure `BILLING_RO_URL` and `BILLING_RW_URL` for the Billing PostgREST endpoints. Prefer
`BILLING_JWT_SECRET`: the BFF derives five-minute `payment_app_ro` and `payment_app_rw` tokens in
memory for each request. The legacy `BILLING_RO_TOKEN` and `BILLING_RW_TOKEN` variables remain
supported for environments that already rotate scoped tokens externally.

## Static preview

Serve `static/` directly. The provider-neutral frontend publishes unchanged to
Cloudflare Pages and Tencent EdgeOne Pages and calls only
Catalog data uses `https://db-ro.re8ch.com/catalog/v1` for reads and
`https://db-rw.re8ch.com/catalog/v1` for mutations. The `api.re8ch.com`
boundary is reserved for channel integrations and recharge orchestration.

```sh
python3 -m http.server 8080 --directory static
```

Pages read the access token from tab-scoped `sessionStorage`. `static/session.js` keeps it in
step with the shared Re8ch navigator session (`re8ch.gotrue.session.v1` in `localStorage`, the
navigator's own contract): a session User Hub hands over through the navigator's User Hub button
signs Catalog in without a redirect, Catalog's own OAuth PKCE sign-in is handed to the navigator,
and signing out of Catalog clears both copies without signing out of User Hub. Catalog never
refreshes a handed-over session, because rotating User Hub's refresh token would revoke User
Hub's own session; an expired session is dropped. Anonymous visitors see a sign-in prompt and the
API contract, not synthetic records. Cloudflare Pages project `re8ch-catalog` and
EdgeOne Pages both publish `static/`.

Pull requests validate and package `static/` on a GitHub-hosted runner. After a
merge to `main`, the repository's EdgeOne integration publishes the revision and
the `static site delivery` workflow waits until `catalog.re8ch.com/index.html`
exactly matches the validated artifact. A green workflow therefore proves that
the production website, rather than only the source checkout, was updated.
The production verification is attached to GitHub's `production` Environment.
After it completes, a final job updates the merged pull request with the merge
commit, artifact digest, production URL, verification result, timestamp, and
Actions run, keeping the release receipt in the pull request timeline.

The Cloudflare Pages project is a separate publication target. Its repository
integration or deployment credential must be repaired independently before it
can be treated as release evidence; the production verification intentionally
does not accept the Pages preview as a substitute for `catalog.re8ch.com`.

## Financial workspace

The page shell is the shared Re8ch `<re8ch-navigator>` and `<re8ch-footer>` from `brand-assets.re8ch.com`, pinned to the same release as User Hub; page links go through the navigator's `links` attribute and the page head (breadcrumb, title, organization context, sections) is bound to the content. Light and dark tokens in `static/catalog.css` follow the navigator's theme.

The default route `/#services` is the service directory: every service `catalog_services` returns for the signed-in user, filterable by issuing organization and kind, six rows per page. `/#services/<service_ref>` opens a service's delivery endpoint, metering interfaces with unit prices, price version, visible settlements and how to call it. `/#api` lists the native Catalog RPCs. Catalog registers one `endpoint_ref` per service; per-service API operations are not registered yet. Organization statements moved to `/#statements`. Switching the view does not mutate the global active organization used by the market. The personal register is available at /#book. POST billing_wallets and my_journal on the Identity PostgREST RPC base. Membership and wallet data share a verified GoTrue session. Resource monitoring calls bifurcate_resource_quotas and bifurcate_resource_usage separately. Monetary atoms stay strings until BigInt formatting; never sum different units. The book view follows native journal cursors for all personal splits and running balances. Period reports use scoped allocation windows, organization Credit positions and cash pool receipts. Reports follow [account-books](https://github.com/biziops/account-books/tree/main/books/bifurcate-software). Net receipts exclude unattributed costs. The prior marketplace remains available at /?explore.

## Distribution

This checkout serves the existing customer website. Catalog tables and pricing definitions are part of [Billing SQL](https://github.com/biziops/identity-gitops/tree/main/postgres). Never distribute customer state. While clients depend on the existing Go BFF, maintainers can manually run the [signed BFF workflow](.github/workflows/release.yml) on main. It publishes a digest for separate delivery review. SQL distribution and website delivery remain independent.

## Deployment usage preview

Run `python3 scripts/usage_preview.py deployment.json < usage.json` locally.
Use the active organization's `listUsage` items and a trusted deployment export
from the same organization. The export must supply `serviceRef`, the actual
`clusterServiceRef`, an explicit list of attributed `eventIds`, and
`dependencies` mapping each service reference to its `putServiceDependency`
edges (including empty lists for leaves). Shared infrastructure requires
upstream per-deployment attribution. Never assign tenant-wide usage to one app.

The preview groups rated credit amounts by layer, service, meter and status.
A shared dependency reached by several paths contributes each event once.
Recommendations are excluded. Bundle consumption is informational and must
not be added to a bundle sale price. Custom pricing remains with
`publishServicePrice` and the rating service. The preview never creates usage,
publishes prices, issues invoices or settles transfers.

# RE8CH Catalog

Organization product, pricing, external-resource and consumption workspace for `catalog.re8ch.com`.
The browser is static and calls only the Catalog BFF. User Hub's GoTrue session and
`my_tenant_runtime_contexts` RPC are authoritative for the signed-in user, memberships and the
single active organization. Billing Supabase remains authoritative for products, prices and Credits.

The BFF never accepts a tenant header as authority and never exposes its Billing PostgREST tokens.
External provider credentials remain with Bifurcate, ConnecTool or AmongClusters providers.
For Bifurcate, the BFF signs the verified active organization with
`BIFURCATE_TENANT_CONTEXT_SECRET`; browser tenant headers are ignored. Mutations additionally use
the server-only `BIFURCATE_WRITE_TOKEN`.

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

The optional bearer connector uses tab-scoped `sessionStorage`, never
`localStorage`. Anonymous visitors see an explicit preview and the API contract,
not synthetic billing records. Cloudflare Pages project `re8ch-catalog` and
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

The default route shows published services for a selected verified membership. Switching the view does not mutate the global active organization used by the market. The personal register is available at /#book. POST billing_wallets and my_journal on the Identity PostgREST RPC base. Membership and wallet data share a verified GoTrue session. Resource monitoring calls bifurcate_resource_quotas and bifurcate_resource_usage separately. Monetary atoms stay strings until BigInt formatting; never sum different units. The book view follows native journal cursors for all personal splits and running balances. Period reports use scoped allocation windows, organization Credit positions and cash pool receipts. Reports follow [account-books](https://github.com/biziops/account-books/tree/main/books/bifurcate-software). Net receipts exclude unattributed costs. The prior marketplace remains available at /?explore.

## Distribution

This checkout serves the existing customer website. Catalog tables and pricing definitions are part of [Billing SQL](https://github.com/biziops/identity-gitops/tree/main/postgres). Never distribute customer state. While clients depend on the existing Go BFF, maintainers can manually run the [signed BFF workflow](.github/workflows/release.yml) on main. It publishes a digest for separate delivery review. SQL distribution and website delivery remain independent.

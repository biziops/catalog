# RE8CH Catalog

Organization product, pricing, external-resource and consumption workspace for `catalog.re8ch.com`.
The browser is static and calls only the Catalog BFF. Identity remains authoritative for active
organization membership; Billing Supabase remains authoritative for products, prices and Credits.

The BFF never accepts a tenant header as authority and never exposes its Billing PostgREST tokens.
External provider credentials remain with Bifurcate, ConnecTool or AmongClusters providers.

## Static preview

Serve `static/` directly. The provider-neutral frontend publishes unchanged to
Cloudflare Pages and Tencent EdgeOne Pages and calls only
`https://api.re8ch.com/catalog/v1`.

```sh
python3 -m http.server 8080 --directory static
```

The optional bearer connector uses tab-scoped `sessionStorage`, never
`localStorage`. Anonymous visitors see an explicit preview and the API contract,
not synthetic billing records. Cloudflare Pages project `re8ch-catalog` and
EdgeOne Pages both publish `static/`.

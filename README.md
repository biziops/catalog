# RE8CH Catalog

Organization product, pricing, external-resource and consumption workspace for `catalog.re8ch.com`.
The browser is static and calls only the Catalog BFF. Identity remains authoritative for active
organization membership; Billing Supabase remains authoritative for products, prices and Credits.

The BFF never accepts a tenant header as authority and never exposes its Billing PostgREST tokens.
External provider credentials remain with Bifurcate, ConnecTool or AmongClusters providers.

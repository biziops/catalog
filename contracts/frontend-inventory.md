# Catalog 页面请求清单

由 `go run ./cmd/contract-inventory` 生成，`go test ./internal/contract` 校验它与代码一致。
上游契约固定在 biziops/identity-gitops@5e0b1534788b（`contracts/upstream/identity-gitops.json`）。

| 通道 | 方法 | 操作 | 契约 | 调用文件 |
|---|---|---|---|---|
| catalog-bff | GET | `getContext` | catalog-bff · `getContext` | static/console.js |
| catalog-bff | GET | `listResources` | catalog-bff · `listResources` | static/console.js |
| catalog-bff | PATCH | `updateService` | catalog-bff · `updateService` | static/console.js |
| catalog-bff | POST | `createResource` | catalog-bff · `createResource` | static/console.js |
| catalog-bff | POST | `publishService` | catalog-bff · `publishService` | static/console.js |
| catalog-bff | POST | `publishServicePrice` | catalog-bff · `publishServicePrice` | static/console.js |
| catalog-bff | POST | `putServiceDependency` | catalog-bff · `putServiceDependency` | static/console.js |
| catalog-bff | POST | `registerService` | catalog-bff · `registerService` | static/console.js |
| catalog-bff | PUT | `setServiceInterfaces` | catalog-bff · `setServiceInterfaces` | static/console.js |
| identity-rpc | POST | `catalog_confirm` | native-catalog · `catalog_confirm` | static/catalog.js |
| identity-rpc | POST | `catalog_earnings` | native-catalog · `catalog_earnings` | static/console.js |
| identity-rpc | POST | `catalog_order` | native-catalog · `catalog_order` | static/catalog.js |
| identity-rpc | POST | `catalog_orders` | native-catalog · `catalog_orders` | static/catalog.js |
| identity-rpc | POST | `catalog_reserve` | native-catalog · `catalog_reserve` | static/catalog.js |
| identity-rpc | POST | `catalog_services` | native-catalog · `catalog_services` | static/catalog.js |
| identity-rpc | POST | `catalog_subscriptions` | native-catalog · `catalog_subscriptions` | static/catalog.js |
| identity-rpc | POST | `catalog_usage` | native-catalog · `catalog_usage` | static/console.js |
| identity-rpc | POST | `bifurcate_model_read` | **待补** biziops/identity-gitops#517 | static/bifurcate.js |
| identity-rpc | POST | `bifurcate_model_register` | **待补** biziops/identity-gitops#517 | static/bifurcate.js |
| identity-rpc | POST | `bifurcate_quota_close` | **待补** biziops/identity-gitops#517 | static/console.js |
| identity-rpc | POST | `bifurcate_quota_create` | **待补** biziops/identity-gitops#517 | static/bifurcate.js |
| identity-rpc | POST | `bifurcate_quota_read` | **待补** biziops/identity-gitops#517 | static/console.js |
| identity-rpc | POST | `bifurcate_quota_reconcile` | **待补** biziops/identity-gitops#517 | static/console.js |
| identity-rpc | POST | `bifurcate_resource_quotas` | **待补** biziops/identity-gitops#517 | static/books.js, static/console.js |
| identity-rpc | POST | `bifurcate_resource_usage` | **待补** biziops/identity-gitops#517 | static/books.js, static/console.js |
| identity-rpc | POST | `billing_wallets` | **待补** biziops/identity-gitops#517 | static/books.js |
| identity-rpc | POST | `book_accounts` | **待补** biziops/identity-gitops#517 | static/ledger.js |
| identity-rpc | POST | `book_quotas` | **待补** biziops/identity-gitops#517 | static/console.js |
| identity-rpc | POST | `book_register` | **待补** biziops/identity-gitops#517 | static/ledger.js |
| identity-rpc | POST | `book_report` | **待补** biziops/identity-gitops#517 | static/ledger.js |
| identity-rpc | POST | `book_transaction` | **待补** biziops/identity-gitops#517 | static/ledger.js |
| identity-rpc | POST | `credit_wallet_ensure` | **待补** biziops/identity-gitops#517 | static/bifurcate.js |
| identity-rpc | POST | `harbor_membership` | **待补** biziops/identity-gitops#520 | static/books.js |
| identity-rpc | POST | `my_journal` | **待补** biziops/identity-gitops#517 | static/ledger.js |
| strata-storage | GET | `/v1/artifact/inspect` | **待补** biziops/identity-gitops#520 | static/books.js |
| strata-storage | GET | `/v1/registry/summary` | **待补** biziops/identity-gitops#520 | static/books.js |
| user-hub-auth | POST | `/oauth/token` | **待补** biziops/identity-gitops#520 | static/app.js |

## 不由页面调用的操作

- catalog-bff · `confirmQuote`：见 openapi/catalog-bff.yaml 的 x-frontend.reason
- catalog-bff · `finishQuote`：见 openapi/catalog-bff.yaml 的 x-frontend.reason
- catalog-bff · `getHealth`：见 openapi/catalog-bff.yaml 的 x-frontend.reason
- catalog-bff · `listEarnings`：见 openapi/catalog-bff.yaml 的 x-frontend.reason
- catalog-bff · `listServices`：见 openapi/catalog-bff.yaml 的 x-frontend.reason
- catalog-bff · `listSubscriptions`：见 openapi/catalog-bff.yaml 的 x-frontend.reason
- catalog-bff · `listUsage`：见 openapi/catalog-bff.yaml 的 x-frontend.reason
- catalog-bff · `reserveQuote`：见 openapi/catalog-bff.yaml 的 x-frontend.reason

## 等待上游登记的契约

- `native-ledger`（biziops/identity-gitops#517）

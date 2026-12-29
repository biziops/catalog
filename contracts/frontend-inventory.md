# Catalog 页面请求清单

由 `go run ./cmd/contract-inventory` 生成，`go test ./internal/contract` 校验它与代码一致。
上游契约固定在 biziops/identity-gitops@1b03c2ffaf8b（`contracts/upstream/identity-gitops.json`）。

| 通道 | 方法 | 操作 | 契约 | 调用文件 |
|---|---|---|---|---|
| catalog-bff | GET | `getContext` | catalog-bff · `getContext` | static/console.js |
| catalog-bff | GET | `listResources` | catalog-bff · `listResources` | static/console.js |
| catalog-bff | PATCH | `updateService` | catalog-bff · `updateService` | static/console.js |
| catalog-bff | POST | `codexOwnerWorkload` | catalog-bff · `codexOwnerWorkload` | static/desktop.js |
| catalog-bff | POST | `createResource` | catalog-bff · `createResource` | static/console.js |
| catalog-bff | POST | `desktopWorkload` | catalog-bff · `desktopWorkload` | static/desktop.js |
| catalog-bff | POST | `publishService` | catalog-bff · `publishService` | static/console.js |
| catalog-bff | POST | `publishServicePrice` | catalog-bff · `publishServicePrice` | static/console.js |
| catalog-bff | POST | `putServiceDependency` | catalog-bff · `putServiceDependency` | static/console.js |
| catalog-bff | POST | `registerService` | catalog-bff · `registerService` | static/console.js |
| catalog-bff | PUT | `setServiceInterfaces` | catalog-bff · `setServiceInterfaces` | static/console.js |
| identity-rpc | POST | `bifurcate_model_read` | native-ledger · `bifurcate_model_read` | static/bifurcate.js |
| identity-rpc | POST | `bifurcate_model_register` | native-ledger · `bifurcate_model_register` | static/bifurcate.js |
| identity-rpc | POST | `bifurcate_quota_close` | native-ledger · `bifurcate_quota_close` | static/console.js |
| identity-rpc | POST | `bifurcate_quota_create` | native-ledger · `bifurcate_quota_create` | static/bifurcate.js |
| identity-rpc | POST | `bifurcate_quota_read` | native-ledger · `bifurcate_quota_read` | static/console.js |
| identity-rpc | POST | `bifurcate_quota_reconcile` | native-ledger · `bifurcate_quota_reconcile` | static/console.js |
| identity-rpc | POST | `bifurcate_resource_quotas` | native-ledger · `bifurcate_resource_quotas` | static/books.js, static/console.js |
| identity-rpc | POST | `bifurcate_resource_usage` | native-ledger · `bifurcate_resource_usage` | static/books.js, static/console.js |
| identity-rpc | POST | `billing_wallets` | native-ledger · `billing_wallets` | static/books.js |
| identity-rpc | POST | `book_accounts` | native-ledger · `book_accounts` | static/ledger.js |
| identity-rpc | POST | `book_quotas` | native-ledger · `book_quotas` | static/console.js |
| identity-rpc | POST | `book_register` | native-ledger · `book_register` | static/ledger.js |
| identity-rpc | POST | `book_report` | native-ledger · `book_report` | static/ledger.js |
| identity-rpc | POST | `book_transaction` | native-ledger · `book_transaction` | static/ledger.js |
| identity-rpc | POST | `catalog_confirm` | native-catalog · `catalog_confirm` | static/catalog.js |
| identity-rpc | POST | `catalog_earnings` | native-catalog · `catalog_earnings` | static/console.js |
| identity-rpc | POST | `catalog_order` | native-catalog · `catalog_order` | static/catalog.js |
| identity-rpc | POST | `catalog_orders` | native-catalog · `catalog_orders` | static/catalog.js |
| identity-rpc | POST | `catalog_reserve` | native-catalog · `catalog_reserve` | static/catalog.js |
| identity-rpc | POST | `catalog_services` | native-catalog · `catalog_services` | static/catalog.js |
| identity-rpc | POST | `catalog_subscriptions` | native-catalog · `catalog_subscriptions` | static/catalog.js |
| identity-rpc | POST | `catalog_usage` | native-catalog · `catalog_usage` | static/console.js |
| identity-rpc | POST | `credit_wallet_ensure` | native-ledger · `credit_wallet_ensure` | static/bifurcate.js |
| identity-rpc | POST | `identity_center` | identity-organizations-rpc · `identityCenter` | static/console.js |
| identity-rpc | POST | `my_journal` | native-ledger · `my_journal` | static/ledger.js |
| identity-rpc | POST | `harbor_membership` | **待补** biziops/identity-gitops#520 | static/books.js |
| strata-storage | GET | `/v1/artifact/inspect` | **待补** biziops/identity-gitops#520 | static/books.js |
| strata-storage | GET | `/v1/registry/summary` | **待补** biziops/identity-gitops#520 | static/books.js |
| user-hub-auth | POST | `/oauth/token` | **待补** biziops/identity-gitops#520 | static/app.js |

## 不由页面调用的操作

- catalog-bff · `authorizeInlineBuild`：见 openapi/catalog-bff.yaml 的 x-frontend.reason
- catalog-bff · `confirmQuote`：见 openapi/catalog-bff.yaml 的 x-frontend.reason
- catalog-bff · `createBuild`：见 openapi/catalog-bff.yaml 的 x-frontend.reason
- catalog-bff · `deployWorkload`：见 openapi/catalog-bff.yaml 的 x-frontend.reason
- catalog-bff · `ensureServiceDatabase`：见 openapi/catalog-bff.yaml 的 x-frontend.reason
- catalog-bff · `exposeWorkload`：见 openapi/catalog-bff.yaml 的 x-frontend.reason
- catalog-bff · `finishQuote`：见 openapi/catalog-bff.yaml 的 x-frontend.reason
- catalog-bff · `getBuild`：见 openapi/catalog-bff.yaml 的 x-frontend.reason
- catalog-bff · `getHealth`：见 openapi/catalog-bff.yaml 的 x-frontend.reason
- catalog-bff · `getServiceRuntime`：见 openapi/catalog-bff.yaml 的 x-frontend.reason
- catalog-bff · `getWorkloadStatus`：见 openapi/catalog-bff.yaml 的 x-frontend.reason
- catalog-bff · `listEarnings`：见 openapi/catalog-bff.yaml 的 x-frontend.reason
- catalog-bff · `listServices`：见 openapi/catalog-bff.yaml 的 x-frontend.reason
- catalog-bff · `listSubscriptions`：见 openapi/catalog-bff.yaml 的 x-frontend.reason
- catalog-bff · `listUsage`：见 openapi/catalog-bff.yaml 的 x-frontend.reason
- catalog-bff · `pauseWorkload`：见 openapi/catalog-bff.yaml 的 x-frontend.reason
- catalog-bff · `prepareBuildRegistry`：见 openapi/catalog-bff.yaml 的 x-frontend.reason
- catalog-bff · `prepareServiceRuntime`：见 openapi/catalog-bff.yaml 的 x-frontend.reason
- catalog-bff · `queryServiceDatabase`：见 openapi/catalog-bff.yaml 的 x-frontend.reason
- catalog-bff · `reserveQuote`：见 openapi/catalog-bff.yaml 的 x-frontend.reason
- catalog-bff · `resumeWorkload`：见 openapi/catalog-bff.yaml 的 x-frontend.reason
- catalog-bff · `rollbackWorkload`：见 openapi/catalog-bff.yaml 的 x-frontend.reason
- catalog-bff · `unexposeWorkload`：见 openapi/catalog-bff.yaml 的 x-frontend.reason
- catalog-bff · `updateWorkload`：见 openapi/catalog-bff.yaml 的 x-frontend.reason
- native-ledger · `bifurcate_measurement_record`：由计量网关用服务身份调用，不由页面调用。
- native-ledger · `bifurcate_measurement_refund`：提供方退款页面尚未做（console.js 操作登记表标注「待提供方页面」）。
- native-ledger · `bifurcate_measurement_settle`：由计量网关用服务身份调用，不由页面调用。
- native-ledger · `credit_exchange_execute`：Catalog 还没有页面使用它（catalog#73 账本与操作覆盖待做）。
- native-ledger · `credit_exchange_quote`：Catalog 还没有页面使用它（catalog#73 账本与操作覆盖待做）。
- native-ledger · `credit_reconcile`：Catalog 还没有页面使用它（catalog#73 账本与操作覆盖待做）。
- native-ledger · `credit_wallet_read`：Catalog 还没有页面使用它（catalog#73 账本与操作覆盖待做）。
- native-ledger · `funds_pool_create`：Catalog 还没有页面使用它（catalog#73 账本与操作覆盖待做）。
- native-ledger · `funds_pool_deposit`：Catalog 还没有页面使用它（catalog#73 账本与操作覆盖待做）。
- native-ledger · `funds_pool_read`：Catalog 还没有页面使用它（catalog#73 账本与操作覆盖待做）。
- native-ledger · `funds_pool_withdraw`：Catalog 还没有页面使用它（catalog#73 账本与操作覆盖待做）。
- native-ledger · `my_wallets`：页面从 billing_wallets 读钱包和余额（同一数据加上下文和按服务结算）。

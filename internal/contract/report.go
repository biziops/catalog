package contract

import (
	"fmt"
	"sort"
	"strings"
)

// Markdown renders the inventory checked into contracts/frontend-inventory.md.
func Markdown(r Result, m Manifest, up Upstream) string {
	var b strings.Builder
	b.WriteString("# Catalog 页面请求清单\n\n")
	b.WriteString("由 `go run ./cmd/contract-inventory` 生成，`go test ./internal/contract` 校验它与代码一致。\n")
	fmt.Fprintf(&b, "上游契约固定在 %s@%s（`contracts/upstream/identity-gitops.json`）。\n\n", up.Repository, short(up.Commit))
	b.WriteString("| 通道 | 方法 | 操作 | 契约 | 调用文件 |\n|---|---|---|---|---|\n")
	type row struct {
		Status
		files []string
	}
	rows, order := map[string]*row{}, []string{}
	for _, c := range r.Calls {
		k := c.key()
		if rows[k] == nil {
			rows[k] = &row{Status: c}
			order = append(order, k)
		}
		if !contains(rows[k].files, c.File) {
			rows[k].files = append(rows[k].files, c.File)
		}
	}
	sort.Slice(order, func(i, j int) bool {
		a, b := rows[order[i]], rows[order[j]]
		if (a.Contract == "") != (b.Contract == "") {
			return a.Contract != ""
		}
		return order[i] < order[j]
	})
	for _, k := range order {
		c := rows[k]
		decl := "**待补** " + c.Issue
		if c.Contract != "" {
			decl = c.Contract + " · `" + c.Declared + "`"
		}
		fmt.Fprintf(&b, "| %s | %s | `%s` | %s | %s |\n", c.Surface, c.Method, c.Operation, decl, strings.Join(c.files, ", "))
	}
	b.WriteString("\n## 不由页面调用的操作\n\n")
	contracts := make([]string, 0, len(r.Unused))
	for c := range r.Unused {
		contracts = append(contracts, c)
	}
	sort.Strings(contracts)
	for _, c := range contracts {
		for _, id := range r.Unused[c] {
			reason := m.NotCalled[c][id]
			if c == "catalog-bff" {
				reason = "见 openapi/catalog-bff.yaml 的 x-frontend.reason"
			}
			fmt.Fprintf(&b, "- %s · `%s`：%s\n", c, id, reason)
		}
	}
	if len(r.Awaiting) > 0 {
		b.WriteString("\n## 等待上游登记的契约\n\n")
		for _, a := range r.Awaiting {
			fmt.Fprintf(&b, "- `%s`（%s）\n", a.Contract, a.Issue)
		}
	}
	return b.String()
}

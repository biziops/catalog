package catalog

import (
	"os"
	"strings"
	"testing"
)

func TestStaticFrontendKeepsSessionOnCatalogOutage(t *testing.T) {
	app, err := os.ReadFile("../../static/app.js")
	if err != nil {
		t.Fatal(err)
	}
	source := string(app)
	for _, required := range []string{
		"error.status = r.status",
		"error?.status === 401 || error?.status === 403",
		"setContextUnavailable()",
		"Catalog 服务暂时不可用；登录会话已保留，请稍后重试。",
	} {
		if !strings.Contains(source, required) {
			t.Fatalf("static session handling is missing %q", required)
		}
	}
	if strings.Contains(source, "if (/auth|session|401/i.test(e.message))") {
		t.Fatal("frontend still clears sessions by matching arbitrary error text")
	}
}

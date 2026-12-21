package catalog

import (
	"os"
	"strings"
	"testing"
)

// A Catalog outage must not sign the person out: only 401/403 clear the session, and the
// pages say the session was kept.
func TestStaticFrontendKeepsSessionOnCatalogOutage(t *testing.T) {
	read := func(name string) string {
		data, err := os.ReadFile("../../static/" + name)
		if err != nil {
			t.Fatal(err)
		}
		return string(data)
	}
	app, books, catalog := read("app.js"), read("books.js"), read("catalog.js")
	for source, required := range map[*string][]string{
		&app:     {"error.status = r.status", "error?.status === 401 || error?.status === 403"},
		&books:   {"Catalog 服务暂时不可用；登录会话已保留，请稍后重试。"},
		&catalog: {"登录会话已保留，可以稍后重试。"},
	} {
		for _, want := range required {
			if !strings.Contains(*source, want) {
				t.Fatalf("static session handling is missing %q", want)
			}
		}
	}
	for _, source := range []string{app, books, catalog} {
		if strings.Contains(source, "if (/auth|session|401/i.test(e.message))") {
			t.Fatal("frontend clears sessions by matching arbitrary error text")
		}
	}
}

// Opening a service must be safe to retry: the idempotency key is stored before the reserve
// call and reused, and the old /?explore explorer only redirects.
func TestStaticOpeningIsRetrySafe(t *testing.T) {
	catalog, err := os.ReadFile("../../static/catalog.js")
	if err != nil {
		t.Fatal(err)
	}
	src := string(catalog)
	save := strings.Index(src, "saveIntent(s.service_ref, i);")
	reserve := strings.Index(src, "ledgerRpc('catalog_reserve'")
	if save < 0 || reserve < 0 || save > reserve {
		t.Fatal("the opening intent must be saved before catalog_reserve is called")
	}
	app, err := os.ReadFile("../../static/app.js")
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(app), "createNest") || !strings.Contains(string(app), "location.replace('/#api')") {
		t.Fatal("/?explore should redirect to the call reference instead of booting the honeycomb explorer")
	}
}

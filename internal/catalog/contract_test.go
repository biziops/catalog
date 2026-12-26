package catalog

import (
	"net/http"
	"net/http/httptest"
	"sort"
	"strings"
	"testing"

	"github.com/re8ch-business/catalog/internal/contract"
)

// TestRoutesMatchContract keeps the route table and openapi/catalog-bff.yaml identical:
// one more or one fewer operation on either side fails.
func TestRoutesMatchContract(t *testing.T) {
	ops, err := contract.LoadBFF("../../openapi/catalog-bff.yaml")
	if err != nil {
		t.Fatal(err)
	}
	spec := map[string]string{}
	for _, o := range ops {
		spec[o.Method+" "+o.Path] = o.OperationID
	}
	served := map[string]string{}
	for _, rt := range New(Config{}, http.NotFoundHandler()).routes() {
		served[rt.Method+" "+rt.Path] = rt.OperationID
	}
	var problems []string
	for k, id := range served {
		if spec[k] != id {
			problems = append(problems, "served "+k+" ("+id+") is not in the contract as "+id)
		}
	}
	for k, id := range spec {
		if _, ok := served[k]; !ok {
			problems = append(problems, "contract "+k+" ("+id+") is not served")
		}
	}
	sort.Strings(problems)
	for _, p := range problems {
		t.Error(p)
	}
}

// Fields the contract does not declare are refused before any upstream call, including
// attempts to pass billing parameters such as p_manage_tenants through the body.
func TestUndeclaredFieldsNeverReachBilling(t *testing.T) {
	backend := identityBackend(t, "admin")
	defer backend.Close()
	billing := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		t.Errorf("billing called: %s", r.URL.Path)
	}))
	defer billing.Close()
	s := New(Config{IdentityUserURL: backend.URL + "/user", IdentityRestURL: backend.URL, BillingRWURL: billing.URL, BillingRWToken: "t"}, http.NotFoundHandler())
	for _, tc := range []struct{ method, path, body string }{
		{"POST", "/catalog/v1/services", `{"serviceRef":"demo","name":"Demo","endpointRef":"e","pricingMode":"fixed","p_owner_tenant":"other"}`},
		{"POST", "/catalog/v1/services", `{"serviceRef":"demo","name":"Demo","endpointRef":"e","pricingMode":"free"}`},
		{"POST", "/catalog/v1/services", `{"serviceRef":"demo","name":null,"endpointRef":"e","pricingMode":"fixed"}`},
		{"POST", "/catalog/v1/services", `{"serviceRef":"demo","name":"Demo","endpointRef":"e","pricingMode":"fixed"} {}`},
		{"PUT", "/catalog/v1/services/current%2Fdemo/interfaces", `{"interfaces":[{"method":"GET","path":"/a"},{"method":"GET","path":"/a"}]}`},
		{"PUT", "/catalog/v1/services/current%2Fdemo/interfaces", `{"interfaces":[{"method":"GET","path":"/a","extra":1}]}`},
		{"PUT", "/catalog/v1/services/current%2Fdemo/interfaces", `{"interfaces":[],"source":"http://insecure"}`},
		{"POST", "/catalog/v1/services/current%2Fdemo/prices", `{"sourceRef":"s","fixedAmountMinor":1.5}`},
		{"POST", "/catalog/v1/services/current%2Fdemo/prices", `{"sourceRef":"s","components":[{"meter_code":"Calls","display_unit":"call","bundle_quantity":1,"amount_minor":1}]}`},
		{"POST", "/catalog/v1/services/current%2Fdemo/dependencies", `{"dependencyServiceRef":"current/demo"}`},
		{"POST", "/catalog/v1/quotes", `{"accountId":"00000000-0000-4000-8000-0000000000b1","serviceRef":"demo","scopeHash":"h","expiresAt":"2026-12-31T00:00:00Z","idempotencyKey":"key 1234\n5"}`},
		{"POST", "/catalog/v1/services/X/publish", `{}`},
		{"POST", "/catalog/v1/quotes", `{"accountId":"nope","serviceRef":"demo","scopeHash":"h","expiresAt":"2026-12-31T00:00:00Z","idempotencyKey":"key-12345"}`},
		{"POST", "/catalog/v1/quotes/not-a-uuid/confirm", ``},
	} {
		r := httptest.NewRequest(tc.method, tc.path, strings.NewReader(tc.body))
		r.Header.Set("Authorization", "Bearer user")
		r.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		s.Handler().ServeHTTP(w, r)
		if w.Code != http.StatusBadRequest {
			t.Errorf("%s %s %s: got %d %s", tc.method, tc.path, tc.body, w.Code, w.Body.String())
		}
	}
}

// Upstream answers outside the contract become declared statuses.
func TestRelayKeepsDeclaredStatuses(t *testing.T) {
	for _, tc := range []struct {
		status int
		body   string
		want   int
	}{
		{200, `{"ok":true}`, 200}, {204, ``, 200}, {200, `[1]`, 502}, {200, `not json`, 502},
		{400, `{"message":"price does not match service pricing mode"}`, 400}, {409, `{"message":"duplicate"}`, 409},
		{401, `{}`, 502}, {403, `{}`, 502}, {404, `{}`, 502}, {500, `{}`, 502}, {503, `{}`, 503},
	} {
		w := httptest.NewRecorder()
		relay(w, tc.status, []byte(tc.body), false)
		if w.Code != tc.want || w.Header().Get("Content-Type") != "application/json" {
			t.Errorf("%d %s: got %d", tc.status, tc.body, w.Code)
		}
		if tc.status == 400 && !strings.Contains(w.Body.String(), "pricing mode") {
			t.Errorf("billing message lost: %s", w.Body.String())
		}
	}
}

func TestSelfDependenciesNeverReachBilling(t *testing.T) {
	backend := identityBackend(t, "admin")
	defer backend.Close()
	billing := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { t.Errorf("billing called: %s", r.URL.Path) }))
	defer billing.Close()
	s := New(Config{IdentityUserURL: backend.URL + "/user", IdentityRestURL: backend.URL, BillingRWURL: billing.URL, BillingRWToken: "t"}, http.NotFoundHandler())
	for _, relationship := range []string{"requires", "bundles", "recommends"} {
		r := httptest.NewRequest("POST", "/catalog/v1/services/current%2Fdemo/dependencies", strings.NewReader(`{"dependencyServiceRef":"current/demo","relationship":"`+relationship+`"}`))
		r.Header.Set("Authorization", "Bearer user")
		r.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		s.Handler().ServeHTTP(w, r)
		if w.Code != http.StatusConflict {
			t.Errorf("%s: got %d %s", relationship, w.Code, w.Body.String())
		}
	}
}

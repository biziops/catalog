package catalog

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestMarketViewsUseOnlyActiveOrganization(t *testing.T) {
	user := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		io.WriteString(w, `{"id":"00000000-0000-4000-8000-000000000001"}`)
	}))
	defer user.Close()
	identity := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		io.WriteString(w, `[{"tenant_ref":"buyer","tenant_role":"admin","tenant_kind":"enterprise","is_active":true},{"tenant_ref":"other","tenant_role":"admin","tenant_kind":"enterprise","is_active":false}]`)
	}))
	defer identity.Close()
	calls := 0
	billing := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var p struct {
			Actor   string   `json:"p_actor"`
			Tenants []string `json:"p_tenants"`
			Tenant  string   `json:"p_tenant"`
		}
		if err := json.NewDecoder(r.Body).Decode(&p); err != nil {
			t.Error(err)
		}
		if p.Actor == "" || p.Tenant != "buyer" || len(p.Tenants) != 1 || p.Tenants[0] != "buyer" {
			t.Errorf("unscoped market request: %+v", p)
		}
		calls++
		io.WriteString(w, `{"items":[]}`)
	}))
	defer billing.Close()
	s := New(Config{IdentityUserURL: user.URL, IdentityRestURL: identity.URL, BillingROURL: billing.URL, BillingJWTSecret: "fixture-secret"}, http.NotFoundHandler())
	for _, path := range []string{"subscriptions", "usage", "earnings"} {
		r := httptest.NewRequest("GET", "/catalog/v1/"+path+"?tenant=other", nil)
		r.Header.Set("Authorization", "Bearer fixture")
		r.Header.Set("X-RE8CH-Tenant", "other")
		w := httptest.NewRecorder()
		s.Handler().ServeHTTP(w, r)
		if w.Code != 200 {
			t.Fatalf("%s: %d %s", path, w.Code, w.Body.String())
		}
	}
	if calls != 3 {
		t.Fatalf("expected three scoped reads, got %d", calls)
	}
}

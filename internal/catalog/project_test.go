package catalog

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestProjectRegistration(t *testing.T) {
	calls := 0
	mux := http.NewServeMux()
	mux.HandleFunc("/user", func(w http.ResponseWriter, r *http.Request) { io.WriteString(w, `{"id":"actor"}`) })
	mux.HandleFunc("/rpc/my_tenant_runtime_contexts", func(w http.ResponseWriter, r *http.Request) {
		io.WriteString(w, `[{"tenant_ref":"current","tenant_role":"operator","is_active":true}]`)
	})
	mux.HandleFunc("/rpc/identity_center", func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer user" {
			t.Error("missing session")
		}
		io.WriteString(w, `{"organizations":[{"tenantRef":"current","role":"member","permissions":[{"scopeType":"project","scopeRef":"catalog/current/tools","role":"operator"}]},{"tenantRef":"other","role":"member","permissions":[{"scopeType":"project","scopeRef":"catalog/current/wrong","role":"operator"}]}]}`)
	})
	mux.HandleFunc("/rpc/billing_catalog_service_register", func(w http.ResponseWriter, r *http.Request) { calls++; io.WriteString(w, `{"lifecycle":"paused"}`) })
	backend := httptest.NewServer(mux)
	defer backend.Close()
	s := New(Config{IdentityUserURL: backend.URL + "/user", IdentityRestURL: backend.URL, BillingRWURL: backend.URL, BillingRWToken: "test"}, http.NotFoundHandler())
	for ref, want := range map[string]int{"current/tools/demo": 200, "current/tool/demo": 403, "current/wrong/demo": 403, "other/tools/demo": 403, "current/tools/..": 403, "current/tools/a/b": 403} {
		req := httptest.NewRequest("POST", "/catalog/v1/services", strings.NewReader(`{"serviceRef":"`+ref+`","name":"Demo","endpointRef":"https://demo.example","pricingMode":"fixed"}`))
		req.Header.Set("Authorization", "Bearer user")
		req.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		s.Handler().ServeHTTP(w, req)
		if w.Code != want {
			t.Errorf("%s %d %s", ref, w.Code, w.Body.String())
		}
	}
	if calls != 1 {
		t.Fatal(calls)
	}
}

func TestRequestScopedDraft(t *testing.T) {
	mux := http.NewServeMux()
	mux.HandleFunc("/user", func(w http.ResponseWriter, r *http.Request) { io.WriteString(w, `{"id":"actor"}`) })
	mux.HandleFunc("/rpc/my_tenant_runtime_contexts", func(w http.ResponseWriter, r *http.Request) {
		io.WriteString(w, `[{"tenant_ref":"current","tenant_role":"viewer","is_active":true},{"tenant_ref":"personal","tenant_role":"admin","is_active":false}]`)
	})
	mux.HandleFunc("/rpc/billing_catalog_service_register", func(w http.ResponseWriter, r *http.Request) {
		var p struct {
			Owner  string   `json:"p_owner_tenant"`
			Manage []string `json:"p_manage_tenants"`
		}
		if json.NewDecoder(r.Body).Decode(&p) != nil || p.Owner != "personal" || len(p.Manage) != 1 || p.Manage[0] != "personal" {
			t.Error("wrong billing scope")
		}
		io.WriteString(w, `{"lifecycle":"paused"}`)
	})
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) { t.Error("unexpected endpoint", r.URL.Path) })
	backend := httptest.NewServer(mux)
	defer backend.Close()
	s := New(Config{IdentityUserURL: backend.URL + "/user", IdentityRestURL: backend.URL, BillingRWURL: backend.URL, BillingRWToken: "test"}, http.NotFoundHandler())
	for _, c := range []struct {
		org, ref string
		want     int
	}{{"personal", "personal/demo", 200}, {"current", "current/demo", 403}, {"personal", "current/demo", 403}, {"unknown", "unknown/demo", 403}} {
		req := httptest.NewRequest("POST", "/catalog/v1/services", strings.NewReader(`{"ownerTenantRef":"`+c.org+`","serviceRef":"`+c.ref+`","name":"Demo","endpointRef":"https://demo.example","pricingMode":"fixed"}`))
		req.Header.Set("Authorization", "Bearer user")
		req.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		s.Handler().ServeHTTP(w, req)
		if w.Code != c.want {
			t.Errorf("%s %s %d", c.org, c.ref, w.Code)
		}
	}
}

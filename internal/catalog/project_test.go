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

func TestPublicationStageIsolation(t *testing.T) {
	mux := http.NewServeMux()
	mux.HandleFunc("/user", func(w http.ResponseWriter, r *http.Request) { io.WriteString(w, `{"id":"actor"}`) })
	mux.HandleFunc("/rpc/my_tenant_runtime_contexts", func(w http.ResponseWriter, r *http.Request) {
		io.WriteString(w, `[{"tenant_ref":"current","tenant_role":"admin","is_active":true},{"tenant_ref":"other","tenant_role":"operator","is_active":false}]`)
	})
	mux.HandleFunc("/rpc/identity_center", func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer actor" {
			t.Error("wrong identity")
		}
		io.WriteString(w, `{"organizations":[{"tenantRef":"other","role":"member","permissions":[{"scopeType":"project","scopeRef":"catalog/other/demo","role":"operator"},{"scopeType":"project","scopeRef":"catalog/other/demo/interfaces","role":"operator"},{"scopeType":"project","scopeRef":"catalog/other/pricing/price","role":"operator"},{"scopeType":"project","scopeRef":"catalog/other/public/publish","role":"operator"}]}]}`)
	})
	mux.HandleFunc("/rpc/", func(w http.ResponseWriter, r *http.Request) {
		var p map[string]any
		if err := json.NewDecoder(r.Body).Decode(&p); err != nil {
			t.Error(err)
			return
		}
		key := "p_manage_tenants"
		if r.URL.Path == "/rpc/billing_service_publish" {
			key = "p_tenants"
		}
		refs, ok := p[key].([]any)
		if !ok || len(refs) != 1 || refs[0] != "other" || p["p_actor"] != "actor" {
			t.Errorf("unexpected RPC %s %v", r.URL, p)
		}
		io.WriteString(w, `{}`)
	})
	backend := httptest.NewServer(mux)
	defer backend.Close()
	s := New(Config{IdentityUserURL: backend.URL + "/user", IdentityRestURL: backend.URL, BillingRWURL: backend.URL, BillingRWToken: "test"}, http.NotFoundHandler())
	for _, tc := range []struct{ verb, path, project, body string }{
		{"PUT", "interfaces", "demo", `{"interfaces":[{"method":"GET","path":"/v1/items"}]}`},
		{"POST", "prices", "pricing", `{"fixedAmountMinor":12,"sourceRef":"test"}`},
		{"POST", "publish", "public", `{}`},
	} {
		for _, project := range []string{"demo", "pricing", "public", "missing"} {
			req := httptest.NewRequest(tc.verb, "/catalog/v1/services/other%2F"+project+"%2Fapp/"+tc.path+"?ownerTenantRef=other", strings.NewReader(tc.body))
			req.Header.Set("Authorization", "Bearer actor")
			req.Header.Set("Content-Type", "application/json")
			w := httptest.NewRecorder()
			s.Handler().ServeHTTP(w, req)
			want := 403
			if tc.project == project {
				want = 200
			}
			if w.Code != want {
				t.Errorf("%s %s got %d want %d %s", project, tc.path, w.Code, want, w.Body.String())
			}
		}
	}
}

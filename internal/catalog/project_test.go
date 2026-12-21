package catalog

import (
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

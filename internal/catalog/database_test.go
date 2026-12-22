package catalog

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestDatabaseProvision(t *testing.T) {
	id := identityBackend(t, "admin")
	defer id.Close()
	s := New(Config{BillingROURL: "https://billing.test", BillingROToken: "test", IdentityUserURL: id.URL + "/user", IdentityRestURL: id.URL}, http.NotFoundHandler())
	step := 0
	s.client.Transport = runtimeTransport(func(req *http.Request) (*http.Response, error) {
		if req.URL.String() == "https://billing.test/rpc/billing_services_list" {
			return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(`{"items":[{"service_ref":"current/demo/api","owner_tenant_ref":"current"}]}`))}, nil
		}
		if req.URL.String() != tenantEndpoint {
			return http.DefaultTransport.RoundTrip(req)
		}
		if req.Header.Get("X-Catalog-Service-Ref") != "current/demo/api" || req.Header.Get("Authorization") != "Bearer caller" {
			t.Fatal("unverified scope")
		}
		var rpc struct {
			Params struct {
				Name      string
				Arguments map[string]any
			}
		}
		if err := json.NewDecoder(req.Body).Decode(&rpc); err != nil {
			t.Fatal(err)
		}
		if rpc.Params.Name == "service_database_query" && step == 4 {
			if len(rpc.Params.Arguments) != 1 || rpc.Params.Arguments["query"] != "select 1" {
				t.Fatal("unexpected SQL arguments")
			}
			step++
			return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(`{"id":1,"jsonrpc":"2.0","result":{"structuredContent":{"columns":["n"],"rows":[[1]],"rowCount":1,"truncated":false,"private":"hidden"}}}`))}, nil
		}
		want := []string{"service_instance_list", "service_instance_plan", "service_instance_create", "service_instance_list"}
		if step >= len(want) || rpc.Params.Name != want[step] {
			t.Fatal(rpc.Params.Name, step)
		}
		out := []string{`{"tenantRef":"current","instances":[]}`, `{"decision":"preview","intent":{"adapter":"pigsty-postgresql","accessUnit":"DatabaseRoleSchema"},"tenantRef":"current","resourceRef":"service://current/` + databaseInstance("current/demo/api") + `","requestHash":"sha256:` + strings.Repeat("a", 64) + `"}`, `{"status":"pending"}`, `{"tenantRef":"current","instances":[{"metadata":{"name":"` + databaseInstance("current/demo/api") + `","generation":1},"spec":{"tenantRef":"current","plan":"standard","parameters":{"storageGiB":1},"serviceClass":"database.postgresql.shared.v1","lifecycle":"Requested"},"status":{"phase":"Ready","observedGeneration":1,"access":{"storageGiB":1,"credentialVerified":true,"pullCredentialVerified":true,"token":"private"}}}]}`}[step]
		if step == 2 && rpc.Params.Arguments["idempotency_key"] != "catalog-"+strings.Repeat("a", 64) {
			t.Fatal("bad plan key")
		}
		step++
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(`{"id":1,"jsonrpc":"2.0","result":{"structuredContent":` + out + `}}`))}, nil
	})
	for _, code := range []int{202, 200} {
		req := httptest.NewRequest("POST", "/catalog/v1/runtime/database", strings.NewReader(`{"storageGiB":1,"serviceRef":"current/demo/api"}`))
		req.Header.Set("Authorization", "Bearer caller")
		req.Header.Set("X-Catalog-Service-Ref", "other/demo/api")
		req.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		s.database(w, req)
		if (code == 200 && !strings.Contains(w.Body.String(), `"ready":true`)) || w.Code != code || strings.Contains(w.Body.String(), "private") {
			t.Fatal(w.Code, w.Body.String())
		}
	}
	for _, tc := range []struct {
		body string
		code int
	}{
		{`{"serviceRef":"current/demo/api","query":"select 1","role":"admin"}`, 400},
		{`{"serviceRef":"current/demo/api","query":"select 1"}`, 200},
	} {
		req := httptest.NewRequest("POST", "/catalog/v1/runtime/database/query", strings.NewReader(tc.body))
		req.Header.Set("Authorization", "Bearer caller")
		req.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		s.databaseQuery(w, req)
		if w.Code != tc.code || strings.Contains(w.Body.String(), "private") {
			t.Fatal(w.Code, w.Body.String())
		}
	}
	if step != 5 {
		t.Fatal(step)
	}
}

package catalog

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestPausedDraftReplay(t *testing.T) {
	id := identityBackend(t, "admin")
	defer id.Close()
	row := workloadObject{"service_ref": "current/demo/api", "owner_tenant_ref": "current", "name": "Demo", "description": "", "pricing_mode": "fixed", "endpoint_ref": "https://demo.apps.re8ch.com", "lifecycle": "paused", "service_kind": "software", "can_manage": true}
	billing := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/rpc/billing_catalog_service_register":
			w.WriteHeader(409)
			io.WriteString(w, `{"code":"23505"}`)
		case "/rpc/billing_services_list":
			json.NewEncoder(w).Encode(workloadObject{"items": []any{row}})
		default:
			t.Errorf("unexpected request %s", r.URL.Path)
		}
	}))
	defer billing.Close()
	s := New(Config{IdentityUserURL: id.URL + "/user", IdentityRestURL: id.URL, BillingROURL: billing.URL, BillingRWURL: billing.URL, BillingROToken: "test", BillingRWToken: "test"}, http.NotFoundHandler())
	call := func(code int) {
		r := httptest.NewRequest("POST", "/catalog/v1/services", strings.NewReader(`{"serviceRef":"current/demo/api","name":"Demo","endpointRef":"https://demo.apps.re8ch.com","pricingMode":"fixed"}`))
		r.Header.Set("Authorization", "Bearer caller")
		r.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		s.Handler().ServeHTTP(w, r)
		if w.Code != code || code == 200 && !strings.Contains(w.Body.String(), "paused") {
			t.Fatal(w.Code, w.Body.String())
		}
	}
	call(200)
	for k, v := range row {
		row[k] = "different"
		call(409)
		row[k] = v
	}
}
func TestBuildDiagnostics(t *testing.T) {
	id := "op_" + strings.Repeat("a", 32)
	data := workloadObject{"operationId": id, "target": "current/demo/api:v1", "state": "Failed", "stage": "push", "reason": "BuildRegistryAuthorizationDenied", "logs": "private"}
	out, e := buildResponse(data, "current/demo/api", "demo/api", id)
	if e != nil || len(out) != 5 || out["reason"] != data["reason"] || out["stage"] != "push" {
		t.Fatal(out)
	}
	data["reason"] = "private"
	data["stage"] = "private"
	out, e = buildResponse(data, "current/demo/api", "demo/api", id)
	if e != nil || len(out) != 3 {
		t.Fatal(out)
	}
}
func TestExposureBinding(t *testing.T) {
	s := New(Config{}, http.NotFoundHandler())
	url := "https://acme-demo.apps.re8ch.com"
	s.client.Transport = runtimeTransport(func(req *http.Request) (*http.Response, error) {
		var rpc struct {
			Params struct {
				Name      string
				Arguments workloadObject
			}
		}
		json.NewDecoder(req.Body).Decode(&rpc)
		if rpc.Params.Name != "tenant_exposure_create" || rpc.Params.Arguments["service"] != "demo" || rpc.Params.Arguments["port"] != 80.0 || req.Header.Get("X-Catalog-Service-Ref") != "acme/team/demo" {
			t.Fatal(rpc)
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(`{"jsonrpc":"2.0","id":1,"result":{"structuredContent":{"tenantRef":"acme","applied":true,"namespace":"acme-default","name":"demo","url":"` + url + `"}}}`))}, nil
	})
	req := httptest.NewRequest("POST", "/", nil)
	req.Header.Set("Authorization", "Bearer caller")
	if got, e := s.exposeWorkload(req, "acme", "acme/team/demo", "acme-default", "demo"); e != nil || got != url {
		t.Fatal(got, e)
	}
	url = "https://other.apps.re8ch.com"
	if _, e := s.exposeWorkload(req, "acme", "acme/team/demo", "acme-default", "demo"); e == nil {
		t.Fatal("unexpected endpoint accepted")
	}
}

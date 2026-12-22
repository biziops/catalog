package catalog

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

type runtimeTransport func(*http.Request) (*http.Response, error)

func (t runtimeTransport) RoundTrip(r *http.Request) (*http.Response, error) { return t(r) }
func TestTenantToolThroughCatalog(t *testing.T) {
	id := identityBackend(t, "admin")
	defer id.Close()
	s := New(Config{BillingROURL: "https://billing.test", BillingROToken: "test", IdentityUserURL: id.URL + "/user", IdentityRestURL: id.URL}, http.NotFoundHandler())
	calls := 0
	s.client.Transport = runtimeTransport(func(req *http.Request) (*http.Response, error) {
		if req.URL.String() == "https://billing.test/rpc/billing_services_list" {
			return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(`{"items":[{"service_ref":"current/demo/api","owner_tenant_ref":"current"}]}`))}, nil
		}
		if req.URL.String() == workerURL {
			if req.Header.Get("Authorization") != "Bearer caller" {
				t.Fatal("missing caller")
			}
			callback := httptest.NewRequest("POST", "/catalog/v1/builds/authorize", req.Body)
			callback.Header = req.Header.Clone()
			w := httptest.NewRecorder()
			s.Handler().ServeHTTP(w, callback)
			var payload workloadObject
			if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &payload) != nil || payload["context"] != "inline" || payload["sign"] != true || payload["scan"] != true || !strings.HasPrefix(payload["target"].(string), "current/demo/api:src-") {
				t.Fatal(w.Code, w.Body.String())
			}
			return &http.Response{StatusCode: 202, Body: io.NopCloser(strings.NewReader(`{"operationId":"op_0123456789abcdef0123456789abcdef","target":"current/demo/api:tag","state":"Pending","token":"private"}`))}, nil
		}
		if req.URL.String() != tenantEndpoint {
			return http.DefaultTransport.RoundTrip(req)
		}
		if req.Header.Get("X-RE8CH-Tenant") != "current" || req.Header.Get("Authorization") != "Bearer caller" {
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
		calls++
		out := `{"tenantRef":"current","nativeAccess":true,"readyNamespaces":["current-default"],"capabilities":[{"id":"workload","canWrite":true}]}`
		switch rpc.Params.Name {
		case "tenant_self_service_capabilities":
		case "service_instance_list":
			out = `{"tenantRef":"current","instances":[{"metadata":{"generation":1},"spec":{"tenantRef":"current","serviceClass":"registry.harbor.v1","plan":"build-push","lifecycle":"Requested","parameters":{"project":"current"}},"status":{"phase":"Ready","observedGeneration":1,"access":{"project":"current","credentialVerified":true,"robotCredentialRef":"credential://harbor/current/1234567890abcdef1234567890abcdef"}}}]}`
		default:
			t.Fatal("unexpected tool")
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(`{"id":1,"jsonrpc":"2.0","result":{"structuredContent":` + out + `}}`))}, nil
	})
	for _, v := range []struct{ path, method, body, expect string }{
		{"runtime", "GET", "", "current-default"},
		{"runtime", "POST", `{"serviceRef":"current/demo/api"}`, `"ready":true`},
		{"builds", "POST", `{"serviceRef":"current/demo/api","files":{"Dockerfile":"FROM scratch"}}`, "Pending"},
	} {
		r := httptest.NewRequest(v.method, "/catalog/v1/"+v.path, strings.NewReader(v.body))
		r.Header.Set("Authorization", "Bearer caller")
		r.Header.Set("Content-Type", "application/json")
		r.Header.Set("X-RE8CH-Tenant", "admin")
		w := httptest.NewRecorder()
		s.Handler().ServeHTTP(w, r)
		if w.Code != 200 || !strings.Contains(w.Body.String(), v.expect) || strings.Contains(w.Body.String(), "private") {
			t.Fatal(w.Code, w.Body.String())
		}
	}
	if calls != 3 {
		t.Fatal(calls)
	}
}
func TestRejectToolConfusion(t *testing.T) {
	s := New(Config{}, http.NotFoundHandler())
	r := httptest.NewRequest("GET", "/", nil)
	r.Header.Set("Authorization", "Bearer caller")
	for _, v := range []struct{ org, tool string }{{"admin", "runtime_image_build"}, {"tenant", "platform_kubectl_exec"}} {
		if _, err := s.tenantTool(r, v.org, "", v.tool, nil); err == nil || err.status != 403 {
			t.Fatal(v)
		}
	}
}

func TestExecutorRejectsMissingAndCrossTenantServiceScope(t *testing.T) {
	s := New(Config{}, http.NotFoundHandler())
	s.client.Transport = runtimeTransport(func(*http.Request) (*http.Response, error) { t.Fatal("unscoped call reached network"); return nil, nil })
	for _, ref := range []string{"", "other/project/api"} {
		r := httptest.NewRequest("POST", "/", nil)
		r.Header.Set("Authorization", "Bearer caller")
		if _, e := s.tenantTool(r, "current", ref, "tenant_kubernetes_apply", nil); e == nil || e.status != 403 {
			t.Fatal("unscoped call accepted")
		}
	}
}

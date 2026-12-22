package catalog

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestRegistryPrepare(t *testing.T) {
	id := identityBackend(t, "admin")
	defer id.Close()
	s := New(Config{IdentityUserURL: id.URL + "/user", IdentityRestURL: id.URL}, http.NotFoundHandler())
	step := 0
	s.client.Transport = runtimeTransport(func(req *http.Request) (*http.Response, error) {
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
		want := []string{"service_instance_list", "service_instance_plan", "service_instance_create", "service_instance_list"}
		if step >= len(want) || rpc.Params.Name != want[step] {
			t.Fatal(rpc.Params.Name, step)
		}
		out := []string{`{"tenantRef":"current","instances":[]}`, `{"decision":"preview","tenantRef":"current","resourceRef":"service://current/current-build","requestHash":"sha256:` + strings.Repeat("a", 64) + `"}`, `{"status":"pending"}`, `{"tenantRef":"current","instances":[{"metadata":{"generation":1},"spec":{"tenantRef":"current","plan":"build-push","parameters":{"project":"current"},"serviceClass":"registry.harbor.v1","lifecycle":"Requested"},"status":{"phase":"Ready","observedGeneration":1,"access":{"project":"current","credentialVerified":true,"pullCredentialVerified":true,"token":"private"}}}]}`}[step]
		if step == 2 && rpc.Params.Arguments["idempotency_key"] != "catalog-"+strings.Repeat("a", 64) {
			t.Fatal("bad plan key")
		}
		step++
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(`{"id":1,"jsonrpc":"2.0","result":{"structuredContent":` + out + `}}`))}, nil
	})
	for _, code := range []int{202, 200} {
		req := httptest.NewRequest("POST", "/catalog/v1/runtime/registry", strings.NewReader(`{"serviceRef":"current/demo/api"}`))
		req.Header.Set("Authorization", "Bearer caller")
		req.Header.Set("X-Catalog-Service-Ref", "other/demo/api")
		req.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		s.Handler().ServeHTTP(w, req)
		if w.Code != code || strings.Contains(w.Body.String(), "private") {
			t.Fatal(w.Code, w.Body.String())
		}
	}
	if step != 4 {
		t.Fatal(step)
	}
}

func TestPullInstance(t *testing.T) {
	access := workloadObject{"project": "p", "credentialVerified": true}
	row := workloadObject{"metadata": workloadObject{"name": "robot", "generation": 1.0}, "spec": workloadObject{"tenantRef": "org", "plan": "build-push", "lifecycle": "Requested", "serviceClass": "registry.harbor.v1", "parameters": workloadObject{"project": "p"}}, "status": workloadObject{"observedGeneration": 1.0, "phase": "Ready", "access": access}}
	result := workloadObject{"tenantRef": "org", "instances": []any{row}}
	if pullInstance(result, "org", "p") != "" {
		t.Fatal("push only")
	}
	access["pullCredentialVerified"] = true
	if pullInstance(result, "org", "p") != "robot" || pullInstance(result, "org", "other") != "" || pullInstance(result, "other", "p") != "" {
		t.Fatal("wrong scope")
	}
	result["instances"] = []any{row, row}
	if pullInstance(result, "org", "p") != "" {
		t.Fatal("ambiguous")
	}
}

func TestDefaultNamespaceProjection(t *testing.T) {
	if e := (*Server)(nil).bindPull(nil, "current", "current/demo/api", "other-default", ""); e == nil || e.status != 403 {
		t.Fatal("cross namespace projection")
	}
	manifest := workloadManifest("Deployment", "current-default", "current/demo/api", "demo", workloadRevision{}, nil, workloadRevision{})
	pod := manifest["spec"].(workloadObject)["template"].(workloadObject)["spec"].(workloadObject)
	if pod["imagePullSecrets"].([]any)[0].(workloadObject)["name"] != "catalog-registry-pull" {
		t.Fatal("wrong projection")
	}
}

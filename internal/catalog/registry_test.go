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

func TestSharedBuild(t *testing.T) {
	const ref = "current/demo/api"
	var inventory workloadObject
	json.Unmarshal([]byte(`{"tenantRef":"current","instances":[{"metadata":{"name":"current-build","generation":1},"spec":{"tenantRef":"current","serviceClass":"registry.harbor.v1","plan":"build-push","lifecycle":"Requested"},"status":{"phase":"Ready","observedGeneration":1,"access":{"registryMode":"shared","project":"re8ch","repositoryPrefix":"workloads/current","credentialVerified":true,"pullCredentialVerified":true,"pullSecretName":"catalog-registry-pull","pullSecretNamespace":"current-default"}}}]}`), &inventory)
	id := identityBackend(t, "admin")
	defer id.Close()
	s := New(Config{IdentityUserURL: id.URL + "/user", IdentityRestURL: id.URL, BillingROURL: "https://billing.test", BillingROToken: "test"}, http.NotFoundHandler())
	grant := true
	owner := "current"
	s.client.Transport = runtimeTransport(func(req *http.Request) (*http.Response, error) {
		var body any
		switch req.URL.String() {
		case "https://billing.test/rpc/billing_services_list":
			body = workloadObject{"items": []any{workloadObject{"service_ref": ref, "owner_tenant_ref": owner}}}
		case tenantEndpoint:
			var rpc struct{ Params struct{ Name string } }
			json.NewDecoder(req.Body).Decode(&rpc)
			var out any
			switch rpc.Params.Name {
			case "service_instance_list":
				out = inventory
			case "tenant_self_service_capabilities":
				out = workloadObject{"tenantRef": "current", "role": "operator", "grantedConsumables": []any{workloadObject{"consumableRef": "registry.harbor.v1", "canRequest": grant}}}
			default:
				t.Fatal(rpc.Params.Name)
			}
			body = workloadObject{"jsonrpc": "2.0", "id": 1, "result": workloadObject{"structuredContent": out}}
		default:
			return http.DefaultTransport.RoundTrip(req)
		}
		raw, _ := json.Marshal(body)
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(string(raw)))}, nil
	})
	call := func(want int) workloadObject {
		req := httptest.NewRequest("POST", "/catalog/v1/builds/authorize", strings.NewReader(`{"serviceRef":"current/demo/api","files":{"Dockerfile":"FROM scratch"}}`))
		req.Header.Set("Authorization", "Bearer caller")
		req.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		s.Handler().ServeHTTP(w, req)
		if w.Code != want {
			t.Fatalf("want %d received %d %s", want, w.Code, w.Body.String())
		}
		var out workloadObject
		json.Unmarshal(w.Body.Bytes(), &out)
		return out
	}
	auth := call(200)
	if _, ok := auth["credentialRef"]; ok || auth["registryMode"] != "shared" || auth["project"] != "re8ch" || !strings.HasPrefix(auth["target"].(string), "re8ch/workloads/current/demo/api:src-") {
		t.Fatal(auth)
	}
	data := workloadObject{"operationId": "op_" + strings.Repeat("a", 32), "state": "Ready", "digest": "sha256:" + strings.Repeat("b", 64), "target": auth["target"]}
	receipt, e := buildResponse(data, ref, "demo/api", "")
	if e != nil {
		t.Fatal(e)
	}
	rev := workloadRevision{Image: receipt["imageRef"].(string), Port: 8080}
	if !rev.valid(ref) || rev.valid("other/demo/api") {
		t.Fatal(rev)
	}
	if _, e = buildResponse(data, "other/demo/api", "demo/api", ""); e == nil {
		t.Fatal("foreign receipt")
	}
	owner = "other"
	call(404)
	owner = "current"
	grant = false
	call(403)
	grant = true
	inventory["instances"].([]any)[0].(workloadObject)["metadata"].(workloadObject)["generation"] = 2.0
	call(409)
}

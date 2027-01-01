package catalog

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

const ownerID = "00000000-0000-4000-8000-000000000001"

var pinnedOwnerImage = "ghcr.io/8iops/merchant-codex@sha256:" + strings.Repeat("a", 64)

func TestOwnerDisabledAndScoped(t *testing.T) {
	c := identityContext{UserID: ownerID, ActiveTenantRef: "re8ch", Memberships: []membership{{TenantRef: "re8ch", Role: "admin", Status: "active"}}}
	for _, cfg := range []Config{{}, {CodexOwnerSubjectDigest: ownerSubjectDigest(ownerID), CodexOwnerImage: "ghcr.io/8iops/merchant-codex:latest"}, {CodexOwnerSubjectDigest: ownerSubjectDigest(desktopUID), CodexOwnerImage: pinnedOwnerImage}} {
		if New(cfg, nil).ownerEnabled(c) {
			t.Fatal("unverified identity or digest")
		}
	}
	s := New(Config{CodexOwnerSubjectDigest: ownerSubjectDigest(ownerID), CodexOwnerImage: pinnedOwnerImage}, nil)
	if !s.ownerEnabled(c) {
		t.Fatal("missing owner")
	}
	c.Memberships[0].Role = "member"
	if s.ownerEnabled(c) {
		t.Fatal("wrong role")
	}
	c.Memberships[0].Role = "admin"
	c.ActiveTenantRef = "admin"
	if s.ownerEnabled(c) {
		t.Fatal("wrong active tenant")
	}
}

func TestOwnerObjects(t *testing.T) {
	objects := ownerObjects(pinnedOwnerImage)
	service := objects[0]["spec"].(workloadObject)
	if service["type"] != "ClusterIP" || len(service["ports"].([]any)) != 1 || service["ports"].([]any)[0].(workloadObject)["port"] != 5900 {
		t.Fatal("private RFB only")
	}
	spec := objects[1]["spec"].(workloadObject)
	pod := spec["template"].(workloadObject)["spec"].(workloadObject)
	if spec["replicas"] != 1 || spec["strategy"].(workloadObject)["type"] != "Recreate" || pod["automountServiceAccountToken"] != false || pod["serviceAccountName"] != "catalog-8730a939f4e5fc173bc9b708" {
		t.Fatal("owner isolation")
	}
	cs := pod["containers"].([]any)
	for i, raw := range cs {
		c := raw.(workloadObject)
		if c["image"] != pinnedOwnerImage || c["securityContext"].(workloadObject)["allowPrivilegeEscalation"] != false {
			t.Fatal("untrusted image")
		}
		mounts, _ := json.Marshal(c["volumeMounts"])
		if strings.Contains(string(mounts), "home") != (i == 0) {
			t.Fatal("owner storage leak")
		}
	}
}

func TestOwnerNativeRequests(t *testing.T) {
	for _, tc := range []struct {
		action                       string
		ready                        bool
		status, reads, plans, writes int
	}{
		{"preview", true, 200, 2, 2, 0}, {"create", true, 202, 2, 2, 2}, {"status", true, 200, 2, 0, 0}, {"create", false, 409, 0, 0, 0}, {"expose", true, 400, 0, 0, 0},
	} {
		t.Run(tc.action, func(t *testing.T) {
			s := New(Config{CodexOwnerSubjectDigest: ownerSubjectDigest(ownerID), CodexOwnerImage: pinnedOwnerImage, IdentityUserURL: "https://identity.test/user", IdentityRestURL: "https://identity.test", BillingROURL: "https://billing.test", BillingROToken: "test"}, http.NotFoundHandler())
			reads, plans, writes := 0, 0, 0
			s.client.Transport = runtimeTransport(func(req *http.Request) (*http.Response, error) {
				var data string
				switch req.URL.String() {
				case "https://identity.test/user":
					data = fmt.Sprintf(`{"id":%q}`, ownerID)
				case "https://identity.test/rpc/my_tenant_runtime_contexts":
					data = `[{"tenant_ref":"re8ch","tenant_role":"admin","is_active":true}]`
				case "https://identity.test/rpc/identity_center":
					data = `{"organizations":[]}`
				case "https://billing.test/rpc/billing_services_list":
					data = fmt.Sprintf(`{"items":[{"service_ref":%q,"owner_tenant_ref":"re8ch"}]}`, ownerService)
				case tenantEndpoint:
					if req.Header.Get("X-Catalog-Service-Ref") != ownerService || req.Header.Get("X-RE8CH-Tenant") != "re8ch" {
						t.Fatal("unbound tenant")
					}
					var rpc struct {
						Params struct {
							Name      string
							Arguments workloadObject
						}
					}
					if json.NewDecoder(req.Body).Decode(&rpc) != nil {
						t.Fatal("bad request")
					}
					out := workloadObject{"tenantRef": "re8ch", "namespace": ownerNS}
					switch rpc.Params.Name {
					case "tenant_self_service_capabilities":
						out["nativeAccess"] = tc.ready
						out["readyNamespaces"] = []string{ownerNS}
					case "tenant_kubernetes_get":
						reads++
						out["exit_code"] = 1
						out["truncated"] = false
						out["stderr"] = fmt.Sprintf("(NotFound) %q", catalogWorkloadName(ownerService))
					case "tenant_kubernetes_apply":
						apply := rpc.Params.Arguments["apply"].(bool)
						if apply {
							writes++
							if plans != 2 {
								t.Fatal("write before preview")
							}
						} else {
							plans++
						}
						out["applied"] = apply
					default:
						t.Fatal(rpc.Params.Name)
					}
					body, _ := json.Marshal(out)
					data = `{"jsonrpc":"2.0","id":1,"result":{"structuredContent":` + string(body) + `}}`
				default:
					t.Fatal(req.URL)
				}
				return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(data))}, nil
			})
			r := httptest.NewRequest("POST", "/catalog/v1/workloads/codex-owner", strings.NewReader(fmt.Sprintf(`{"serviceRef":%q,"action":%q}`, ownerService, tc.action)))
			r.Header.Set("Authorization", "Bearer caller")
			r.Header.Set("Content-Type", "application/json")
			w := httptest.NewRecorder()
			s.Handler().ServeHTTP(w, r)
			if w.Code != tc.status || reads != tc.reads || plans != tc.plans || writes != tc.writes {
				t.Fatalf("code %d %s reads/plans/writes %d/%d/%d", w.Code, w.Body.String(), reads, plans, writes)
			}
		})
	}
}

func TestOwnerReleaseBindingCannotBeOverridden(t *testing.T) {
	t.Setenv("CATALOG_CODEX_OWNER_SUBJECT", ownerID)
	t.Setenv("CATALOG_CODEX_OWNER_IMAGE", pinnedOwnerImage)
	cfg, _ := ConfigFromEnv()
	if len(cfg.CodexOwnerSubjectDigest) != 64 || cfg.CodexOwnerSubjectDigest != reviewedOwnerDigest || cfg.CodexOwnerImage != reviewedOwnerImage || !ownerImage.MatchString(cfg.CodexOwnerImage) {
		t.Fatal("release binding drift")
	}
	if New(cfg, nil).ownerEnabled(identityContext{UserID: ownerID, ActiveTenantRef: "re8ch", Memberships: []membership{{TenantRef: "re8ch", Role: "admin", Status: "active"}}}) {
		t.Fatal("arbitrary admin accepted")
	}
}

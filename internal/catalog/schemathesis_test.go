//go:build schemathesis

package catalog

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"strings"
	"testing"
)

// TestSchemathesis runs Schemathesis against the real BFF handler with disposable upstreams:
// Identity (one admin session), billing RPCs and the three resource providers. The upstreams
// accept everything, so any request the contract rejects must be rejected by the BFF itself.
//
//	SCHEMATHESIS_BIN=$(command -v schemathesis) go test -tags schemathesis -run TestSchemathesis ./internal/catalog
func TestSchemathesis(t *testing.T) {
	bin := os.Getenv("SCHEMATHESIS_BIN")
	if bin == "" {
		t.Fatal("SCHEMATHESIS_BIN is required")
	}
	const session = "fixture-admin-session"
	upstream := http.NewServeMux()
	upstream.HandleFunc("GET /user", func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer "+session {
			w.WriteHeader(http.StatusUnauthorized)
			io.WriteString(w, `{"msg":"invalid JWT"}`)
			return
		}
		io.WriteString(w, `{"id":"00000000-0000-4000-8000-000000000001"}`)
	})
	upstream.HandleFunc("POST /identity/rpc/my_tenant_runtime_contexts", func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer "+session {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		io.WriteString(w, `[{"tenant_ref":"fixture-org","tenant_role":"admin","tenant_kind":"enterprise","display_name":"Fixture","is_active":true}]`)
	})
	upstream.HandleFunc("POST /billing/rpc/{name}", func(w http.ResponseWriter, r *http.Request) {
		var payload map[string]any
		if err := json.NewDecoder(r.Body).Decode(&payload); err != nil {
			t.Errorf("billing %s received invalid JSON", r.PathValue("name"))
		}
		json.NewEncoder(w).Encode(map[string]any{"rpc": r.PathValue("name")})
	})
	upstream.HandleFunc("GET /bifurcate/api/v1/resources", func(w http.ResponseWriter, _ *http.Request) { io.WriteString(w, `[]`) })
	for _, p := range []string{"/bifurcate/api/v1/resources", "/connectool/api/v1/external-tools", "/among/api/v1/external-assets"} {
		upstream.HandleFunc("POST "+p, func(w http.ResponseWriter, _ *http.Request) {
			w.WriteHeader(http.StatusCreated)
			io.WriteString(w, `{"id":"resource-1"}`)
		})
	}
	up := httptest.NewServer(upstream)
	defer up.Close()

	server := New(Config{
		IdentityUserURL: up.URL + "/user", IdentityRestURL: up.URL + "/identity",
		BillingROURL: up.URL + "/billing", BillingRWURL: up.URL + "/billing", BillingROToken: "ro", BillingRWToken: "rw",
		BifurcateURL: up.URL + "/bifurcate", ConnecToolURL: up.URL + "/connectool", AmongClustersURL: up.URL + "/among",
		BifurcateTenantContextSecret: "context", BifurcateWriteToken: "write", QuoteFinishToken: "usage-token",
		AllowedOrigins: []string{"https://catalog.re8ch.com"},
	}, http.NotFoundHandler())
	server.client.Transport = runtimeTransport(func(req *http.Request) (*http.Response, error) {
		if req.URL.Host == strings.TrimPrefix(up.URL, "http://") {
			return http.DefaultTransport.RoundTrip(req)
		}
		if req.URL.String() != tenantEndpoint || req.Header.Get("Authorization") != "Bearer "+session || req.Header.Get("X-RE8CH-Tenant") != "fixture-org" {
			t.Errorf("unexpected upstream request to %s", req.URL.Host)
			return &http.Response{StatusCode: 403, Body: http.NoBody}, nil
		}
		var rpc struct{ Params struct{ Name string } }
		if err := json.NewDecoder(req.Body).Decode(&rpc); err != nil || rpc.Params.Name != "tenant_self_service_capabilities" {
			return &http.Response{StatusCode: 403, Body: http.NoBody}, nil
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(`{"id":1,"jsonrpc":"2.0","result":{"structuredContent":{"tenantRef":"fixture-org","nativeAccess":true,"readyNamespaces":["fixture-org-default"],"capabilities":[]}}}`))}, nil
	})
	bff := httptest.NewServer(server.Handler())
	defer bff.Close()

	args := []string{"run", "../../openapi/catalog-bff.yaml", "--url", bff.URL,
		"-H", "Authorization: Bearer " + session,
		"--checks", "all", "--phases", "examples,coverage,fuzzing", "--mode", "all",
		"--max-examples", envOr("SCHEMATHESIS_MAX_EXAMPLES", "60"), "--seed", envOr("SCHEMATHESIS_SEED", "81"),
		"--no-color"}
	if report := os.Getenv("SCHEMATHESIS_REPORT_DIR"); report != "" {
		args = append(args, "--report", "junit", "--report-dir", report)
	}
	cmd := exec.Command(bin, args...)
	cmd.Stdout, cmd.Stderr = os.Stdout, os.Stderr
	cmd.Env = append(os.Environ(), "SCHEMATHESIS_HOOKS=")
	if err := cmd.Run(); err != nil {
		t.Fatalf("schemathesis: %v", err)
	}
}

func envOr(name, fallback string) string {
	if v := strings.TrimSpace(os.Getenv(name)); v != "" {
		return v
	}
	return fallback
}

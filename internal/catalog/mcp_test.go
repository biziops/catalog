package catalog

import (
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestCatalogMCP(t *testing.T) {
	id := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer own" {
			w.WriteHeader(401)
			return
		}
		if r.Method == "GET" {
			io.WriteString(w, `{"id":"00000000-0000-4000-8000-000000000001"}`)
			return
		}
		io.WriteString(w, `[{"tenant_ref":"verified-org","tenant_role":"admin","tenant_kind":"enterprise","display_name":"Verified Org","is_active":true}]`)
	}))
	defer id.Close()
	h := New(Config{IdentityUserURL: id.URL, IdentityRestURL: id.URL}, http.NotFoundHandler()).Handler()
	metadata := httptest.NewRecorder()
	h.ServeHTTP(metadata, httptest.NewRequest("GET", metadataPath, nil))
	if metadata.Code != 200 || !strings.Contains(metadata.Body.String(), resource) {
		t.Fatal("missing MCP resource discovery")
	}
	for _, tc := range []struct {
		token, method, params, want string
		code                        int
	}{
		{"bad", "tools/list", "{}", "resource_metadata", 401},
		{"own", "initialize", `{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"test","version":"1"}}`, "biziops-catalog", 200},
		{"own", "tools/call", `{"name":"oas_updateService","arguments":{"path":{"serviceRef":"verified-org/team/demo.v1"}}}`, "error", 200},
		{"own", "tools/list", "{}", "oas_getWorkloadStatus", 200},
		{"own", "tools/list", "{}", "oas_ensureServiceDatabase", 200},
		{"own", "tools/list", "{}", "oas_queryServiceDatabase", 200},
		{"own", "tools/call", `{"name":"oas_ensureServiceDatabase","arguments":{"serviceRef":"verified-org/demo","storageGiB":1,"role":"admin"}}`, "error", 200},
		{"own", "tools/call", `{"name":"oas_getContext","arguments":{}}`, "verified-org", 200},
		{"own", "tools/call", `{"name":"oas_getContext","arguments":{"tenant":"admin"}}`, "error", 200},
	} {
		r := httptest.NewRequest("POST", resource, strings.NewReader(`{"id":1,"jsonrpc":"2.0","method":"`+tc.method+`","params":`+tc.params+`}`))
		r.Header.Set("Authorization", "Bearer "+tc.token)
		r.Header.Set("X-RE8CH-Tenant", "admin")
		r.Header.Set("Accept", "application/json, text/event-stream")
		r.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if tc.code != w.Code || !strings.Contains(w.Header().Get("WWW-Authenticate")+w.Body.String(), tc.want) {
			t.Fatalf("%s %d %.290s", tc.method, w.Code, w.Body.String())
		}
	}
}

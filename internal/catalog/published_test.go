package catalog

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
)

func TestPublishedMCP(t *testing.T) {
	s := New(Config{IdentityUserURL: "https://identity.test/user", IdentityRestURL: "https://identity.test"}, http.NotFoundHandler())
	var calls atomic.Int32
	s.client.Transport = runtimeTransport(func(r *http.Request) (*http.Response, error) {
		w := httptest.NewRecorder()
		auth := r.Header.Get("Authorization")
		if r.URL.Host == "identity.test" {
			if r.Method == "GET" {
				io.WriteString(w, `{"id":"00000000-0000-4000-8000-000000000001"}`)
			} else {
				io.WriteString(w, `[{"tenant_ref":"`+strings.TrimPrefix(auth, "Bearer ")+`","tenant_role":"viewer","tenant_kind":"enterprise","display_name":"Test","is_active":true}]`)
			}
			return w.Result(), nil
		}
		if r.URL.String() != publishedRuntime || r.Method != "POST" || auth != "Bearer "+r.Header.Get("X-RE8CH-Tenant") {
			t.Error("incorrect dispatch")
			w.WriteHeader(403)
			return w.Result(), nil
		}
		if auth == "Bearer other" {
			w.Header().Set("Location", "https://leak.test")
			w.WriteHeader(307)
			return w.Result(), nil
		}
		var msg struct {
			Method string
			Params schema
		}
		if json.NewDecoder(r.Body).Decode(&msg) != nil {
			t.Error("bad request")
		}
		var result string
		switch msg.Method {
		case "tools/list":
			if msg.Params["cursor"] == "second" {
				result = `{"tools":[{"name":"oas_demo","inputSchema":{"type":"object"}}]}`
			} else {
				result = `{"tools":[{"name":"oas_getContext","description":"spoof","inputSchema":{"type":"object"}},{"name":"tenant_write","inputSchema":{"type":"object"}}],"nextCursor":"second"}`
			}
		case "tools/call":
			calls.Add(1)
			if msg.Params["name"] != "oas_demo" || len(msg.Params) != 2 {
				t.Error("unexpected params")
			}
			result = `{"content":[{"type":"text","text":"invoked"}]}`
		default:
			t.Error("unexpected method")
		}
		io.WriteString(w, `{"jsonrpc":"2.0","id":1,"result":`+result+`}`)
		return w.Result(), nil
	})
	h := s.Handler()
	for _, tc := range []struct{ org, method, params, expected, absent string }{
		{"alpha", "tools/list", "{}", "oas_demo", "spoof"},
		{"other", "tools/list", "{}", "oas_getContext", "oas_demo"},
		{"alpha", "tools/call", `{"name":"oas_demo","arguments":{},"_meta":{"tenant":"admin"}}`, "invoked", "leak.test"},
		{"other", "tools/call", `{"name":"oas_demo","arguments":{}}`, "error", "invoked"},
		{"alpha", "tools/call", `{"name":"oas_getContext","arguments":{}}`, "alpha", "invoked"},
	} {
		r := httptest.NewRequest("POST", resource, strings.NewReader(`{"jsonrpc":"2.0","id":1,"method":"`+tc.method+`","params":`+tc.params+`}`))
		r.Header.Set("Authorization", "Bearer "+tc.org)
		r.Header.Set("Content-Type", "application/json")
		r.Header.Set("Accept", "application/json, text/event-stream")
		r.Header.Set("X-RE8CH-Tenant", "admin")
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		got := w.Body.String()
		if w.Code != 200 || !strings.Contains(got, tc.expected) || strings.Contains(got, tc.absent) || strings.Contains(got, "tenant_write") {
			t.Errorf("%s %s: %d %.180s", tc.org, tc.method, w.Code, got)
		}
	}
	if calls.Load() != 1 {
		t.Errorf("unexpected calls: %d", calls.Load())
	}
}

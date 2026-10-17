package catalog

import (
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestContextComesFromIdentityNotTenantHeader(t *testing.T) {
	identity := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer user" {
			t.Fatal("bearer not forwarded")
		}
		io.WriteString(w, `{"userId":"00000000-0000-4000-8000-000000000001","activeTenantRef":"verified-org","memberships":[{"tenantRef":"verified-org","role":"owner","status":"active"}]}`)
	}))
	defer identity.Close()
	s := New(Config{IdentityURL: identity.URL}, http.NotFoundHandler())
	r := httptest.NewRequest(http.MethodGet, "/catalog/v1/context", nil)
	r.Header.Set("Authorization", "Bearer user")
	r.Header.Set("X-RE8CH-Tenant", "forged-org")
	w := httptest.NewRecorder()
	s.Handler().ServeHTTP(w, r)
	if w.Code != 200 || !strings.Contains(w.Body.String(), "verified-org") || strings.Contains(w.Body.String(), "forged-org") {
		t.Fatalf("unexpected context response: %d %s", w.Code, w.Body.String())
	}
}

func TestMutationRequiresJSON(t *testing.T) {
	s := New(Config{}, http.NotFoundHandler())
	r := httptest.NewRequest(http.MethodPost, "/catalog/v1/services", strings.NewReader("x"))
	w := httptest.NewRecorder()
	s.Handler().ServeHTTP(w, r)
	if w.Code != http.StatusUnsupportedMediaType {
		t.Fatalf("got %d", w.Code)
	}
}

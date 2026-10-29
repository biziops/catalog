package catalog

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestBillingRPCDerivesShortLivedScopedToken(t *testing.T) {
	billing := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		parts := strings.Split(strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer "), ".")
		if len(parts) != 3 {
			t.Fatalf("expected signed JWT, got %q", r.Header.Get("Authorization"))
		}
		claimsJSON, err := base64.RawURLEncoding.DecodeString(parts[1])
		if err != nil {
			t.Fatal(err)
		}
		var claims map[string]any
		if err := json.Unmarshal(claimsJSON, &claims); err != nil {
			t.Fatal(err)
		}
		if claims["role"] != "payment_app_ro" {
			t.Fatalf("unexpected billing role: %#v", claims)
		}
		if r.Header.Get("apikey") == "" {
			t.Fatal("derived token was not sent as apikey")
		}
		io.WriteString(w, `{"items":[]}`)
	}))
	defer billing.Close()
	s := New(Config{BillingROURL: billing.URL, BillingJWTSecret: "billing-secret"}, http.NotFoundHandler())
	status, body := s.rpc(httptest.NewRequest(http.MethodGet, "/", nil), false, "billing_services_list", map[string]any{})
	if status != http.StatusOK || string(body) != `{"items":[]}` {
		t.Fatalf("unexpected billing response: %d %s", status, body)
	}
}

func TestContextComesFromIdentityNotTenantHeader(t *testing.T) {
	user := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer user" {
			t.Fatal("bearer not forwarded")
		}
		io.WriteString(w, `{"id":"00000000-0000-4000-8000-000000000001"}`)
	}))
	defer user.Close()
	organizations := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/rpc/my_tenant_runtime_contexts" || r.Method != http.MethodPost {
			t.Fatalf("unexpected organization request: %s %s", r.Method, r.URL.Path)
		}
		if r.Header.Get("Authorization") != "Bearer user" {
			t.Fatal("bearer not forwarded")
		}
		io.WriteString(w, `[{"tenant_ref":"verified-org","tenant_role":"admin","tenant_kind":"enterprise","display_name":"Verified Org","is_active":true},{"tenant_ref":"personal-user","tenant_role":"admin","tenant_kind":"personal","display_name":"Personal","is_active":false}]`)
	}))
	defer organizations.Close()
	s := New(Config{IdentityUserURL: user.URL, IdentityRestURL: organizations.URL}, http.NotFoundHandler())
	r := httptest.NewRequest(http.MethodGet, "/catalog/v1/context", nil)
	r.Header.Set("Authorization", "Bearer user")
	r.Header.Set("X-RE8CH-Tenant", "forged-org")
	w := httptest.NewRecorder()
	s.Handler().ServeHTTP(w, r)
	if w.Code != 200 || !strings.Contains(w.Body.String(), "verified-org") || !strings.Contains(w.Body.String(), "Verified Org") || strings.Contains(w.Body.String(), "forged-org") {
		t.Fatalf("unexpected context response: %d %s", w.Code, w.Body.String())
	}
}

func TestBifurcateReceivesSignedActiveOrganization(t *testing.T) {
	user := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		io.WriteString(w, `{"id":"00000000-0000-4000-8000-000000000001"}`)
	}))
	defer user.Close()
	organizations := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		io.WriteString(w, `[{"tenant_ref":"verified-org","tenant_role":"operator","tenant_kind":"enterprise","display_name":"Verified Org","is_active":true}]`)
	}))
	defer organizations.Close()
	provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("X-RE8CH-Tenant") != "verified-org" {
			t.Fatalf("unexpected tenant: %q", r.Header.Get("X-RE8CH-Tenant"))
		}
		mac := hmac.New(sha256.New, []byte("context-secret"))
		mac.Write([]byte("verified-org"))
		expected := fmt.Sprintf("sha256=%x", mac.Sum(nil))
		if r.Header.Get("X-RE8CH-Tenant-Signature") != expected {
			t.Fatalf("unexpected signature: %q", r.Header.Get("X-RE8CH-Tenant-Signature"))
		}
		if r.Header.Get("Authorization") != "Bearer provider-write" {
			t.Fatalf("unexpected provider authorization: %q", r.Header.Get("Authorization"))
		}
		w.WriteHeader(http.StatusCreated)
		io.WriteString(w, `{"id":"resource-1","owner_tenant_ref":"verified-org"}`)
	}))
	defer provider.Close()
	s := New(Config{
		IdentityUserURL: user.URL, IdentityRestURL: organizations.URL,
		BifurcateURL: provider.URL, BifurcateTenantContextSecret: "context-secret", BifurcateWriteToken: "provider-write",
	}, http.NotFoundHandler())
	r := httptest.NewRequest(http.MethodPost, "/catalog/v1/resources", strings.NewReader(`{"providerKind":"bifurcate","spec":{"name":"worker","kind":"compute"}}`))
	r.Header.Set("Authorization", "Bearer user")
	r.Header.Set("Content-Type", "application/json")
	r.Header.Set("X-RE8CH-Tenant", "forged-org")
	w := httptest.NewRecorder()
	s.Handler().ServeHTTP(w, r)
	if w.Code != http.StatusCreated || !strings.Contains(w.Body.String(), "verified-org") {
		t.Fatalf("unexpected provider response: %d %s", w.Code, w.Body.String())
	}
}

func TestBifurcateFailsClosedWithoutTenantSecret(t *testing.T) {
	user := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { io.WriteString(w, `{"id":"user"}`) }))
	defer user.Close()
	organizations := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		io.WriteString(w, `[{"tenant_ref":"verified-org","tenant_role":"operator","is_active":true}]`)
	}))
	defer organizations.Close()
	s := New(Config{IdentityUserURL: user.URL, IdentityRestURL: organizations.URL, BifurcateURL: "https://bifurcate.invalid"}, http.NotFoundHandler())
	r := httptest.NewRequest(http.MethodPost, "/catalog/v1/resources", strings.NewReader(`{"providerKind":"bifurcate","spec":{}}`))
	r.Header.Set("Authorization", "Bearer user")
	r.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	s.Handler().ServeHTTP(w, r)
	if w.Code != http.StatusServiceUnavailable {
		t.Fatalf("got %d: %s", w.Code, w.Body.String())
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

func TestCORSAllowsCatalogAndUserHubOnly(t *testing.T) {
	s := New(Config{AllowedOrigins: []string{"https://catalog.re8ch.com", "https://auth.re8ch.com"}}, http.NotFoundHandler())
	for _, origin := range []string{"https://catalog.re8ch.com", "https://auth.re8ch.com"} {
		r := httptest.NewRequest(http.MethodOptions, "/catalog/v1/earnings", nil)
		r.Header.Set("Origin", origin)
		w := httptest.NewRecorder()
		s.Handler().ServeHTTP(w, r)
		if w.Code != http.StatusNoContent || w.Header().Get("Access-Control-Allow-Origin") != origin {
			t.Fatalf("origin %s rejected: %d %q", origin, w.Code, w.Header().Get("Access-Control-Allow-Origin"))
		}
	}
	r := httptest.NewRequest(http.MethodOptions, "/catalog/v1/earnings", nil)
	r.Header.Set("Origin", "https://attacker.example")
	w := httptest.NewRecorder()
	s.Handler().ServeHTTP(w, r)
	if w.Code != http.StatusForbidden || w.Header().Get("Access-Control-Allow-Origin") != "" {
		t.Fatalf("untrusted origin allowed: %d %q", w.Code, w.Header().Get("Access-Control-Allow-Origin"))
	}
}

func TestFinishQuoteForwardsExplicitOutcome(t *testing.T) {
	user := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		io.WriteString(w, `{"id":"00000000-0000-4000-8000-000000000001"}`)
	}))
	defer user.Close()
	organizations := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		io.WriteString(w, `[{"tenant_ref":"verified-org","tenant_role":"viewer","is_active":true}]`)
	}))
	defer organizations.Close()
	billing := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/rpc/billing_service_quote_finish" {
			t.Fatalf("unexpected billing path: %s", r.URL.Path)
		}
		body, _ := io.ReadAll(r.Body)
		if !strings.Contains(string(body), `"p_quote":"quote-1"`) || !strings.Contains(string(body), `"p_success":false`) {
			t.Fatalf("unexpected billing payload: %s", body)
		}
		io.WriteString(w, `{"status":"released"}`)
	}))
	defer billing.Close()
	s := New(Config{IdentityUserURL: user.URL, IdentityRestURL: organizations.URL, BillingRWURL: billing.URL, BillingRWToken: "billing"}, http.NotFoundHandler())
	r := httptest.NewRequest(http.MethodPost, "/catalog/v1/quotes/quote-1/finish", strings.NewReader(`{"success":false,"jobRef":"job-1"}`))
	r.Header.Set("Authorization", "Bearer user")
	r.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	s.Handler().ServeHTTP(w, r)
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), "released") {
		t.Fatalf("unexpected response: %d %s", w.Code, w.Body.String())
	}
}

func TestFinishQuoteAcceptsRestrictedInternalToken(t *testing.T) {
	billing := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/rpc/billing_service_quote_finish_internal" {
			t.Fatalf("unexpected billing path: %s", r.URL.Path)
		}
		body, _ := io.ReadAll(r.Body)
		if !strings.Contains(string(body), `"p_quote":"quote-1"`) || !strings.Contains(string(body), `"p_success":true`) {
			t.Fatalf("unexpected billing payload: %s", body)
		}
		io.WriteString(w, `{"status":"settled"}`)
	}))
	defer billing.Close()
	s := New(Config{BillingRWURL: billing.URL, BillingRWToken: "billing", QuoteFinishToken: "usage-token"}, http.NotFoundHandler())
	r := httptest.NewRequest(http.MethodPost, "/catalog/v1/quotes/quote-1/finish", strings.NewReader(`{"success":true,"jobRef":"job-1","resultHash":"sha256:abc"}`))
	r.Header.Set("Authorization", "Bearer usage-token")
	r.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	s.Handler().ServeHTTP(w, r)
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), "settled") {
		t.Fatalf("unexpected response: %d %s", w.Code, w.Body.String())
	}
}

func TestFinishQuoteRequiresBooleanOutcome(t *testing.T) {
	s := New(Config{}, http.NotFoundHandler())
	r := httptest.NewRequest(http.MethodPost, "/catalog/v1/quotes/quote-1/finish", strings.NewReader(`{"success":"false","jobRef":"job-1"}`))
	r.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	s.Handler().ServeHTTP(w, r)
	if w.Code != http.StatusBadRequest {
		t.Fatalf("got %d", w.Code)
	}
}

func TestBilledServicesGroupsRateCardByServiceClass(t *testing.T) {
	mcp := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/billing/rate-card" {
			t.Fatalf("unexpected path %s", r.URL.Path)
		}
		io.WriteString(w, `{"version":"demo-1","status":"demo","mode":"showback","currency":"CNY","rates":[{"serviceClass":"a.v1","meter":"m1","unit":"u","per":1,"price":2,"billable":true},{"serviceClass":"a.v1","meter":"m2","unit":"u","per":1,"price":0,"billable":false},{"serviceClass":"b.v1","meter":"m3","unit":"u","per":1,"price":1,"billable":true}]}`)
	}))
	defer mcp.Close()
	user := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		io.WriteString(w, `{"id":"00000000-0000-4000-8000-000000000001"}`)
	}))
	defer user.Close()
	organizations := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		io.WriteString(w, `[{"tenant_ref":"acme","tenant_role":"viewer","tenant_kind":"enterprise","display_name":"Acme","is_active":true}]`)
	}))
	defer organizations.Close()
	s := New(Config{IdentityUserURL: user.URL, IdentityRestURL: organizations.URL, TenantMCPURL: mcp.URL}, http.NotFoundHandler())
	req := httptest.NewRequest(http.MethodGet, "/catalog/v1/billed-services", nil)
	req.Header.Set("Authorization", "Bearer user")
	rec := httptest.NewRecorder()
	s.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("status %d: %s", rec.Code, rec.Body)
	}
	var out struct {
		Items []struct {
			ServiceRef string
			Meters     []map[string]any
		}
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil || len(out.Items) != 2 || len(out.Items[0].Meters) != 2 {
		t.Fatalf("unexpected body %s (%v)", rec.Body, err)
	}
}

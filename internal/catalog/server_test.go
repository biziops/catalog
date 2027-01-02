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
	"reflect"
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
	backend := identityBackend(t, "admin")
	defer backend.Close()
	s := New(Config{IdentityUserURL: backend.URL + "/user", IdentityRestURL: backend.URL}, http.NotFoundHandler())
	for _, contentType := range []string{"", "text/plain", "application/jsonx"} {
		r := httptest.NewRequest(http.MethodPost, "/catalog/v1/services", strings.NewReader(`{}`))
		r.Header.Set("Authorization", "Bearer user")
		if contentType != "" {
			r.Header.Set("Content-Type", contentType)
		}
		w := httptest.NewRecorder()
		s.Handler().ServeHTTP(w, r)
		if w.Code != http.StatusUnsupportedMediaType {
			t.Fatalf("%q: got %d", contentType, w.Code)
		}
	}
}

// identityBackend answers the two Identity calls the BFF makes for every session.
func identityBackend(t *testing.T, role string) *httptest.Server {
	t.Helper()
	mux := http.NewServeMux()
	mux.HandleFunc("/user", func(w http.ResponseWriter, _ *http.Request) {
		io.WriteString(w, `{"id":"00000000-0000-4000-8000-000000000001"}`)
	})
	mux.HandleFunc("/rpc/my_tenant_runtime_contexts", func(w http.ResponseWriter, _ *http.Request) {
		fmt.Fprintf(w, `[{"tenant_ref":"current","tenant_role":%q,"is_active":true}]`, role)
	})
	return httptest.NewServer(mux)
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

// The publishing page replaces a service's interface operations with PUT from catalog.re8ch.com,
// so the preflight must allow that method.
func TestCORSPreflightAllowsInterfacePut(t *testing.T) {
	s := New(Config{AllowedOrigins: []string{"https://catalog.re8ch.com"}}, http.NotFoundHandler())
	r := httptest.NewRequest(http.MethodOptions, "/catalog/v1/services/re8ch%2Fdemo/interfaces", nil)
	r.Header.Set("Origin", "https://catalog.re8ch.com")
	r.Header.Set("Access-Control-Request-Method", http.MethodPut)
	w := httptest.NewRecorder()
	s.Handler().ServeHTTP(w, r)
	methods := strings.Split(w.Header().Get("Access-Control-Allow-Methods"), ", ")
	found := false
	for _, m := range methods {
		found = found || m == http.MethodPut
	}
	if w.Code != http.StatusNoContent || !found {
		t.Fatalf("PUT preflight rejected: %d %q", w.Code, w.Header().Get("Access-Control-Allow-Methods"))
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
		if !strings.Contains(string(body), `"p_quote":"00000000-0000-4000-8000-0000000000a1"`) || !strings.Contains(string(body), `"p_success":false`) {
			t.Fatalf("unexpected billing payload: %s", body)
		}
		io.WriteString(w, `{"status":"released"}`)
	}))
	defer billing.Close()
	s := New(Config{IdentityUserURL: user.URL, IdentityRestURL: organizations.URL, BillingRWURL: billing.URL, BillingRWToken: "billing"}, http.NotFoundHandler())
	r := httptest.NewRequest(http.MethodPost, "/catalog/v1/quotes/00000000-0000-4000-8000-0000000000a1/finish", strings.NewReader(`{"success":false,"jobRef":"job-1"}`))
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
		if !strings.Contains(string(body), `"p_quote":"00000000-0000-4000-8000-0000000000a1"`) || !strings.Contains(string(body), `"p_success":true`) {
			t.Fatalf("unexpected billing payload: %s", body)
		}
		io.WriteString(w, `{"status":"settled"}`)
	}))
	defer billing.Close()
	s := New(Config{BillingRWURL: billing.URL, BillingRWToken: "billing", QuoteFinishToken: "usage-token"}, http.NotFoundHandler())
	r := httptest.NewRequest(http.MethodPost, "/catalog/v1/quotes/00000000-0000-4000-8000-0000000000a1/finish", strings.NewReader(`{"success":true,"jobRef":"job-1","resultHash":"sha256:abc"}`))
	r.Header.Set("Authorization", "Bearer usage-token")
	r.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	s.Handler().ServeHTTP(w, r)
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), "settled") {
		t.Fatalf("unexpected response: %d %s", w.Code, w.Body.String())
	}
}

func TestFinishQuoteRequiresBooleanOutcome(t *testing.T) {
	s := New(Config{QuoteFinishToken: "usage-token"}, http.NotFoundHandler())
	for _, body := range []string{`{"success":"false","jobRef":"job-1"}`, `{"success":true,"jobRef":"job-1"}`, `{"success":false}`} {
		r := httptest.NewRequest(http.MethodPost, "/catalog/v1/quotes/00000000-0000-4000-8000-0000000000a1/finish", strings.NewReader(body))
		r.Header.Set("Content-Type", "application/json")
		r.Header.Set("Authorization", "Bearer usage-token")
		w := httptest.NewRecorder()
		s.Handler().ServeHTTP(w, r)
		if w.Code != http.StatusBadRequest {
			t.Fatalf("%s: got %d", body, w.Code)
		}
	}
	r := httptest.NewRequest(http.MethodPost, "/catalog/v1/quotes/00000000-0000-4000-8000-0000000000a1/finish", strings.NewReader(`{"success":false,"jobRef":"job-1"}`))
	r.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	s.Handler().ServeHTTP(w, r)
	if w.Code != http.StatusUnauthorized {
		t.Fatalf("anonymous finish: got %d", w.Code)
	}
}

func TestRegisterServiceUsesOnlyActiveAdminOrganization(t *testing.T) {
	for _, role := range []string{"admin", "operator", "viewer"} {
		t.Run(role, func(t *testing.T) {
			const actor = "00000000-0000-4000-8000-000000000001"
			mux := http.NewServeMux()
			mux.HandleFunc("/user", func(w http.ResponseWriter, _ *http.Request) {
				fmt.Fprintf(w, `{"id":%q}`, actor)
			})
			mux.HandleFunc("/rpc/my_tenant_runtime_contexts", func(w http.ResponseWriter, _ *http.Request) {
				fmt.Fprintf(w, `[{"tenant_ref":"other","tenant_role":"admin","is_active":false},{"tenant_ref":"current","tenant_role":%q,"is_active":true}]`, role)
			})
			mux.HandleFunc("POST /rpc/billing_catalog_service_register", func(w http.ResponseWriter, r *http.Request) {
				if role != "admin" {
					t.Errorf("unexpected billing write for %s", role)
				}
				var payload map[string]any
				if err := json.NewDecoder(r.Body).Decode(&payload); err != nil {
					t.Error(err)
				}
				want := map[string]any{
					"p_actor": actor, "p_manage_tenants": []any{"current"}, "p_owner_tenant": "current",
					"p_service_ref": "demo", "p_name": "Demo", "p_description": "Example",
					"p_endpoint_ref": "endpoint", "p_pricing_mode": "fixed",
				}
				if !reflect.DeepEqual(payload, want) {
					t.Errorf("unexpected registration payload: %#v", payload)
				}
				io.WriteString(w, `{"registered":true}`)
			})
			backend := httptest.NewServer(mux)
			defer backend.Close()
			s := New(Config{IdentityUserURL: backend.URL + "/user", IdentityRestURL: backend.URL, BillingRWURL: backend.URL, BillingRWToken: "test"}, http.NotFoundHandler())
			body := `{"serviceRef":"demo","name":"Demo","description":"Example","endpointRef":"endpoint","pricingMode":"fixed"}`
			r := httptest.NewRequest(http.MethodPost, "/catalog/v1/services", strings.NewReader(body))
			r.Header.Set("Authorization", "Bearer user")
			r.Header.Set("Content-Type", "application/json")
			r.Header.Set("X-RE8CH-Tenant", "other")
			w := httptest.NewRecorder()
			s.Handler().ServeHTTP(w, r)
			if role == "admin" {
				if w.Code != http.StatusOK || w.Body.String() != `{"registered":true}` {
					t.Fatalf("unexpected registration response: %d %s", w.Code, w.Body.String())
				}
			} else if w.Code != http.StatusForbidden {
				t.Fatalf("expected forbidden, got %d %s", w.Code, w.Body.String())
			}
		})
	}
}

func TestPutInterfacesUsesOnlyActiveAdminOrganization(t *testing.T) {
	for _, role := range []string{"admin", "viewer"} {
		t.Run(role, func(t *testing.T) {
			const actor = "00000000-0000-4000-8000-000000000001"
			mux := http.NewServeMux()
			mux.HandleFunc("/user", func(w http.ResponseWriter, _ *http.Request) { fmt.Fprintf(w, `{"id":%q}`, actor) })
			mux.HandleFunc("/rpc/my_tenant_runtime_contexts", func(w http.ResponseWriter, _ *http.Request) {
				fmt.Fprintf(w, `[{"tenant_ref":"other","tenant_role":"admin","is_active":false},{"tenant_ref":"current","tenant_role":%q,"is_active":true}]`, role)
			})
			mux.HandleFunc("POST /rpc/billing_service_interfaces_set", func(w http.ResponseWriter, r *http.Request) {
				if role != "admin" {
					t.Errorf("unexpected billing write for %s", role)
				}
				var payload map[string]any
				if err := json.NewDecoder(r.Body).Decode(&payload); err != nil {
					t.Error(err)
				}
				want := map[string]any{
					"p_actor": actor, "p_manage_tenants": []any{"current"}, "p_service_ref": "current/demo",
					"p_interfaces": []any{map[string]any{"method": "GET", "path": "/v1/items"}}, "p_source": "https://demo.apps.re8ch.com/openapi.json",
				}
				if !reflect.DeepEqual(payload, want) {
					t.Errorf("unexpected interfaces payload: %#v", payload)
				}
				io.WriteString(w, `{"service_ref":"current/demo"}`)
			})
			backend := httptest.NewServer(mux)
			defer backend.Close()
			s := New(Config{IdentityUserURL: backend.URL + "/user", IdentityRestURL: backend.URL, BillingRWURL: backend.URL, BillingRWToken: "test"}, http.NotFoundHandler())
			body := `{"interfaces":[{"method":"GET","path":"/v1/items"}],"source":"https://demo.apps.re8ch.com/openapi.json"}`
			r := httptest.NewRequest(http.MethodPut, "/catalog/v1/services/current%2Fdemo/interfaces", strings.NewReader(body))
			r.Header.Set("Authorization", "Bearer user")
			r.Header.Set("Content-Type", "application/json")
			w := httptest.NewRecorder()
			s.Handler().ServeHTTP(w, r)
			if role == "admin" && w.Code != http.StatusOK {
				t.Fatalf("unexpected response: %d %s", w.Code, w.Body.String())
			}
			if role != "admin" && w.Code != http.StatusForbidden {
				t.Fatalf("expected forbidden, got %d %s", w.Code, w.Body.String())
			}
		})
	}
}

func TestCatalogManagementRPCs(t *testing.T) {
	const actor = "00000000-0000-4000-8000-000000000001"
	for _, tc := range []struct {
		method, suffix, rpc, key, body string
		status                         int
	}{
		{"PATCH", "", "billing_service_update", "p_manage_tenants", `{"name":"Demo","description":"","endpointRef":"https://demo.example","pricingMode":"fixed","lifecycle":"paused"}`, 200},
		{"PATCH", "", "", "", `{"name":"Demo","endpointRef":"https://demo.example","pricingMode":"fixed","lifecycle":"published"}`, 400},
		{"POST", "/prices", "", "", `{"fixedAmountMinor":-1,"sourceRef":"catalog/demo"}`, 400},
		{"POST", "/publish", "", "", `{"healthy":true}`, 400},
		{"POST", "/prices", "billing_service_publish_price", "p_manage_tenants", `{"fixedAmountMinor":0,"components":[],"sourceRef":"catalog/demo"}`, 200},
		{"POST", "/prices", "billing_service_publish_price", "p_manage_tenants", `{"fixedAmountMinor":12,"sourceRef":"catalog/demo"}`, 200},
		{"POST", "/prices", "", "", `{"p_pricing_admin":true,"p_manage_tenants":["other"],"fixedAmountMinor":12,"sourceRef":"catalog/demo"}`, 400},
		{"POST", "/dependencies", "billing_service_dependency_put", "p_manage_tenants", `{"dependencyServiceRef":"other/read","relationship":"requires"}`, 200},
		{"POST", "/publish", "billing_service_publish", "p_tenants", `{}`, 200},
		{"POST", "/publish", "", "", `{"p_tenants":["other"]}`, 400},
		{"POST", "/prices", "", "", "{", 400},
		{"POST", "/dependencies", "", "", "null", 400},
	} {
		for _, role := range []string{"admin", "operator"} {
			t.Run(tc.method+tc.suffix+role, func(t *testing.T) {
				mux := http.NewServeMux()
				mux.HandleFunc("/user", func(w http.ResponseWriter, r *http.Request) { fmt.Fprintf(w, `{"id":%q}`, actor) })
				mux.HandleFunc("/rpc/my_tenant_runtime_contexts", func(w http.ResponseWriter, r *http.Request) {
					fmt.Fprintf(w, `[{"tenant_ref":"other","tenant_role":"admin","is_active":false},{"tenant_ref":"current","tenant_role":%q,"is_active":true}]`, role)
				})
				mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
					if role != "admin" || tc.rpc == "" || r.URL.Path != "/rpc/"+tc.rpc {
						t.Errorf("unexpected write %s", r.URL.Path)
						http.Error(w, "unexpected", 500)
						return
					}
					var payload map[string]any
					if err := json.NewDecoder(r.Body).Decode(&payload); err != nil {
						t.Error(err)
					}
					if payload["p_actor"] != actor || payload["p_service_ref"] != "current/demo.v1" || !reflect.DeepEqual(payload[tc.key], []any{"current"}) {
						t.Errorf("unexpected payload %v", payload)
					}
					for _, k := range []string{"p_manage_tenants", "p_tenants"} {
						if _, ok := payload[k]; k != tc.key && ok {
							t.Errorf("unexpected %s", k)
						}
					}
					if tc.suffix == "/prices" && (payload["p_pricing_admin"] != false || payload["p_fixed_amount_minor"] != map[bool]float64{true: 0, false: 12}[strings.Contains(tc.body, `"fixedAmountMinor":0`)]) {
						t.Error("invalid pricing parameters")
					}
					io.WriteString(w, `{"ok":true}`)
				})
				backend := httptest.NewServer(mux)
				defer backend.Close()
				s := New(Config{IdentityUserURL: backend.URL + "/user", IdentityRestURL: backend.URL, BillingRWURL: backend.URL, BillingRWToken: "test"}, http.NotFoundHandler())
				req := httptest.NewRequest(tc.method, "/catalog/v1/services/current%2Fdemo.v1"+tc.suffix, strings.NewReader(tc.body))
				req.Header.Set("Content-Type", "application/json")
				req.Header.Set("Authorization", "Bearer user")
				req.Header.Set("X-RE8CH-Tenant", "other")
				w := httptest.NewRecorder()
				s.Handler().ServeHTTP(w, req)
				want := tc.status
				if role != "admin" {
					want = 403
				}
				if w.Code != want {
					t.Fatalf("status %d, want %d: %s", w.Code, want, w.Body.String())
				}
			})
		}
	}
}

func TestReservedBuildMethodAndWorkloadBinding(t *testing.T) {
	mux := http.NewServeMux()
	mux.HandleFunc("/user", func(w http.ResponseWriter, r *http.Request) { io.WriteString(w, `{"id":"actor"}`) })
	mux.HandleFunc("/rpc/my_tenant_runtime_contexts", func(w http.ResponseWriter, r *http.Request) {
		io.WriteString(w, `[{"tenant_ref":"current","tenant_role":"admin","is_active":true}]`)
	})
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) { t.Errorf("unexpected upstream %s", r.URL.Path) })
	backend := httptest.NewServer(mux)
	defer backend.Close()
	s := New(Config{IdentityUserURL: backend.URL + "/user", IdentityRestURL: backend.URL, BillingRWURL: backend.URL, BillingRWToken: "test"}, http.NotFoundHandler())
	for _, tc := range []struct {
		method, path, body string
		want               int
	}{
		{"GET", "builds/authorize", "", 405},
		{"HEAD", "builds/authorize", "", 405},
		{"GET", "builds/invalid", "", 400},
		{"POST", "workloads/deploy", `{"serviceRef":"current/tools/demo","namespace":"current","image":"broken","port":8080}`, 400},
		{"POST", "workloads/deploy", `{"serviceRef":"current/tools/demo","namespace":"current","image":"registry.re8ch.com/current/tools/demo@sha256:` + strings.Repeat("a", 64) + `","port":8080,"metricsPort":8080}`, 400},
		{"POST", "workloads/deploy", `{"serviceRef":"current/tools/demo","namespace":"current","image":"registry.re8ch.com/current/tools/other@sha256:` + strings.Repeat("a", 64) + `","port":8080}`, 409},
	} {
		req := httptest.NewRequest(tc.method, "/catalog/v1/"+tc.path, strings.NewReader(tc.body))
		req.Header.Set("Authorization", "Bearer actor")
		req.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		s.Handler().ServeHTTP(w, req)
		if w.Code != tc.want || tc.want == 405 && w.Header().Get("Allow") != "POST" {
			t.Errorf("%s %s got %d want %d %s", tc.method, tc.path, w.Code, tc.want, w.Body.String())
		}
	}
}

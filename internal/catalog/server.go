package catalog

import (
	"bytes"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"strings"
	"time"
)

type Config struct {
	CodexOwnerSubject, CodexOwnerImage                string
	IdentityUserURL, IdentityRestURL                  string
	BillingROURL, BillingRWURL                        string
	BillingROToken, BillingRWToken                    string
	BillingJWTSecret                                  string
	BifurcateURL, ConnecToolURL, AmongClustersURL     string
	BifurcateTenantContextSecret, BifurcateWriteToken string
	QuoteFinishToken                                  string
	AllowedOrigins                                    []string
}

type Server struct {
	cfg    Config
	client *http.Client
	static http.Handler
}
type membership struct {
	TenantRef string `json:"tenantRef"`
	Role      string `json:"role"`
	Status    string `json:"status"`
	Kind      string `json:"kind,omitempty"`
	Name      string `json:"displayName,omitempty"`
}
type identityContext struct {
	UserID          string       `json:"userId"`
	ActiveTenantRef string       `json:"activeTenantRef"`
	Memberships     []membership `json:"memberships"`
}

func New(cfg Config, static http.Handler) *Server {
	return &Server{cfg: cfg, client: &http.Client{Timeout: 10 * time.Second}, static: static}
}

func ConfigFromEnv() Config {
	return Config{
		IdentityUserURL: env("IDENTITY_USER_URL", "http://supabase-identity-auth.supabase-identity.svc:9999/user"),
		IdentityRestURL: env("IDENTITY_REST_URL", "http://supabase-identity-rest-ro.supabase-identity.svc:3000"),
		BillingROURL:    os.Getenv("BILLING_RO_URL"), BillingRWURL: os.Getenv("BILLING_RW_URL"),
		BillingROToken: os.Getenv("BILLING_RO_TOKEN"), BillingRWToken: os.Getenv("BILLING_RW_TOKEN"),
		BillingJWTSecret: os.Getenv("BILLING_JWT_SECRET"),
		BifurcateURL:     os.Getenv("BIFURCATE_URL"), ConnecToolURL: os.Getenv("CONNECTOOL_URL"), AmongClustersURL: os.Getenv("AMONG_CLUSTERS_URL"),
		BifurcateTenantContextSecret: os.Getenv("BIFURCATE_TENANT_CONTEXT_SECRET"), BifurcateWriteToken: os.Getenv("BIFURCATE_WRITE_TOKEN"),
		CodexOwnerSubject: os.Getenv("CATALOG_CODEX_OWNER_SUBJECT"), CodexOwnerImage: os.Getenv("CATALOG_CODEX_OWNER_IMAGE"),
		QuoteFinishToken: os.Getenv("BILLING_USAGE_TOKEN"),
		AllowedOrigins:   splitOrigins(env("CATALOG_ORIGINS", "https://catalog.re8ch.com,https://auth.re8ch.com")),
	}
}

// Handler serves the BFF routes in routes() and, for every other path, the static site.
func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()
	routes := s.routes()
	for _, rt := range routes {
		mux.HandleFunc(rt.Method+" "+rt.Path, rt.handler)
	}
	s.mountMCP(mux, routes)
	fallback := methodFallback(routes)
	mux.HandleFunc("/catalog/v1/", fallback)
	mux.HandleFunc("/healthz", fallback)
	mux.Handle("/", s.static)
	return security(mux, s.cfg.AllowedOrigins)
}

func env(name, fallback string) string {
	if value := os.Getenv(name); value != "" {
		return value
	}
	return fallback
}

func splitOrigins(value string) []string {
	var origins []string
	for _, origin := range strings.Split(value, ",") {
		if origin = strings.TrimSpace(origin); origin != "" {
			origins = append(origins, origin)
		}
	}
	return origins
}

func security(next http.Handler, allowedOrigins []string) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Referrer-Policy", "same-origin")
		w.Header().Set("Content-Security-Policy", "default-src 'self'; connect-src 'self' https://db-ro.re8ch.com https://db-rw.re8ch.com; style-src 'self' 'unsafe-inline'")
		origin := r.Header.Get("Origin")
		allowed := false
		for _, candidate := range allowedOrigins {
			if origin == candidate {
				allowed = true
				break
			}
		}
		if allowed {
			w.Header().Set("Access-Control-Allow-Origin", origin)
			w.Header().Set("Access-Control-Allow-Headers", "Authorization, Content-Type, Idempotency-Key")
			w.Header().Set("Access-Control-Allow-Methods", "GET, POST, PATCH, PUT, OPTIONS")
			w.Header().Set("Vary", "Origin")
		}
		if r.Method == http.MethodOptions {
			if !allowed {
				write(w, 403, map[string]string{"error": "origin denied"})
				return
			}
			w.WriteHeader(http.StatusNoContent)
			return
		}
		next.ServeHTTP(w, r)
	})
}

// identity resolves the caller from their User Hub session and the organization authority.
// Errors carry the status the BFF answers with: 401 for a missing or rejected session,
// 403 when the session has no active organization, 502/503 when an upstream fails.
func (s *Server) identity(r *http.Request) (identityContext, *apiError) {
	if id, ok := r.Context().Value(mcpCaller{}).(verifiedCaller); ok {
		return id.identityContext, nil
	}
	bearer := r.Header.Get("Authorization")
	if !strings.HasPrefix(bearer, "Bearer ") || strings.TrimSpace(strings.TrimPrefix(bearer, "Bearer ")) == "" {
		return identityContext{}, fail(401, "authentication required")
	}
	userReq, err := http.NewRequestWithContext(r.Context(), http.MethodGet, s.cfg.IdentityUserURL, nil)
	if err != nil {
		return identityContext{}, fail(503, "identity configuration invalid")
	}
	userReq.Header.Set("Authorization", bearer)
	userResp, err := s.client.Do(userReq)
	if err != nil {
		return identityContext{}, fail(502, "identity unavailable")
	}
	defer userResp.Body.Close()
	switch {
	case userResp.StatusCode == http.StatusUnauthorized || userResp.StatusCode == http.StatusForbidden:
		return identityContext{}, fail(401, "identity rejected session")
	case userResp.StatusCode != http.StatusOK:
		return identityContext{}, fail(502, "identity unavailable")
	}
	var user struct {
		ID string `json:"id"`
	}
	if json.NewDecoder(io.LimitReader(userResp.Body, 1<<20)).Decode(&user) != nil || user.ID == "" {
		return identityContext{}, fail(502, "invalid identity session")
	}
	contextURL := strings.TrimRight(s.cfg.IdentityRestURL, "/") + "/rpc/my_tenant_runtime_contexts"
	contextReq, err := http.NewRequestWithContext(r.Context(), http.MethodPost, contextURL, strings.NewReader("{}"))
	if err != nil {
		return identityContext{}, fail(503, "identity configuration invalid")
	}
	contextReq.Header.Set("Authorization", bearer)
	contextReq.Header.Set("Content-Type", "application/json")
	contextReq.Header.Set("Accept", "application/json")
	contextResp, err := s.client.Do(contextReq)
	if err != nil {
		return identityContext{}, fail(502, "organization authority unavailable")
	}
	defer contextResp.Body.Close()
	switch {
	case contextResp.StatusCode == http.StatusUnauthorized || contextResp.StatusCode == http.StatusForbidden:
		return identityContext{}, fail(401, "organization authority rejected session")
	case contextResp.StatusCode != http.StatusOK:
		return identityContext{}, fail(502, "organization authority unavailable")
	}
	var rows []struct {
		TenantRef string `json:"tenant_ref"`
		Role      string `json:"tenant_role"`
		Kind      string `json:"tenant_kind"`
		Name      string `json:"display_name"`
		Active    bool   `json:"is_active"`
	}
	if json.NewDecoder(io.LimitReader(contextResp.Body, 1<<20)).Decode(&rows) != nil {
		return identityContext{}, fail(502, "invalid organization context")
	}
	ctx := identityContext{UserID: user.ID, Memberships: []membership{}}
	for _, row := range rows {
		if row.TenantRef == "" || (row.Role != "admin" && row.Role != "operator" && row.Role != "viewer") {
			return identityContext{}, fail(502, "invalid organization context")
		}
		ctx.Memberships = append(ctx.Memberships, membership{TenantRef: row.TenantRef, Role: row.Role, Status: "active", Kind: row.Kind, Name: row.Name})
		if row.Active {
			if ctx.ActiveTenantRef != "" {
				return identityContext{}, fail(502, "multiple active organizations")
			}
			ctx.ActiveTenantRef = row.TenantRef
		}
	}
	if ctx.ActiveTenantRef == "" {
		return identityContext{}, fail(403, "active organization membership required")
	}
	return ctx, nil
}

func roles(ctx identityContext, allowed ...string) bool {
	for _, m := range ctx.Memberships {
		if m.TenantRef == ctx.ActiveTenantRef && m.Status == "active" {
			for _, v := range allowed {
				if m.Role == v {
					return true
				}
			}
		}
	}
	return false
}
func tenants(ctx identityContext) []string {
	out := []string{}
	for _, m := range ctx.Memberships {
		if m.Status == "active" {
			out = append(out, m.TenantRef)
		}
	}
	return out
}

func (s *Server) rpc(r *http.Request, rw bool, name string, payload map[string]any) (int, []byte) {
	base, token := s.cfg.BillingROURL, s.cfg.BillingROToken
	if rw {
		base, token = s.cfg.BillingRWURL, s.cfg.BillingRWToken
	}
	if base == "" {
		return 503, []byte(`{"error":"billing endpoint unavailable"}`)
	}
	if token == "" && s.cfg.BillingJWTSecret != "" {
		role := "payment_app_ro"
		if rw {
			role = "payment_app_rw"
		}
		token = billingToken(s.cfg.BillingJWTSecret, role, time.Now())
	}
	if token == "" {
		return 503, []byte(`{"error":"billing authorization unavailable"}`)
	}
	body, _ := json.Marshal(payload)
	req, _ := http.NewRequestWithContext(r.Context(), http.MethodPost, strings.TrimRight(base, "/")+"/rpc/"+name, bytes.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("apikey", token)
	resp, err := s.client.Do(req)
	if err != nil {
		return 502, []byte(`{"error":"billing unavailable"}`)
	}
	defer resp.Body.Close()
	data, _ := io.ReadAll(io.LimitReader(resp.Body, 2<<20))
	return resp.StatusCode, data
}

func billingToken(secret, role string, now time.Time) string {
	encode := func(value []byte) string { return base64.RawURLEncoding.EncodeToString(value) }
	header := encode([]byte(`{"alg":"HS256","typ":"JWT"}`))
	claims, _ := json.Marshal(map[string]any{
		"role": role,
		"iat":  now.Unix(),
		"exp":  now.Add(5 * time.Minute).Unix(),
	})
	payload := encode(claims)
	unsigned := header + "." + payload
	mac := hmac.New(sha256.New, []byte(secret))
	mac.Write([]byte(unsigned))
	return unsigned + "." + encode(mac.Sum(nil))
}

func (s *Server) signBifurcate(req *http.Request, tenantRef string, mutation bool) {
	mac := hmac.New(sha256.New, []byte(s.cfg.BifurcateTenantContextSecret))
	mac.Write([]byte(tenantRef))
	req.Header.Set("X-RE8CH-Tenant", tenantRef)
	req.Header.Set("X-RE8CH-Tenant-Signature", fmt.Sprintf("sha256=%x", mac.Sum(nil)))
	if mutation && s.cfg.BifurcateWriteToken != "" {
		req.Header.Set("Authorization", "Bearer "+s.cfg.BifurcateWriteToken)
	}
}

package catalog

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"os"
	"strings"
	"time"
)

type Config struct {
	IdentityURL, BillingROURL, BillingRWURL       string
	BillingROToken, BillingRWToken                string
	BifurcateURL, ConnecToolURL, AmongClustersURL string
	CatalogOrigin                                 string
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
		IdentityURL: os.Getenv("IDENTITY_API_URL"), BillingROURL: os.Getenv("BILLING_RO_URL"), BillingRWURL: os.Getenv("BILLING_RW_URL"),
		BillingROToken: os.Getenv("BILLING_RO_TOKEN"), BillingRWToken: os.Getenv("BILLING_RW_TOKEN"),
		BifurcateURL: os.Getenv("BIFURCATE_URL"), ConnecToolURL: os.Getenv("CONNECTOOL_URL"), AmongClustersURL: os.Getenv("AMONG_CLUSTERS_URL"),
		CatalogOrigin: env("CATALOG_ORIGIN", "https://catalog.re8ch.com"),
	}
}

func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, _ *http.Request) { write(w, 200, map[string]any{"ok": true}) })
	mux.HandleFunc("GET /catalog/v1/context", s.context)
	mux.HandleFunc("GET /catalog/v1/services", s.services)
	mux.HandleFunc("POST /catalog/v1/services", s.registerService)
	mux.HandleFunc("PATCH /catalog/v1/services/{serviceRef}", s.updateService)
	mux.HandleFunc("POST /catalog/v1/services/{serviceRef}/prices", s.publishPrice)
	mux.HandleFunc("POST /catalog/v1/services/{serviceRef}/dependencies", s.putDependency)
	mux.HandleFunc("POST /catalog/v1/services/{serviceRef}/publish", s.publishService)
	mux.HandleFunc("GET /catalog/v1/resources", s.resources)
	mux.HandleFunc("POST /catalog/v1/resources", s.createResource)
	mux.HandleFunc("POST /catalog/v1/quotes", s.quote)
	mux.HandleFunc("POST /catalog/v1/quotes/{quoteId}/confirm", s.confirmQuote)
	mux.HandleFunc("GET /catalog/v1/subscriptions", s.readView("billing_catalog_subscriptions"))
	mux.HandleFunc("GET /catalog/v1/usage", s.readView("billing_catalog_usage"))
	mux.HandleFunc("GET /catalog/v1/earnings", s.readView("billing_catalog_earnings"))
	mux.Handle("/", s.static)
	return security(mux, s.cfg.CatalogOrigin)
}

func env(name, fallback string) string {
	if value := os.Getenv(name); value != "" {
		return value
	}
	return fallback
}

func security(next http.Handler, allowedOrigin string) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Referrer-Policy", "same-origin")
		w.Header().Set("Content-Security-Policy", "default-src 'self'; connect-src 'self' https://api.re8ch.com; style-src 'self' 'unsafe-inline'")
		if r.Header.Get("Origin") == allowedOrigin {
			w.Header().Set("Access-Control-Allow-Origin", allowedOrigin)
			w.Header().Set("Access-Control-Allow-Headers", "Authorization, Content-Type, Idempotency-Key")
			w.Header().Set("Access-Control-Allow-Methods", "GET, POST, PATCH, OPTIONS")
			w.Header().Set("Vary", "Origin")
		}
		if r.Method == http.MethodOptions {
			if r.Header.Get("Origin") != allowedOrigin {
				write(w, 403, map[string]string{"error": "origin denied"})
				return
			}
			w.WriteHeader(http.StatusNoContent)
			return
		}
		if r.Method != "GET" && r.Method != "HEAD" && !strings.HasPrefix(r.Header.Get("Content-Type"), "application/json") {
			write(w, 415, map[string]string{"error": "application/json required"})
			return
		}
		next.ServeHTTP(w, r)
	})
}

func (s *Server) identity(r *http.Request) (identityContext, error) {
	if !strings.HasPrefix(r.Header.Get("Authorization"), "Bearer ") {
		return identityContext{}, errors.New("authentication required")
	}
	req, _ := http.NewRequestWithContext(r.Context(), http.MethodGet, strings.TrimRight(s.cfg.IdentityURL, "/")+"/auth/v2/catalog-context", nil)
	req.Header.Set("Authorization", r.Header.Get("Authorization"))
	resp, err := s.client.Do(req)
	if err != nil {
		return identityContext{}, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		return identityContext{}, errors.New("identity rejected session")
	}
	var ctx identityContext
	if json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&ctx) != nil || ctx.UserID == "" || ctx.ActiveTenantRef == "" {
		return identityContext{}, errors.New("invalid identity context")
	}
	for _, m := range ctx.Memberships {
		if m.TenantRef == ctx.ActiveTenantRef && m.Status == "active" {
			return ctx, nil
		}
	}
	return identityContext{}, errors.New("active organization membership required")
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

func actorPayload(ctx identityContext) map[string]any {
	return map[string]any{"p_actor": ctx.UserID, "p_tenants": tenants(ctx)}
}
func decode(r *http.Request) (map[string]any, error) {
	var v map[string]any
	err := json.NewDecoder(io.LimitReader(r.Body, 1<<20)).Decode(&v)
	return v, err
}
func merge(a, b map[string]any) map[string]any {
	for k, v := range b {
		a[k] = v
	}
	return a
}
func relay(w http.ResponseWriter, status int, data []byte) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	w.Write(data)
}
func write(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	json.NewEncoder(w).Encode(v)
}
func requireContext(s *Server, w http.ResponseWriter, r *http.Request) (identityContext, bool) {
	ctx, err := s.identity(r)
	if err != nil {
		write(w, 401, map[string]string{"error": err.Error()})
		return ctx, false
	}
	return ctx, true
}

func (s *Server) context(w http.ResponseWriter, r *http.Request) {
	ctx, ok := requireContext(s, w, r)
	if ok {
		write(w, 200, ctx)
	}
}
func (s *Server) services(w http.ResponseWriter, r *http.Request) {
	ctx, ok := requireContext(s, w, r)
	if !ok {
		return
	}
	status, data := s.rpc(r, false, "billing_services_list", actorPayload(ctx))
	relay(w, status, data)
}
func (s *Server) registerService(w http.ResponseWriter, r *http.Request) {
	ctx, ok := requireContext(s, w, r)
	if !ok {
		return
	}
	if !roles(ctx, "owner", "admin", "product-editor") {
		write(w, 403, map[string]string{"error": "product editor role required"})
		return
	}
	v, e := decode(r)
	if e != nil {
		write(w, 400, map[string]string{"error": "invalid JSON"})
		return
	}
	p := merge(actorPayload(ctx), map[string]any{"p_owner_tenant": ctx.ActiveTenantRef, "p_service_ref": v["serviceRef"], "p_name": v["name"], "p_description": v["description"], "p_endpoint_ref": v["endpointRef"], "p_pricing_mode": v["pricingMode"]})
	status, data := s.rpc(r, true, "billing_catalog_service_register", p)
	relay(w, status, data)
}
func serviceRef(r *http.Request) string { return r.PathValue("serviceRef") }
func (s *Server) updateService(w http.ResponseWriter, r *http.Request) {
	ctx, ok := requireContext(s, w, r)
	if !ok {
		return
	}
	v, e := decode(r)
	if e != nil {
		write(w, 400, map[string]string{"error": "invalid JSON"})
		return
	}
	p := merge(actorPayload(ctx), map[string]any{"p_service_ref": serviceRef(r), "p_name": v["name"], "p_description": v["description"], "p_endpoint_ref": v["endpointRef"], "p_pricing_mode": v["pricingMode"], "p_lifecycle": v["lifecycle"]})
	status, data := s.rpc(r, true, "billing_service_update", p)
	relay(w, status, data)
}
func (s *Server) publishPrice(w http.ResponseWriter, r *http.Request) {
	ctx, ok := requireContext(s, w, r)
	if !ok {
		return
	}
	if !roles(ctx, "owner", "admin", "pricing-admin") {
		write(w, 403, map[string]string{"error": "pricing role required"})
		return
	}
	v, _ := decode(r)
	p := merge(actorPayload(ctx), map[string]any{"p_service_ref": serviceRef(r), "p_fixed_amount_minor": v["fixedAmountMinor"], "p_components": v["components"], "p_source_ref": v["sourceRef"], "p_pricing_admin": false})
	status, data := s.rpc(r, true, "billing_service_publish_price", p)
	relay(w, status, data)
}
func (s *Server) putDependency(w http.ResponseWriter, r *http.Request) {
	ctx, ok := requireContext(s, w, r)
	if !ok {
		return
	}
	v, _ := decode(r)
	p := merge(actorPayload(ctx), map[string]any{"p_service_ref": serviceRef(r), "p_dependency_service_ref": v["dependencyServiceRef"], "p_relationship": v["relationship"]})
	status, data := s.rpc(r, true, "billing_service_dependency_put", p)
	relay(w, status, data)
}
func (s *Server) publishService(w http.ResponseWriter, r *http.Request) {
	ctx, ok := requireContext(s, w, r)
	if !ok {
		return
	}
	p := merge(actorPayload(ctx), map[string]any{"p_service_ref": serviceRef(r), "p_lifecycle": "published"})
	status, data := s.rpc(r, true, "billing_service_publish", p)
	relay(w, status, data)
}

func (s *Server) resources(w http.ResponseWriter, r *http.Request) {
	ctx, ok := requireContext(s, w, r)
	if !ok {
		return
	}
	write(w, 200, map[string]any{"tenantRef": ctx.ActiveTenantRef, "providers": []string{"bifurcate", "connectool", "among_clusters"}})
}
func (s *Server) createResource(w http.ResponseWriter, r *http.Request) {
	ctx, ok := requireContext(s, w, r)
	if !ok {
		return
	}
	v, e := decode(r)
	if e != nil {
		write(w, 400, map[string]string{"error": "invalid JSON"})
		return
	}
	kind, _ := v["providerKind"].(string)
	base := map[string]string{"bifurcate": s.cfg.BifurcateURL, "connectool": s.cfg.ConnecToolURL, "among_clusters": s.cfg.AmongClustersURL}[kind]
	if base == "" {
		write(w, 400, map[string]string{"error": "unknown provider kind"})
		return
	}
	target, err := url.JoinPath(base, map[string]string{"bifurcate": "api/v1/resources", "connectool": "api/v1/external-tools", "among_clusters": "api/v1/external-assets"}[kind])
	if err != nil {
		write(w, 500, map[string]string{"error": "provider URL invalid"})
		return
	}
	body, _ := json.Marshal(v["spec"])
	req, _ := http.NewRequestWithContext(r.Context(), http.MethodPost, target, bytes.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-RE8CH-Tenant", ctx.ActiveTenantRef)
	resp, err := s.client.Do(req)
	if err != nil {
		write(w, 502, map[string]string{"error": "provider unavailable"})
		return
	}
	defer resp.Body.Close()
	data, _ := io.ReadAll(io.LimitReader(resp.Body, 2<<20))
	relay(w, resp.StatusCode, data)
}
func (s *Server) quote(w http.ResponseWriter, r *http.Request) {
	ctx, ok := requireContext(s, w, r)
	if !ok {
		return
	}
	v, _ := decode(r)
	p := merge(actorPayload(ctx), map[string]any{"p_account": v["accountId"], "p_service_ref": v["serviceRef"], "p_scope_hash": v["scopeHash"], "p_expires": v["expiresAt"], "p_idempotency_key": v["idempotencyKey"]})
	status, data := s.rpc(r, true, "billing_service_quote_reserve_idempotent", p)
	relay(w, status, data)
}
func (s *Server) confirmQuote(w http.ResponseWriter, r *http.Request) {
	ctx, ok := requireContext(s, w, r)
	if !ok {
		return
	}
	p := merge(actorPayload(ctx), map[string]any{"p_quote": r.PathValue("quoteId"), "p_success": true})
	status, data := s.rpc(r, true, "billing_service_quote_finish", p)
	relay(w, status, data)
}
func (s *Server) readView(name string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ctx, ok := requireContext(s, w, r)
		if !ok {
			return
		}
		p := merge(actorPayload(ctx), map[string]any{"p_tenant": ctx.ActiveTenantRef})
		status, data := s.rpc(r, false, name, p)
		relay(w, status, data)
	}
}

package catalog

import (
	"bytes"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"strings"
	"time"
)

type Config struct {
	IdentityUserURL, IdentityRestURL                  string
	BillingROURL, BillingRWURL                        string
	BillingROToken, BillingRWToken                    string
	BillingJWTSecret                                  string
	BifurcateURL, ConnecToolURL, AmongClustersURL     string
	BifurcateTenantContextSecret, BifurcateWriteToken string
	QuoteFinishToken                                  string
	TenantMCPURL                                      string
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
		QuoteFinishToken: os.Getenv("BILLING_USAGE_TOKEN"),
		TenantMCPURL:     strings.TrimRight(os.Getenv("TENANT_MCP_URL"), "/"),
		AllowedOrigins:   splitOrigins(env("CATALOG_ORIGINS", "https://catalog.re8ch.com,https://auth.re8ch.com")),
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
	mux.HandleFunc("POST /catalog/v1/quotes/{quoteId}/finish", s.finishQuote)
	mux.HandleFunc("GET /catalog/v1/subscriptions", s.readView("billing_catalog_subscriptions"))
	mux.HandleFunc("GET /catalog/v1/billed-services", s.billedServices)
	mux.HandleFunc("GET /catalog/v1/usage", s.readView("billing_catalog_usage"))
	mux.HandleFunc("GET /catalog/v1/earnings", s.readView("billing_catalog_earnings"))
	mux.HandleFunc("GET /catalog/v1/credits", s.readActorView("billing_wallets"))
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
			w.Header().Set("Access-Control-Allow-Methods", "GET, POST, PATCH, OPTIONS")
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
		if r.Method != "GET" && r.Method != "HEAD" && !strings.HasPrefix(r.Header.Get("Content-Type"), "application/json") {
			write(w, 415, map[string]string{"error": "application/json required"})
			return
		}
		next.ServeHTTP(w, r)
	})
}

func (s *Server) identity(r *http.Request) (identityContext, error) {
	bearer := r.Header.Get("Authorization")
	if !strings.HasPrefix(bearer, "Bearer ") {
		return identityContext{}, errors.New("authentication required")
	}
	userReq, err := http.NewRequestWithContext(r.Context(), http.MethodGet, s.cfg.IdentityUserURL, nil)
	if err != nil {
		return identityContext{}, errors.New("identity configuration invalid")
	}
	userReq.Header.Set("Authorization", bearer)
	userResp, err := s.client.Do(userReq)
	if err != nil {
		return identityContext{}, errors.New("identity unavailable")
	}
	defer userResp.Body.Close()
	if userResp.StatusCode != http.StatusOK {
		return identityContext{}, errors.New("identity rejected session")
	}
	var user struct {
		ID string `json:"id"`
	}
	if json.NewDecoder(io.LimitReader(userResp.Body, 1<<20)).Decode(&user) != nil || user.ID == "" {
		return identityContext{}, errors.New("invalid identity session")
	}
	contextURL := strings.TrimRight(s.cfg.IdentityRestURL, "/") + "/rpc/my_tenant_runtime_contexts"
	contextReq, err := http.NewRequestWithContext(r.Context(), http.MethodPost, contextURL, strings.NewReader("{}"))
	if err != nil {
		return identityContext{}, errors.New("identity configuration invalid")
	}
	contextReq.Header.Set("Authorization", bearer)
	contextReq.Header.Set("Content-Type", "application/json")
	contextReq.Header.Set("Accept", "application/json")
	contextResp, err := s.client.Do(contextReq)
	if err != nil {
		return identityContext{}, errors.New("organization authority unavailable")
	}
	defer contextResp.Body.Close()
	if contextResp.StatusCode != http.StatusOK {
		return identityContext{}, errors.New("organization authority rejected session")
	}
	var rows []struct {
		TenantRef string `json:"tenant_ref"`
		Role      string `json:"tenant_role"`
		Kind      string `json:"tenant_kind"`
		Name      string `json:"display_name"`
		Active    bool   `json:"is_active"`
	}
	if json.NewDecoder(io.LimitReader(contextResp.Body, 1<<20)).Decode(&rows) != nil {
		return identityContext{}, errors.New("invalid organization context")
	}
	ctx := identityContext{UserID: user.ID}
	for _, row := range rows {
		if row.TenantRef == "" || (row.Role != "admin" && row.Role != "operator" && row.Role != "viewer") {
			return identityContext{}, errors.New("invalid organization context")
		}
		ctx.Memberships = append(ctx.Memberships, membership{TenantRef: row.TenantRef, Role: row.Role, Status: "active", Kind: row.Kind, Name: row.Name})
		if row.Active {
			if ctx.ActiveTenantRef != "" {
				return identityContext{}, errors.New("multiple active organizations")
			}
			ctx.ActiveTenantRef = row.TenantRef
		}
	}
	if ctx.ActiveTenantRef == "" {
		return identityContext{}, errors.New("active organization membership required")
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
func requireRole(ctx identityContext, w http.ResponseWriter, allowed ...string) bool {
	if roles(ctx, allowed...) {
		return true
	}
	write(w, http.StatusForbidden, map[string]string{"error": "organization role does not permit this action"})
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
	if !requireRole(ctx, w, "admin") {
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
	if !requireRole(ctx, w, "admin") {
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
	if !requireRole(ctx, w, "admin") {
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
	if !requireRole(ctx, w, "admin") {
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
	if !requireRole(ctx, w, "admin") {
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
	if s.cfg.BifurcateURL == "" {
		write(w, 200, map[string]any{"tenantRef": ctx.ActiveTenantRef, "providers": []string{"bifurcate", "connectool", "among_clusters"}, "items": []any{}})
		return
	}
	if s.cfg.BifurcateTenantContextSecret == "" {
		write(w, 503, map[string]string{"error": "Bifurcate tenant verification unavailable"})
		return
	}
	target, err := url.JoinPath(s.cfg.BifurcateURL, "api/v1/resources")
	if err != nil {
		write(w, 500, map[string]string{"error": "provider URL invalid"})
		return
	}
	req, _ := http.NewRequestWithContext(r.Context(), http.MethodGet, target, nil)
	s.signBifurcate(req, ctx.ActiveTenantRef, false)
	resp, err := s.client.Do(req)
	if err != nil {
		write(w, 502, map[string]string{"error": "Bifurcate unavailable"})
		return
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		data, _ := io.ReadAll(io.LimitReader(resp.Body, 2<<20))
		relay(w, resp.StatusCode, data)
		return
	}
	var items []any
	if json.NewDecoder(io.LimitReader(resp.Body, 2<<20)).Decode(&items) != nil {
		write(w, 502, map[string]string{"error": "invalid Bifurcate response"})
		return
	}
	write(w, 200, map[string]any{"tenantRef": ctx.ActiveTenantRef, "providers": []string{"bifurcate", "connectool", "among_clusters"}, "items": items})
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
func (s *Server) createResource(w http.ResponseWriter, r *http.Request) {
	ctx, ok := requireContext(s, w, r)
	if !ok {
		return
	}
	if !requireRole(ctx, w, "admin", "operator") {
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
	if kind == "bifurcate" {
		if s.cfg.BifurcateTenantContextSecret == "" || s.cfg.BifurcateWriteToken == "" {
			write(w, 503, map[string]string{"error": "Bifurcate tenant write authorization unavailable"})
			return
		}
		s.signBifurcate(req, ctx.ActiveTenantRef, true)
	} else {
		req.Header.Set("X-RE8CH-Tenant", ctx.ActiveTenantRef)
	}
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
func (s *Server) finishQuote(w http.ResponseWriter, r *http.Request) {
	v, err := decode(r)
	if err != nil {
		write(w, http.StatusBadRequest, map[string]string{"error": "invalid JSON"})
		return
	}
	success, ok := v["success"].(bool)
	if !ok {
		write(w, http.StatusBadRequest, map[string]string{"error": "success must be a boolean"})
		return
	}
	jobRef, _ := v["jobRef"].(string)
	resultHash, _ := v["resultHash"].(string)
	if strings.TrimSpace(jobRef) == "" || (success && strings.TrimSpace(resultHash) == "") {
		write(w, http.StatusBadRequest, map[string]string{"error": "jobRef and successful resultHash are required"})
		return
	}
	bearer := strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ")
	if s.cfg.QuoteFinishToken != "" && hmac.Equal([]byte(bearer), []byte(s.cfg.QuoteFinishToken)) {
		status, data := s.rpc(r, true, "billing_service_quote_finish_internal", map[string]any{
			"p_quote": r.PathValue("quoteId"), "p_success": success,
		})
		relay(w, status, data)
		return
	}
	ctx, ok := requireContext(s, w, r)
	if !ok {
		return
	}
	p := merge(actorPayload(ctx), map[string]any{"p_quote": r.PathValue("quoteId"), "p_success": success})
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

func (s *Server) readActorView(name string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ctx, ok := requireContext(s, w, r)
		if !ok {
			return
		}
		status, data := s.rpc(r, false, name, actorPayload(ctx))
		relay(w, status, data)
	}
}

// billedServices lists the platform service classes that carry a rate-card
// entry. The rate card is owned by tenant-mcp; Catalog only publishes it.
func (s *Server) billedServices(w http.ResponseWriter, r *http.Request) {
	if _, ok := requireContext(s, w, r); !ok {
		return
	}
	if s.cfg.TenantMCPURL == "" {
		write(w, http.StatusServiceUnavailable, map[string]string{"error": "rate card source not configured"})
		return
	}
	req, err := http.NewRequestWithContext(r.Context(), http.MethodGet, s.cfg.TenantMCPURL+"/billing/rate-card", nil)
	if err != nil {
		write(w, http.StatusServiceUnavailable, map[string]string{"error": "rate card source not configured"})
		return
	}
	resp, err := s.client.Do(req)
	if err != nil || resp.StatusCode != http.StatusOK {
		if resp != nil {
			resp.Body.Close()
		}
		write(w, http.StatusBadGateway, map[string]string{"error": "rate card unavailable"})
		return
	}
	defer resp.Body.Close()
	var card struct {
		Version, Status, Mode, Currency, Notice string
		Rates                                   []struct {
			ServiceClass string  `json:"serviceClass"`
			Meter        string  `json:"meter"`
			Unit         string  `json:"unit"`
			Per          float64 `json:"per"`
			Price        float64 `json:"price"`
			Billable     bool    `json:"billable"`
		} `json:"rates"`
	}
	if json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&card) != nil {
		write(w, http.StatusBadGateway, map[string]string{"error": "rate card unavailable"})
		return
	}
	order, groups := []string{}, map[string][]map[string]any{}
	for _, rate := range card.Rates {
		if _, seen := groups[rate.ServiceClass]; !seen {
			order = append(order, rate.ServiceClass)
		}
		groups[rate.ServiceClass] = append(groups[rate.ServiceClass], map[string]any{"meter": rate.Meter, "unit": rate.Unit, "per": rate.Per, "price": rate.Price, "billable": rate.Billable})
	}
	items := []map[string]any{}
	for _, class := range order {
		items = append(items, map[string]any{"serviceRef": class, "name": class, "kind": "平台服务", "meters": groups[class]})
	}
	write(w, http.StatusOK, map[string]any{"rateCard": map[string]string{"version": card.Version, "status": card.Status, "mode": card.Mode, "currency": card.Currency, "notice": card.Notice}, "items": items})
}

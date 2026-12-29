package catalog

import (
	"bytes"
	"crypto/hmac"
	"encoding/json"
	"fmt"
	"io"
	"math/big"
	"net/http"
	"net/url"
	"regexp"
	"strings"
)

// route is one BFF operation. routes() is the single route table: the server registers it and
// TestRoutesMatchContract compares it, operation by operation, with openapi/catalog-bff.yaml.
type route struct {
	Method, Path, OperationID string
	handler                   http.HandlerFunc
}

func (s *Server) routes() []route {
	routes := []route{
		{"POST", "/catalog/v1/workloads/codex-owner", "codexOwnerWorkload", s.codexOwner},
		{"POST", "/catalog/v1/workloads/desktop", "desktopWorkload", s.desktop},
		{"POST", "/catalog/v1/runtime/registry", "prepareBuildRegistry", s.prepareRegistry},
		{"GET", "/catalog/v1/runtime", "getServiceRuntime", s.runtimeInfo},
		{"POST", "/catalog/v1/runtime", "prepareServiceRuntime", s.runtimeInfo},
		{"GET", "/healthz", "getHealth", func(w http.ResponseWriter, _ *http.Request) { write(w, 200, map[string]any{"ok": true}) }},
		{"GET", "/catalog/v1/context", "getContext", s.context},
		{"GET", "/catalog/v1/services", "listServices", s.services},
		{"POST", "/catalog/v1/runtime/database", "ensureServiceDatabase", s.database},
		{"POST", "/catalog/v1/runtime/database/query", "queryServiceDatabase", s.databaseQuery},
		{"POST", "/catalog/v1/services", "registerService", s.registerService},
		{"PATCH", "/catalog/v1/services/{serviceRef}", "updateService", s.updateService},
		{"POST", "/catalog/v1/services/{serviceRef}/prices", "publishServicePrice", s.publishPrice},
		{"POST", "/catalog/v1/services/{serviceRef}/dependencies", "putServiceDependency", s.putDependency},
		{"POST", "/catalog/v1/services/{serviceRef}/publish", "publishService", s.publishService},
		{"PUT", "/catalog/v1/services/{serviceRef}/interfaces", "setServiceInterfaces", s.putInterfaces},
		{"GET", "/catalog/v1/resources", "listResources", s.resources},
		{"POST", "/catalog/v1/resources", "createResource", s.createResource},
		{"POST", "/catalog/v1/quotes", "reserveQuote", s.quote},
		{"POST", "/catalog/v1/quotes/{quoteId}/confirm", "confirmQuote", s.confirmQuote},
		{"POST", "/catalog/v1/quotes/{quoteId}/finish", "finishQuote", s.finishQuote},
		{"GET", "/catalog/v1/subscriptions", "listSubscriptions", s.readView("billing_catalog_subscriptions")},
		{"GET", "/catalog/v1/usage", "listUsage", s.readView("billing_catalog_usage")},
		{"GET", "/catalog/v1/earnings", "listEarnings", s.readView("billing_catalog_earnings")},
	}
	routes = append(routes, s.buildRoutes()...)
	return append(routes, s.workloadRoutes()...)
}

// methodFallback answers paths the contract declares, called with a method it does not declare,
// with 405 and Allow; other unknown API paths get a JSON 404 rather than the static site.
func methodFallback(routes []route) http.HandlerFunc {
	type pathMethods struct {
		pattern *regexp.Regexp
		methods []string
	}
	var table []*pathMethods
	byPath := map[string]*pathMethods{}
	for _, rt := range routes {
		if byPath[rt.Path] == nil {
			expr := "^" + regexp.MustCompile(`\\\{[^}]+\\\}`).ReplaceAllString(regexp.QuoteMeta(rt.Path), "[^/]+") + "$"
			byPath[rt.Path] = &pathMethods{pattern: regexp.MustCompile(expr)}
			table = append(table, byPath[rt.Path])
		}
		byPath[rt.Path].methods = append(byPath[rt.Path].methods, rt.Method)
		if rt.Method == "GET" {
			byPath[rt.Path].methods = append(byPath[rt.Path].methods, "HEAD")
		}
	}
	return func(w http.ResponseWriter, r *http.Request) {
		for _, pm := range table {
			if pm.pattern.MatchString(r.URL.EscapedPath()) {
				w.Header().Set("Allow", strings.Join(pm.methods, ", "))
				reply(w, fail(http.StatusMethodNotAllowed, "method not allowed"))
				return
			}
		}
		reply(w, fail(http.StatusNotFound, "not found"))
	}
}

func write(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	json.NewEncoder(w).Encode(v)
}

func reply(w http.ResponseWriter, e *apiError) {
	write(w, e.status, map[string]string{"error": e.msg})
}

// relay answers with an upstream (billing or provider) response, limited to the statuses the
// contract declares: success becomes 200 (or 201 when allowCreated), a refused input stays a 400
// or 409 with {"error"}, an unavailable upstream is 503, and anything else is a 502.
func relay(w http.ResponseWriter, status int, data []byte, allowCreated bool) {
	switch {
	case status >= 200 && status < 300:
		if len(bytes.TrimSpace(data)) == 0 {
			data = []byte("{}")
		}
		var body any
		if json.Unmarshal(data, &body) != nil {
			reply(w, fail(http.StatusBadGateway, "invalid upstream response"))
			return
		}
		if _, isObject := body.(map[string]any); !isObject {
			reply(w, fail(http.StatusBadGateway, "invalid upstream response"))
			return
		}
		out := http.StatusOK
		if allowCreated && status == http.StatusCreated {
			out = http.StatusCreated
		}
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(out)
		w.Write(data)
	case status == http.StatusBadRequest || status == http.StatusUnprocessableEntity:
		reply(w, invalid("%s", upstreamMessage(data, "request refused")))
	case status == http.StatusConflict:
		reply(w, fail(http.StatusConflict, "%s", upstreamMessage(data, "conflict")))
	case status == http.StatusServiceUnavailable:
		reply(w, fail(http.StatusServiceUnavailable, "%s", upstreamMessage(data, "upstream unavailable")))
	default:
		reply(w, fail(http.StatusBadGateway, "upstream failed"))
	}
}

// upstreamMessage keeps PostgREST's "message" (or an "error" string) so the page can explain a refusal.
func upstreamMessage(data []byte, fallback string) string {
	var body struct {
		Message string `json:"message"`
		Error   any    `json:"error"`
	}
	if json.Unmarshal(data, &body) == nil {
		if body.Message != "" {
			return truncate(body.Message)
		}
		if msg, ok := body.Error.(string); ok && msg != "" {
			return truncate(msg)
		}
	}
	return fallback
}

func truncate(s string) string {
	if r := []rune(s); len(r) > 300 {
		return string(r[:300])
	}
	return s
}

// authorize resolves the caller and, when roles are given, requires one of them in the active organization.
func (s *Server) authorize(w http.ResponseWriter, r *http.Request, allowed ...string) (identityContext, bool) {
	ctx, err := s.identity(r)
	if err != nil {
		reply(w, err)
		return ctx, false
	}
	if len(allowed) > 0 && !roles(ctx, allowed...) {
		reply(w, fail(http.StatusForbidden, "organization role does not permit this action"))
		return ctx, false
	}
	return ctx, true
}

func actorPayload(ctx identityContext) map[string]any {
	return map[string]any{"p_actor": ctx.UserID, "p_tenants": tenants(ctx)}
}

// serviceManagement names only the active organization as manageable, whatever the body claims.
func serviceManagement(ctx identityContext) map[string]any {
	return map[string]any{"p_actor": ctx.UserID, "p_manage_tenants": []string{ctx.ActiveTenantRef}}
}

func merge(a, b map[string]any) map[string]any {
	for k, v := range b {
		a[k] = v
	}
	return a
}

func (s *Server) context(w http.ResponseWriter, r *http.Request) {
	if ctx, ok := s.authorize(w, r); ok {
		write(w, 200, ctx)
	}
}

func (s *Server) services(w http.ResponseWriter, r *http.Request) {
	ctx, ok := s.authorize(w, r)
	if !ok {
		return
	}
	status, data := s.rpc(r, false, "billing_services_list", actorPayload(ctx))
	relay(w, status, data, false)
}

func (s *Server) registerService(w http.ResponseWriter, r *http.Request) {
	ctx, ok := s.authorize(w, r)
	if !ok {
		return
	}
	o, e := readObject(r, false)
	if e != nil {
		reply(w, e)
		return
	}
	ref, _, e1 := o.str("serviceRef", true, false, checkServiceRef)
	name, _, e2 := o.str("name", true, false, trimmedLength(1, 120))
	description, _, e3 := o.str("description", false, true, length(0, 2000))
	endpoint, _, e4 := o.str("endpointRef", true, false, length(1, 500))
	mode, _, e5 := o.str("pricingMode", true, false, checkPricingMode)
	owner, _, e6 := o.str("ownerTenantRef", false, false, length(1, 128))
	if e := first(e1, e2, e3, e4, e5, e6, o.done()); e != nil {
		reply(w, e)
		return
	}
	ctx, e = s.authorizeStage(r, ctx, owner, ref, "register")
	if e != nil {
		reply(w, e)
		return
	}
	p := merge(serviceManagement(ctx), map[string]any{
		"p_owner_tenant": ctx.ActiveTenantRef, "p_service_ref": ref, "p_name": name,
		"p_description": description, "p_endpoint_ref": endpoint, "p_pricing_mode": mode,
	})
	status, data := s.rpc(r, true, "billing_catalog_service_register", p)
	if status == http.StatusConflict {
		var conflict struct{ Code string }
		if json.Unmarshal(data, &conflict) == nil && conflict.Code == "23505" {
			code, rows := s.rpc(r, false, "billing_services_list", actorPayload(ctx))
			expected := workloadObject{"owner_tenant_ref": ctx.ActiveTenantRef, "service_ref": ref, "name": name, "description": description, "endpoint_ref": endpoint, "pricing_mode": mode, "lifecycle": "paused", "service_kind": "software"}
			if code == 200 && sameOwnedDraft(rows, expected) {
				write(w, 200, expected)
				return
			}
		}
		reply(w, fail(409, "service registration conflicts with existing state"))
		return
	}
	relay(w, status, data, false)
}

func (s *Server) updateService(w http.ResponseWriter, r *http.Request) {
	ctx, ok := s.authorize(w, r, "admin")
	if !ok {
		return
	}
	ref, e := pathServiceRef(r)
	if e != nil {
		reply(w, e)
		return
	}
	o, e := readObject(r, false)
	if e != nil {
		reply(w, e)
		return
	}
	name, _, e1 := o.str("name", true, false, trimmedLength(1, 120))
	description, _, e2 := o.str("description", false, true, length(0, 2000))
	endpoint, _, e3 := o.str("endpointRef", true, false, length(1, 500))
	mode, _, e4 := o.str("pricingMode", true, false, checkPricingMode)
	// Only the publication operation verifies pricing and provider health, so edits pause or retire.
	lifecycle, _, e5 := o.str("lifecycle", true, false, oneOf("paused", "retired"))
	if e := first(e1, e2, e3, e4, e5, o.done()); e != nil {
		reply(w, e)
		return
	}
	p := merge(serviceManagement(ctx), map[string]any{"p_service_ref": ref, "p_name": name, "p_description": description,
		"p_endpoint_ref": endpoint, "p_pricing_mode": mode, "p_lifecycle": lifecycle})
	status, data := s.rpc(r, true, "billing_service_update", p)
	relay(w, status, data, false)
}

func (s *Server) publishPrice(w http.ResponseWriter, r *http.Request) {
	ctx, ok := s.authorize(w, r)
	if !ok {
		return
	}
	ref, e := pathServiceRef(r)
	if e != nil {
		reply(w, e)
		return
	}
	ctx, e = s.publicationContext(r, ctx, ref, "price")
	if e != nil {
		reply(w, e)
		return
	}
	o, e := readObject(r, false)
	if e != nil {
		reply(w, e)
		return
	}
	source, _, e1 := o.str("sourceRef", true, false, trimmedLength(1, 500))
	fixed, e2 := o.integer("fixedAmountMinor", true, 0, 1<<53)
	rawComponents, e3 := o.raw("components", false)
	if e := first(e1, e2, e3, o.done()); e != nil {
		reply(w, e)
		return
	}
	components := []map[string]any{}
	if rawComponents != nil {
		items, e := objects(rawComponents, "components", 100)
		if e != nil {
			reply(w, e)
			return
		}
		for _, c := range items {
			meter, _, e1 := c.str("meter_code", true, false, checker(meterCodePattern, "must match "+meterCodePattern.String()))
			unit, _, e2 := c.str("display_unit", true, false, length(1, 80))
			bundle, e3 := positiveNumber(c, "bundle_quantity")
			amount, e4 := c.integer("amount_minor", false, 1, 1<<53)
			if e4 == nil && amount == nil {
				e4 = invalid("amount_minor is required")
			}
			if e := first(e1, e2, e3, e4, c.done()); e != nil {
				reply(w, invalid("components: %s", e.msg))
				return
			}
			components = append(components, map[string]any{"meter_code": meter, "display_unit": unit, "bundle_quantity": bundle, "amount_minor": *amount})
		}
	}
	var fixedValue any
	if fixed != nil {
		fixedValue = *fixed
	}
	p := merge(serviceManagement(ctx), map[string]any{"p_service_ref": ref, "p_fixed_amount_minor": fixedValue,
		"p_components": components, "p_source_ref": source, "p_pricing_admin": false})
	status, data := s.rpc(r, true, "billing_service_publish_price", p)
	relay(w, status, data, false)
}

var maxBundle = new(big.Rat).SetInt64(1_000_000_000_000_000)

func positiveNumber(o object, key string) (json.Number, *apiError) {
	v, ok := o.take(key)
	if !ok {
		return "", invalid("%s is required", key)
	}
	var n json.Number
	dec := json.NewDecoder(bytes.NewReader(v))
	dec.UseNumber()
	if dec.Decode(&n) != nil {
		return "", invalid("%s must be a number", key)
	}
	q, ok := new(big.Rat).SetString(n.String())
	if !ok || q.Sign() <= 0 || q.Cmp(maxBundle) > 0 {
		return "", invalid("%s must be a positive number up to 10^15", key)
	}
	return n, nil
}

func (s *Server) putDependency(w http.ResponseWriter, r *http.Request) {
	ctx, ok := s.authorize(w, r, "admin")
	if !ok {
		return
	}
	ref, e := pathServiceRef(r)
	if e != nil {
		reply(w, e)
		return
	}
	o, e := readObject(r, false)
	if e != nil {
		reply(w, e)
		return
	}
	dependency, _, e1 := o.str("dependencyServiceRef", true, false, checkServiceRef)
	relationship, _, e2 := o.str("relationship", true, false, oneOf("requires", "bundles", "recommends"))
	if e := first(e1, e2, o.done()); e != nil {
		reply(w, e)
		return
	}
	p := merge(serviceManagement(ctx), map[string]any{"p_service_ref": ref, "p_dependency_service_ref": dependency, "p_relationship": relationship})
	status, data := s.rpc(r, true, "billing_service_dependency_put", p)
	relay(w, status, data, false)
}

// putInterfaces replaces the API operations the active organization declares for its own service.
func (s *Server) putInterfaces(w http.ResponseWriter, r *http.Request) {
	ctx, ok := s.authorize(w, r)
	if !ok {
		return
	}
	ref, e := pathServiceRef(r)
	if e != nil {
		reply(w, e)
		return
	}
	ctx, e = s.publicationContext(r, ctx, ref, "interfaces")
	if e != nil {
		reply(w, e)
		return
	}
	o, e := readObject(r, false)
	if e != nil {
		reply(w, e)
		return
	}
	rawInterfaces, e1 := o.raw("interfaces", true)
	source, hasSource, e2 := o.str("source", false, true, func(v string) error {
		if v == "" {
			return nil
		}
		if err := length(1, 500)(v); err != nil {
			return err
		}
		return checker(httpsPattern, "must be an https:// URL")(v)
	})
	if e := first(e1, e2, o.done()); e != nil {
		reply(w, e)
		return
	}
	items, e := objects(rawInterfaces, "interfaces", 100)
	if e != nil {
		reply(w, e)
		return
	}
	interfaces, seen := []map[string]any{}, map[string]bool{}
	for _, item := range items {
		method, _, e1 := item.str("method", true, false, oneOf("GET", "POST", "PUT", "PATCH", "DELETE"))
		path, _, e2 := item.str("path", true, false, checker(interfacePathPattern, "must match "+interfacePathPattern.String()))
		summary, hasSummary, e3 := item.str("summary", false, false, length(0, 200))
		if e := first(e1, e2, e3, item.done()); e != nil {
			reply(w, invalid("interfaces: %s", e.msg))
			return
		}
		// Identical items are refused here (uniqueItems); the same method and path with another
		// summary is refused by billing.service_interfaces_valid.
		item := method + " " + path + " " + fmt.Sprint(hasSummary) + " " + summary
		if seen[item] {
			reply(w, invalid("interfaces: %s %s is listed twice", method, path))
			return
		}
		seen[item] = true
		op := map[string]any{"method": method, "path": path}
		if hasSummary {
			op["summary"] = summary
		}
		interfaces = append(interfaces, op)
	}
	var sourceValue any
	if hasSource {
		sourceValue = source
	}
	p := merge(serviceManagement(ctx), map[string]any{"p_service_ref": ref, "p_interfaces": interfaces, "p_source": sourceValue})
	status, data := s.rpc(r, true, "billing_service_interfaces_set", p)
	relay(w, status, data, false)
}

func (s *Server) publishService(w http.ResponseWriter, r *http.Request) {
	ctx, ok := s.authorize(w, r)
	if !ok {
		return
	}
	ref, e := pathServiceRef(r)
	if e != nil {
		reply(w, e)
		return
	}
	ctx, e = s.publicationContext(r, ctx, ref, "publish")
	if e != nil {
		reply(w, e)
		return
	}
	o, e := readObject(r, true)
	if e != nil {
		reply(w, e)
		return
	}
	ns, hasWorkload, e := o.str("namespace", false, false, checker(workloadNS, "invalid namespace"))
	if e := first(e, o.done()); e != nil {
		reply(w, e)
		return
	}
	if hasWorkload {
		if e := s.recordWorkloadHealth(r, ctx, ref, ns); e != nil {
			reply(w, e)
			return
		}
	}
	p := map[string]any{"p_actor": ctx.UserID, "p_tenants": []string{ctx.ActiveTenantRef}, "p_service_ref": ref, "p_lifecycle": "published"}
	status, data := s.rpc(r, true, "billing_service_publish", p)
	relay(w, status, data, false)
}

var providerKinds = []string{"bifurcate", "connectool", "among_clusters"}

func (s *Server) resources(w http.ResponseWriter, r *http.Request) {
	ctx, ok := s.authorize(w, r)
	if !ok {
		return
	}
	if s.cfg.BifurcateURL == "" {
		write(w, 200, map[string]any{"tenantRef": ctx.ActiveTenantRef, "providers": providerKinds, "items": []any{}})
		return
	}
	if s.cfg.BifurcateTenantContextSecret == "" {
		reply(w, fail(503, "Bifurcate tenant verification unavailable"))
		return
	}
	target, err := url.JoinPath(s.cfg.BifurcateURL, "api/v1/resources")
	if err != nil {
		reply(w, fail(503, "provider URL invalid"))
		return
	}
	req, _ := http.NewRequestWithContext(r.Context(), http.MethodGet, target, nil)
	s.signBifurcate(req, ctx.ActiveTenantRef, false)
	resp, err := s.client.Do(req)
	if err != nil {
		reply(w, fail(502, "Bifurcate unavailable"))
		return
	}
	defer resp.Body.Close()
	data, _ := io.ReadAll(io.LimitReader(resp.Body, 2<<20))
	if resp.StatusCode != http.StatusOK {
		relay(w, resp.StatusCode, data, false)
		return
	}
	var items []map[string]any
	if json.Unmarshal(data, &items) != nil {
		reply(w, fail(502, "invalid Bifurcate response"))
		return
	}
	if items == nil {
		items = []map[string]any{}
	}
	write(w, 200, map[string]any{"tenantRef": ctx.ActiveTenantRef, "providers": providerKinds, "items": items})
}

func (s *Server) createResource(w http.ResponseWriter, r *http.Request) {
	ctx, ok := s.authorize(w, r, "admin", "operator")
	if !ok {
		return
	}
	o, e := readObject(r, false)
	if e != nil {
		reply(w, e)
		return
	}
	kind, _, e1 := o.str("providerKind", true, false, oneOf(providerKinds...))
	spec, e2 := o.raw("spec", true)
	if e := first(e1, e2, o.done()); e != nil {
		reply(w, e)
		return
	}
	var specObject map[string]any
	if json.Unmarshal(spec, &specObject) != nil || specObject == nil {
		reply(w, invalid("spec must be an object"))
		return
	}
	base := map[string]string{"bifurcate": s.cfg.BifurcateURL, "connectool": s.cfg.ConnecToolURL, "among_clusters": s.cfg.AmongClustersURL}[kind]
	if base == "" {
		reply(w, fail(503, "%s is not connected", kind))
		return
	}
	target, err := url.JoinPath(base, map[string]string{"bifurcate": "api/v1/resources", "connectool": "api/v1/external-tools", "among_clusters": "api/v1/external-assets"}[kind])
	if err != nil {
		reply(w, fail(503, "provider URL invalid"))
		return
	}
	body, _ := json.Marshal(specObject)
	req, _ := http.NewRequestWithContext(r.Context(), http.MethodPost, target, bytes.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	if kind == "bifurcate" {
		if s.cfg.BifurcateTenantContextSecret == "" || s.cfg.BifurcateWriteToken == "" {
			reply(w, fail(503, "Bifurcate tenant write authorization unavailable"))
			return
		}
		s.signBifurcate(req, ctx.ActiveTenantRef, true)
	} else {
		req.Header.Set("X-RE8CH-Tenant", ctx.ActiveTenantRef)
	}
	resp, err := s.client.Do(req)
	if err != nil {
		reply(w, fail(502, "provider unavailable"))
		return
	}
	defer resp.Body.Close()
	data, _ := io.ReadAll(io.LimitReader(resp.Body, 2<<20))
	relay(w, resp.StatusCode, data, true)
}

func (s *Server) quote(w http.ResponseWriter, r *http.Request) {
	ctx, ok := s.authorize(w, r)
	if !ok {
		return
	}
	o, e := readObject(r, false)
	if e != nil {
		reply(w, e)
		return
	}
	account, _, e1 := o.str("accountId", true, false, checkUUID)
	ref, _, e2 := o.str("serviceRef", true, false, checkServiceRef)
	scope, _, e3 := o.str("scopeHash", true, false, length(1, 200))
	expires, _, e4 := o.str("expiresAt", true, false, dateTime)
	key, _, e5 := o.str("idempotencyKey", true, false, idempotencyKey)
	if e := first(e1, e2, e3, e4, e5, o.done()); e != nil {
		reply(w, e)
		return
	}
	p := merge(actorPayload(ctx), map[string]any{"p_account": account, "p_service_ref": ref, "p_scope_hash": scope, "p_expires": expires, "p_idempotency_key": key})
	status, data := s.rpc(r, true, "billing_service_quote_reserve_idempotent", p)
	relay(w, status, data, false)
}

func (s *Server) confirmQuote(w http.ResponseWriter, r *http.Request) {
	ctx, ok := s.authorize(w, r)
	if !ok {
		return
	}
	id, e := pathQuoteID(r)
	if e != nil {
		reply(w, e)
		return
	}
	o, e := readObject(r, true)
	if e == nil {
		e = o.done()
	}
	if e != nil {
		reply(w, e)
		return
	}
	p := merge(actorPayload(ctx), map[string]any{"p_quote": id, "p_success": true})
	status, data := s.rpc(r, true, "billing_service_quote_finish", p)
	relay(w, status, data, false)
}

// finishQuote is called by the delivering service, with its usage token or a member's session.
func (s *Server) finishQuote(w http.ResponseWriter, r *http.Request) {
	bearer := strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ")
	internal := s.cfg.QuoteFinishToken != "" && hmac.Equal([]byte(bearer), []byte(s.cfg.QuoteFinishToken))
	var ctx identityContext
	if !internal {
		var ok bool
		if ctx, ok = s.authorize(w, r); !ok {
			return
		}
	}
	id, e := pathQuoteID(r)
	if e != nil {
		reply(w, e)
		return
	}
	o, e := readObject(r, false)
	if e != nil {
		reply(w, e)
		return
	}
	success, _, e1 := o.boolean("success", true)
	_, _, e2 := o.str("jobRef", true, false, trimmedLength(1, 200))
	_, hasHash, e3 := o.str("resultHash", false, false, trimmedLength(1, 200))
	if e := first(e1, e2, e3, o.done()); e != nil {
		reply(w, e)
		return
	}
	if success && !hasHash {
		reply(w, invalid("resultHash is required when success is true"))
		return
	}
	if internal {
		status, data := s.rpc(r, true, "billing_service_quote_finish_internal", map[string]any{"p_quote": id, "p_success": success})
		relay(w, status, data, false)
		return
	}
	p := merge(actorPayload(ctx), map[string]any{"p_quote": id, "p_success": success})
	status, data := s.rpc(r, true, "billing_service_quote_finish", p)
	relay(w, status, data, false)
}

func (s *Server) readView(name string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ctx, ok := s.authorize(w, r)
		if !ok {
			return
		}
		p := merge(actorPayload(ctx), map[string]any{"p_tenant": ctx.ActiveTenantRef})
		status, data := s.rpc(r, false, name, p)
		relay(w, status, data, false)
	}
}

func first(errs ...*apiError) *apiError {
	for _, e := range errs {
		if e != nil {
			return e
		}
	}
	return nil
}

func sameOwnedDraft(data []byte, expected workloadObject) bool {
	var result struct{ Items []workloadObject }
	if json.Unmarshal(data, &result) != nil {
		return false
	}
	found := false
	for _, row := range result.Items {
		if row["service_ref"] != expected["service_ref"] {
			continue
		}
		if found || row["can_manage"] != true {
			return false
		}
		for k, v := range expected {
			if row[k] != v {
				return false
			}
		}
		found = true
	}
	return found
}

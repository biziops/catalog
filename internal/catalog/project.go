package catalog

import (
	"encoding/json"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strings"
)

var projectSegment = regexp.MustCompile(`^[a-z0-9][a-z0-9._-]*$`)

// authorizeStage narrows a request-local identity without changing the UserHub session.
func (s *Server) authorizeStage(r *http.Request, ctx identityContext, owner, ref, stage string) (identityContext, *apiError) {
	switch stage {
	case "register", "interfaces", "price", "publish", "source", "build", "image", "workload", "rollback":
	default:
		return identityContext{}, fail(403, "unknown publication stage")
	}
	if owner != "" {
		if !strings.HasPrefix(ref, owner+"/") {
			return identityContext{}, fail(403, "service owner mismatch")
		}
		ctx.ActiveTenantRef = owner
	}
	matches := 0
	for _, m := range ctx.Memberships {
		if m.TenantRef == ctx.ActiveTenantRef && m.Status == "active" {
			matches++
		}
	}
	if matches != 1 {
		return identityContext{}, fail(403, "unique service owner membership required")
	}
	if roles(ctx, "admin") {
		return ctx, nil
	}
	if !roles(ctx, "operator") {
		return identityContext{}, fail(403, "project operator required")
	}
	if e := s.stageGrant(r, ctx.ActiveTenantRef, ref, stage); e != nil {
		return identityContext{}, e
	}
	return ctx, nil
}

func (s *Server) publicationContext(r *http.Request, ctx identityContext, ref, stage string) (identityContext, *apiError) {
	query, err := url.ParseQuery(r.URL.RawQuery)
	if err != nil || len(query["ownerTenantRef"]) > 1 || query.Has("ownerTenantRef") && query.Get("ownerTenantRef") == "" {
		return identityContext{}, invalid("invalid ownerTenantRef")
	}
	return s.authorizeStage(r, ctx, query.Get("ownerTenantRef"), ref, stage)
}

func (s *Server) stageGrant(r *http.Request, tenant, ref, stage string) *apiError {
	denied := fail(403, "project %s permission required", stage)
	parts := strings.Split(ref, "/")
	if len(parts) != 3 || parts[0] != tenant || !projectSegment.MatchString(parts[1]) || !projectSegment.MatchString(parts[2]) {
		return denied
	}
	req, err := http.NewRequestWithContext(r.Context(), "POST", strings.TrimRight(s.cfg.IdentityRestURL, "/")+"/rpc/identity_center", strings.NewReader("{}"))
	if err != nil {
		return fail(503, "identity configuration invalid")
	}
	req.Header.Set("Authorization", r.Header.Get("Authorization"))
	req.Header.Set("Content-Type", "application/json")
	resp, err := s.client.Do(req)
	unavailable := fail(502, "project authority unavailable")
	if err != nil {
		return unavailable
	}
	defer resp.Body.Close()
	if resp.StatusCode == 401 || resp.StatusCode == 403 {
		return denied
	}
	if resp.StatusCode != 200 {
		return unavailable
	}
	var data struct {
		Organizations []struct {
			TenantRef, Role string
			Permissions     []struct{ ScopeType, ScopeRef, Role string }
		}
	}
	if json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&data) != nil {
		return unavailable
	}
	for _, org := range data.Organizations {
		if org.TenantRef != tenant || org.Role != "member" {
			continue
		}
		for _, grant := range org.Permissions {
			base := "catalog/" + tenant + "/" + parts[1]
			if grant.ScopeType == "project" && grant.Role == "operator" && (grant.ScopeRef == base+"/"+stage || stage == "register" && grant.ScopeRef == base) {
				return nil
			}
		}
	}
	return denied
}

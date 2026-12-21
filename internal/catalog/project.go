package catalog

import (
	"encoding/json"
	"io"
	"net/http"
	"regexp"
	"strings"
)

var projectSegment = regexp.MustCompile(`^[a-z0-9][a-z0-9._-]*$`)

func (s *Server) projectPublisher(r *http.Request, tenant, ref string) *apiError {
	denied := fail(403, "project registration permission required")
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
			if grant.ScopeType == "project" && grant.ScopeRef == "catalog/"+tenant+"/"+parts[1] && grant.Role == "operator" {
				return nil
			}
		}
	}
	return denied
}

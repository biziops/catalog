package catalog

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"regexp"
)

// Provider is a metering, billing or resource service that Catalog calls for the active organization.
// Any service with the same interface can take the place of the default ones:
//
//	GET  <url>/<path>  lists the organization's resources as a JSON array (only if List is set)
//	POST <url>/<path>  registers one resource from a JSON object
//
// X-RE8CH-Tenant names the verified organization and X-RE8CH-Tenant-Signature is its HMAC-SHA256.
type Provider struct {
	Kind, Name, URL, Path     string
	ContextSecret, WriteToken string
	List                      bool
	// unsigned providers predate the signature and receive the organization name only.
	unsigned bool
}

var providerKind = regexp.MustCompile(`^[a-z][a-z0-9_]{0,39}$`)

// parseProviders reads CATALOG_PROVIDERS. Secrets stay in variables of their own, which the entries name.
func parseProviders(value string, getenv func(string) string) ([]Provider, error) {
	if value == "" {
		return nil, nil
	}
	var entries []struct {
		Kind             string `json:"kind"`
		Name             string `json:"name"`
		URL              string `json:"url"`
		Path             string `json:"path"`
		List             bool   `json:"list"`
		ContextSecretEnv string `json:"contextSecretEnv"`
		WriteTokenEnv    string `json:"writeTokenEnv"`
	}
	if err := json.Unmarshal([]byte(value), &entries); err != nil {
		return nil, fmt.Errorf("CATALOG_PROVIDERS: %w", err)
	}
	providers, seen := []Provider{}, map[string]bool{}
	for _, e := range entries {
		target, err := url.Parse(e.URL)
		if !providerKind.MatchString(e.Kind) || seen[e.Kind] || e.Name == "" || e.Path == "" ||
			err != nil || target.Host == "" || (target.Scheme != "https" && target.Scheme != "http") {
			return nil, fmt.Errorf("CATALOG_PROVIDERS: invalid or repeated provider %q", e.Kind)
		}
		seen[e.Kind] = true
		p := Provider{Kind: e.Kind, Name: e.Name, URL: e.URL, Path: e.Path, List: e.List}
		if e.ContextSecretEnv != "" {
			p.ContextSecret = getenv(e.ContextSecretEnv)
		}
		if e.WriteTokenEnv != "" {
			p.WriteToken = getenv(e.WriteTokenEnv)
		}
		if p.ContextSecret == "" || p.WriteToken == "" {
			return nil, fmt.Errorf("CATALOG_PROVIDERS: %s needs contextSecretEnv and writeTokenEnv", e.Kind)
		}
		providers = append(providers, p)
	}
	return providers, nil
}

func (c Config) providers() []Provider {
	if c.Providers != nil {
		return c.Providers
	}
	return []Provider{
		{Kind: "bifurcate", Name: "Bifurcate 算力", URL: c.BifurcateURL, Path: "api/v1/resources", List: true,
			ContextSecret: c.BifurcateTenantContextSecret, WriteToken: c.BifurcateWriteToken},
		{Kind: "connectool", Name: "ConnecTool MCP 工具", URL: c.ConnecToolURL, Path: "api/v1/external-tools", unsigned: true},
		{Kind: "among_clusters", Name: "AmongClusters 集群与设备", URL: c.AmongClustersURL, Path: "api/v1/external-assets", unsigned: true},
	}
}

func (p Provider) sign(req *http.Request, tenantRef string, mutation bool) {
	req.Header.Set("X-RE8CH-Tenant", tenantRef)
	if p.unsigned {
		return
	}
	mac := hmac.New(sha256.New, []byte(p.ContextSecret))
	mac.Write([]byte(tenantRef))
	req.Header.Set("X-RE8CH-Tenant-Signature", fmt.Sprintf("sha256=%x", mac.Sum(nil)))
	if mutation {
		req.Header.Set("Authorization", "Bearer "+p.WriteToken)
	}
}

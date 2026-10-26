package catalog

import (
	"net/url"
	"os"
	"regexp"
	"strings"
	"testing"
)

// The static frontend fetches the Catalog BFF and exchanges the User Hub
// OAuth code itself, so every origin it calls must be allowed by connect-src.
func TestStaticCSPAllowsFrontendOrigins(t *testing.T) {
	headers, err := os.ReadFile("../../static/_headers")
	if err != nil {
		t.Fatal(err)
	}
	app, err := os.ReadFile("../../static/app.js")
	if err != nil {
		t.Fatal(err)
	}
	directive := regexp.MustCompile(`connect-src ([^;]+)`).FindSubmatch(headers)
	if directive == nil {
		t.Fatal("static/_headers has no connect-src directive")
	}
	allowed := strings.Fields(string(directive[1]))
	bases := regexp.MustCompile(`(?:DATA_RO|DATA_RW|AUTH) = '([^']+)'`).FindAllSubmatch(app, -1)
	if len(bases) != 3 {
		t.Fatalf("expected database read/write and auth bases in static/app.js, found %d", len(bases))
	}
	for _, base := range bases {
		u, err := url.Parse(string(base[1]))
		if err != nil {
			t.Fatal(err)
		}
		origin := u.Scheme + "://" + u.Host
		found := false
		for _, source := range allowed {
			found = found || source == origin
		}
		if !found {
			t.Errorf("connect-src %q does not allow %s", directive[1], origin)
		}
	}
}

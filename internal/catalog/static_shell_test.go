package catalog

import (
	"net/url"
	"os"
	"regexp"
	"strings"
	"testing"
)

// The page shell loads the shared Re8ch navigator and footer from the brand CDN, so the
// served policy must allow every external script and stylesheet that index.html names.
func TestStaticCSPAllowsSharedShell(t *testing.T) {
	headers, err := os.ReadFile("../../static/_headers")
	if err != nil {
		t.Fatal(err)
	}
	page, err := os.ReadFile("../../static/index.html")
	if err != nil {
		t.Fatal(err)
	}
	directive := func(name string) []string {
		m := regexp.MustCompile(name + ` ([^;]+)`).FindSubmatch(headers)
		if m == nil {
			t.Fatalf("static/_headers has no %s directive", name)
		}
		return strings.Fields(string(m[1]))
	}
	allows := func(sources []string, origin string) bool {
		for _, s := range sources {
			if s == origin {
				return true
			}
		}
		return false
	}
	checks := map[string]*regexp.Regexp{
		"script-src": regexp.MustCompile(`<script[^>]+src="(https://[^"]+)"`),
		"style-src":  regexp.MustCompile(`<link rel="stylesheet" href="(https://[^"]+)"`),
	}
	for name, pattern := range checks {
		sources := directive(name)
		for _, match := range pattern.FindAllSubmatch(page, -1) {
			u, err := url.Parse(string(match[1]))
			if err != nil {
				t.Fatal(err)
			}
			if origin := u.Scheme + "://" + u.Host; !allows(sources, origin) {
				t.Errorf("%s does not allow %s", name, origin)
			}
		}
	}
	for _, element := range []string{"<re8ch-navigator", "<re8ch-footer", `src="/session.js`} {
		if !strings.Contains(string(page), element) {
			t.Errorf("index.html is missing %s", element)
		}
	}
	// session.js must run before the scripts that read the access token.
	if strings.Index(string(page), "/session.js") > strings.Index(string(page), "/app.js") {
		t.Error("session.js must load before app.js")
	}
}

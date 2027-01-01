package catalog

import (
	"crypto/hmac"
	"crypto/sha256"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestConfiguredProviderReplacesTheDefaults(t *testing.T) {
	identity := identityBackend(t, "admin")
	defer identity.Close()
	var seen []string
	billing := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mac := hmac.New(sha256.New, []byte("context"))
		mac.Write([]byte(r.Header.Get("X-RE8CH-Tenant")))
		if r.Header.Get("X-RE8CH-Tenant") == "" || r.Header.Get("X-RE8CH-Tenant-Signature") != fmt.Sprintf("sha256=%x", mac.Sum(nil)) {
			t.Error("organization is not signed")
		}
		seen = append(seen, r.Method+" "+r.URL.Path+" "+r.Header.Get("Authorization"))
		if r.Method == http.MethodPost {
			w.WriteHeader(http.StatusCreated)
			io.WriteString(w, `{"id":"r2"}`)
			return
		}
		io.WriteString(w, `[{"id":"r1"}]`)
	}))
	defer billing.Close()
	secrets := map[string]string{"SECRET": "context", "TOKEN": "write"}
	providers, err := parseProviders(`[{"kind":"my_billing","name":"My billing","url":"`+billing.URL+`","path":"v1/items","list":true,"contextSecretEnv":"SECRET","writeTokenEnv":"TOKEN"}]`,
		func(name string) string { return secrets[name] })
	if err != nil {
		t.Fatal(err)
	}
	s := New(Config{IdentityUserURL: identity.URL + "/user", IdentityRestURL: identity.URL, Providers: providers}, http.NotFoundHandler())
	call := func(method, body string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(method, "/catalog/v1/resources", strings.NewReader(body))
		r.Header.Set("Authorization", "Bearer user")
		r.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		s.Handler().ServeHTTP(w, r)
		return w
	}
	if w := call(http.MethodGet, ""); w.Code != 200 || !strings.Contains(w.Body.String(), `"providerNames":{"my_billing":"My billing"}`) || !strings.Contains(w.Body.String(), `"r1"`) {
		t.Fatalf("list: %d %s", w.Code, w.Body.String())
	}
	if w := call(http.MethodPost, `{"providerKind":"my_billing","spec":{}}`); w.Code != 201 {
		t.Fatalf("create: %d %s", w.Code, w.Body.String())
	}
	if w := call(http.MethodPost, `{"providerKind":"bifurcate","spec":{}}`); w.Code != 400 {
		t.Fatalf("a replaced provider was accepted: %d", w.Code)
	}
	if got := strings.Join(seen, ","); got != "GET /v1/items ,POST /v1/items Bearer write" {
		t.Fatalf("provider calls: %s", got)
	}
}

func TestInvalidProvidersAreRefused(t *testing.T) {
	entry := `{"kind":"a","name":"A","url":"https://a.test","path":"x","contextSecretEnv":"S","writeTokenEnv":"T"}`
	for name, value := range map[string]string{
		"not JSON":     `{`,
		"repeated":     `[` + entry + `,` + entry + `]`,
		"no secret":    `[{"kind":"a","name":"A","url":"https://a.test","path":"x"}]`,
		"bad URL":      strings.Replace(`[`+entry+`]`, "https://a.test", "a.test", 1),
		"bad kind":     strings.Replace(`[`+entry+`]`, `"kind":"a"`, `"kind":"A b"`, 1),
		"empty secret": strings.Replace(`[`+entry+`]`, `"S"`, `"UNSET"`, 1),
	} {
		if _, err := parseProviders(value, func(n string) string { return map[string]string{"S": "s", "T": "t"}[n] }); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
}

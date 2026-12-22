package catalog

import (
	"crypto/sha256"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestPublicProbe(t *testing.T) {
	for _, tc := range []struct {
		code        int
		body, state string
	}{{200, "hello", "observed"}, {302, "redirect", "observed"}, {503, strings.Repeat("a", 1<<20+1), "too_large"}} {
		srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path != "/" || r.Header.Get("Authorization") != "" || r.Header.Get("Cookie") != "" {
				t.Error("unexpected request")
			}
			w.Header().Set("Location", "/other")
			w.WriteHeader(tc.code)
			fmt.Fprint(w, tc.body)
		}))
		got := probeHTTPS(t.Context(), srv.URL, srv.Client().Transport)
		srv.Close()
		if got["state"] != tc.state || got["status"] != tc.code {
			t.Fatal(got)
		}
		if tc.state == "observed" && got["sha256"] != fmt.Sprintf("%x", sha256.Sum256([]byte(tc.body))) {
			t.Fatal(got)
		}
		if tc.state == "too_large" && got["sha256"] != nil {
			t.Fatal(got)
		}
	}
	out := workloadObject{"endpoint": "https://other.apps.re8ch.com"}
	addProbe(httptest.NewRequest("POST", "/", nil), out, "org", "app")
	if out["publicProbe"].(workloadObject)["state"] != "unavailable" {
		t.Fatal(out)
	}
}

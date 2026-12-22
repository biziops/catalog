package catalog

import (
	"context"
	"crypto/sha256"
	"fmt"
	"io"
	"net/http"
	"time"
)

func addProbe(r *http.Request, result workloadObject, owner, name string) {
	endpoint, _ := result["endpoint"].(string)
	if endpoint == "" || endpoint != canonicalURL(owner, name) {
		result["publicProbe"] = workloadObject{"state": "unavailable"}
		return
	}
	result["publicProbe"] = probeHTTPS(r.Context(), endpoint, http.DefaultTransport)
}

// Keep the public request independent of the authenticated tenant transport.
func probeHTTPS(ctx context.Context, endpoint string, transport http.RoundTripper) workloadObject {
	client := http.Client{Transport: transport, Timeout: 5 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint+"/", nil)
	if err != nil {
		return workloadObject{"state": "invalid_endpoint"}
	}
	req.Header.Set("Accept-Encoding", "identity")
	req.Header.Set("Cache-Control", "no-cache")
	res, err := client.Do(req)
	if err != nil {
		return workloadObject{"state": "transport_error"}
	}
	defer res.Body.Close()
	out := workloadObject{"status": res.StatusCode}
	h := sha256.New()
	const limit = 1 << 20
	n, err := io.Copy(h, io.LimitReader(res.Body, limit+1))
	switch {
	case err != nil:
		out["state"] = "read_error"
	case n > limit:
		out["state"] = "too_large"
	default:
		out["state"] = "observed"
		out["sha256"] = fmt.Sprintf("%x", h.Sum(nil))
		out["bytes"] = n
	}
	return out
}

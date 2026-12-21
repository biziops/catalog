package catalog

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestWorkloadLifecycle(t *testing.T) {
	ref := "acme/search/api"
	ns, name := "acme-default", "catalog-demo"
	v1 := workloadRevision{"registry.re8ch.com/acme/search/api@sha256:" + strings.Repeat("a", 64), 8080}
	v2 := workloadRevision{"registry.re8ch.com/acme/search/api@sha256:" + strings.Repeat("b", 64), 8081}
	if !v1.valid(ref) || v2.valid("acme/other/api") || (workloadRevision{"registry.re8ch.com/acme/search/api:latest", 8080}).valid(ref) {
		t.Fatal("digest binding")
	}
	svc := workloadManifest("Service", ns, ref, name, v1, nil, workloadRevision{})
	if svc["spec"].(workloadObject)["type"] != "ClusterIP" {
		t.Fatal("unexpected public exposure")
	}
	var live *workloadLive
	var current workloadRevision
	for _, next := range []workloadRevision{v1, v2, v1} {
		obj := workloadManifest("Deployment", ns, ref, name, next, live, current)
		meta := obj["metadata"].(workloadObject)
		if live != nil && meta["resourceVersion"] != "42" {
			t.Fatal("missing optimistic concurrency")
		}
		meta["resourceVersion"] = "42"
		raw, _ := json.Marshal(obj)
		result := workloadObject{"exit_code": float64(0), "truncated": false, "stdout": string(raw), "tenantRef": "acme", "namespace": ns}
		if _, e := decodeWorkload(result, "acme", ns, "acme/other/api", name); e == nil {
			t.Fatal("accepted foreign object")
		}
		row, e := decodeWorkload(result, "acme", ns, ref, name)
		if e != nil {
			t.Fatal(e)
		}
		if live != nil {
			var previous workloadRevision
			if json.Unmarshal([]byte(row.Metadata.Annotations[workloadPrevious]), &previous) != nil || previous != current {
				t.Fatal("incorrect rollback revision")
			}
		}
		live = row
		current, e = workloadCurrent(live, ref)
		if e != nil || current != next {
			t.Fatal("live revision mismatch")
		}
	}
}

func TestWorkloadReadFailsClosed(t *testing.T) {
	r := workloadObject{"tenantRef": "acme", "namespace": "ns", "exit_code": float64(1), "truncated": false, "stderr": "Forbidden"}
	for _, msg := range []string{"Forbidden", "timeout", `(NotFound) deployments.apps "other" not found`} {
		r["stderr"] = msg
		if _, err := decodeWorkload(r, "acme", "ns", "acme/p/s", "demo"); err == nil {
			t.Fatal("allowed create after", msg)
		}
	}
	r["stderr"] = `Error from server (NotFound): deployments.apps "demo" not found`
	if v, e := decodeWorkload(r, "acme", "ns", "acme/p/s", "demo"); v != nil || e != nil {
		t.Fatal("explicit not found not recognized")
	}
}

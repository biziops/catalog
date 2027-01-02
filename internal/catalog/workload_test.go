package catalog

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestWorkloadLifecycle(t *testing.T) {
	ref := "acme/search/api"
	ns, name := "acme-default", "catalog-demo"
	v1 := workloadRevision{"registry.re8ch.com/acme/search/api@sha256:" + strings.Repeat("a", 64), 8080, "", 0, workloadResources{}}
	v2 := workloadRevision{"registry.re8ch.com/acme/search/api@sha256:" + strings.Repeat("b", 64), 8081, "", 0, workloadResources{}}
	if !v1.valid(ref) || v2.valid("acme/other/api") || (workloadRevision{"registry.re8ch.com/acme/search/api:latest", 8080, "", 0, workloadResources{}}).valid(ref) {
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

func TestManagedWorkloadRevision(t *testing.T) {
	ref, name := "acme/search/api", "catalog-demo"
	v1 := workloadRevision{"registry.re8ch.com/acme/search/api@sha256:" + strings.Repeat("a", 64), 8080, "", 0, workloadResources{}}
	v2 := workloadRevision{"registry.re8ch.com/acme/search/api@sha256:" + strings.Repeat("b", 64), 8081, "", 0, workloadResources{}}
	row := managedClaim("acme", ref, name, v2, v1, 600, true)
	row["metadata"].(workloadObject)["namespace"] = "acme-default"
	live, rev, e := decodeManaged(row, "acme", ref, name)
	if e != nil || rev != v2 || live.Spec.TTLSeconds != 600 || !live.Spec.Parameters.Exposure.Enabled {
		t.Fatal("missing managed revision")
	}
	var previous workloadRevision
	if json.Unmarshal([]byte(live.Spec.Parameters.Env["CATALOG_PREVIOUS"]), &previous) != nil || previous != v1 {
		t.Fatal("missing previous revision")
	}
	if _, _, err := decodeManaged(row, "other", ref, name); err == nil {
		t.Fatal("cross-tenant access")
	}
	row["spec"].(workloadObject)["parameters"].(workloadObject)["imageDigest"] = v1.Image
	if _, _, err := decodeManaged(row, "acme", ref, name); err == nil {
		t.Fatal("unexpected image drift accepted")
	}
}

func TestScalePreservesHistory(t *testing.T) {
	ref := "acme/search/api"
	rev := workloadRevision{"registry.re8ch.com/acme/search/api@sha256:" + strings.Repeat("a", 64), 8080, "", 0, workloadResources{}}
	prev := workloadRevision{"registry.re8ch.com/acme/search/api@sha256:" + strings.Repeat("b", 64), 8081, "", 0, workloadResources{}}
	obj := workloadManifest("Deployment", "acme-default", ref, "catalog-demo", rev, nil, prev)
	for _, target := range []int{0, 1} {
		raw, _ := json.Marshal(obj)
		var live workloadLive
		if err := json.Unmarshal(raw, &live); err != nil {
			t.Fatal(err)
		}
		live.Metadata.ResourceVersion = "123"
		if noop, e := scaleManifest(&live, ref, rev, target != 0); noop != nil || e != nil {
			t.Fatal("retry not idempotent")
		}
		next, e := scaleManifest(&live, ref, rev, target == 0)
		if e != nil || next["spec"].(workloadObject)["replicas"] != target {
			t.Fatal("scale failed")
		}
		meta := next["metadata"].(workloadObject)
		if meta["resourceVersion"] != "123" || meta["annotations"].(workloadObject)[workloadPrevious] != live.Metadata.Annotations[workloadPrevious] {
			t.Fatal("lost version or history")
		}
		*live.Spec.Replicas = 2
		if _, e := scaleManifest(&live, ref, rev, true); e == nil {
			t.Fatal("scaled drifted deployment")
		}
		obj = next
	}
}

func TestPublicationHealthRequiresCurrentReplicaAndService(t *testing.T) {
	ref := "acme/search/api"
	name := catalogWorkloadName(ref)
	rev := workloadRevision{"registry.re8ch.com/acme/search/api@sha256:" + strings.Repeat("a", 64), 8080, "", 0, workloadResources{}}
	live := func(kind string) *workloadLive {
		var item workloadLive
		raw, _ := json.Marshal(workloadManifest(kind, "acme-default", ref, name, rev, nil, workloadRevision{}))
		if err := json.Unmarshal(raw, &item); err != nil {
			t.Fatal(err)
		}
		return &item
	}
	dep, svc := live("Deployment"), live("Service")
	dep.Metadata.Generation = 3
	dep.Status.ObservedGeneration = 3
	dep.Status.Replicas = 1
	dep.Status.UpdatedReplicas = 1
	dep.Status.ReadyReplicas = 1
	dep.Status.AvailableReplicas = 1
	if got, e := publishableRevision(dep, svc, name, ref); e != nil || got != rev {
		t.Fatal(got, e)
	}
	if _, e := publishableRevision(dep, nil, name, ref); e == nil {
		t.Fatal("missing service")
	}
	if _, e := publishableRevision(dep, svc, name, "other/demo/api"); e == nil {
		t.Fatal("foreign revision")
	}
	dep.Status.ReadyReplicas = 0
	if _, e := publishableRevision(dep, svc, name, ref); e == nil {
		t.Fatal("unready")
	}
	dep.Status.ReadyReplicas = 1
	dep.Status.ObservedGeneration = 2
	if _, e := publishableRevision(dep, svc, name, ref); e == nil {
		t.Fatal("stale")
	}
}

func TestScopedInputPreview(t *testing.T) {
	digest := "sha256:" + strings.Repeat("a", 64)
	image := "registry.re8ch.com/acme/search/api@" + digest
	result := workloadObject{"applied": false, "namespace": "acme-default", "tenantRef": "acme"}
	plan := workloadObject{"authorized": false, "workload": "acme-default/catalog-abc", "revision": digest, "templateSha256": strings.Repeat("b", 64), "inputs": "do-not-forward"}
	check := func() bool {
		summary, ok := checkedInputPlan(result, plan, "acme", "acme-default", "catalog-abc", image)
		if _, leaked := summary["inputs"]; leaked {
			t.Fatal("unexpected executor data")
		}
		return ok
	}
	if !check() {
		t.Fatal("rejected matching plan")
	}
	for _, v := range []workloadObject{result, plan} {
		for k, old := range v {
			if k == "inputs" {
				continue
			}
			v[k] = true
			if check() {
				t.Errorf("accepted mismatch for %s", k)
			}
			delete(v, k)
			if check() {
				t.Errorf("accepted missing %s", k)
			}
			v[k] = old
		}
	}
}

func TestMetricsPortRegistration(t *testing.T) {
	ref := "acme/search/api"
	name := catalogWorkloadName(ref)
	rev := workloadRevision{Image: "registry.re8ch.com/acme/search/api@sha256:" + strings.Repeat("a", 64), Port: 8080, Metrics: 9100}
	same := rev
	same.Metrics = same.Port
	if !rev.valid(ref) || same.valid(ref) {
		t.Fatal("metrics port validation")
	}
	live := func(kind string) (*workloadLive, map[string]any) {
		raw, _ := json.Marshal(workloadManifest(kind, "acme-default", ref, name, rev, nil, workloadRevision{}))
		var item workloadLive
		var obj map[string]any
		if json.Unmarshal(raw, &item) != nil || json.Unmarshal(raw, &obj) != nil {
			t.Fatal(kind)
		}
		return &item, obj
	}
	dep, depObj := live("Deployment")
	if got, e := workloadCurrent(dep, ref); e != nil || got != rev {
		t.Fatal(got, e)
	}
	spec := depObj["spec"].(map[string]any)
	pod := spec["template"].(map[string]any)["metadata"].(map[string]any)["labels"].(map[string]any)
	selector := spec["selector"].(map[string]any)["matchLabels"].(map[string]any)
	if pod[scrapeLabel] != "true" || len(selector) != 1 {
		t.Fatal("the scrape label belongs on the pod, not in the immutable selector")
	}
	svc, svcObj := live("Service")
	if !serviceMetrics(svc) || !exposableService(svc, name) {
		t.Fatal("a metrics port must not block exposure")
	}
	labels := svcObj["metadata"].(map[string]any)["labels"].(map[string]any)
	if labels[scrapeLabel] != "true" || labels["observability.re8ch.com/tier"] != "standard" || len(svcObj["spec"].(map[string]any)["selector"].(map[string]any)) != 1 {
		t.Fatal("service is not discoverable", svcObj)
	}
	rev.Metrics = 0
	if plain, _ := live("Service"); serviceMetrics(plain) {
		t.Fatal("unregistered service exposes metrics")
	}
}

func TestWorkloadResources(t *testing.T) {
	ref, ns, name := "acme/search/api", "acme-default", "catalog-demo"
	// The stored form of a revision from before sizes existed.
	var old workloadRevision
	if json.Unmarshal([]byte(`{"image":"registry.re8ch.com/acme/search/api@sha256:`+strings.Repeat("a", 64)+`","port":8080}`), &old) != nil || !old.valid(ref) {
		t.Fatal("old revision rejected")
	}
	sized := old
	var e *apiError
	if sized.Resources, e = readResources([]byte(`{"cpuMillis":3000,"memoryMiB":6144,"diskGiB":20}`)); e != nil || !sized.valid(ref) {
		t.Fatal(e)
	}
	read := func(obj workloadObject) (*workloadLive, workloadRevision) {
		raw, _ := json.Marshal(obj)
		var live workloadLive
		if err := json.Unmarshal(raw, &live); err != nil {
			t.Fatal(err)
		}
		rev, e := workloadCurrent(&live, ref)
		if e != nil {
			t.Fatal(e)
		}
		return &live, rev
	}
	limits := func(obj workloadObject) string {
		raw, _ := json.Marshal(obj["spec"].(workloadObject)["template"].(workloadObject)["spec"].(workloadObject)["containers"].([]any)[0].(workloadObject)["resources"])
		return string(raw)
	}
	obj := workloadManifest("Deployment", ns, ref, name, sized, nil, old)
	if limits(obj) != `{"limits":{"cpu":"3000m","ephemeral-storage":"20Gi","memory":"6144Mi"},"requests":{"cpu":"750m","ephemeral-storage":"1Gi","memory":"1536Mi"}}` {
		t.Fatal(limits(obj))
	}
	live, current := read(obj)
	if current != sized {
		t.Fatal("size lost in the live revision")
	}
	// Rolling back to the old revision restores the default size.
	var previous workloadRevision
	if json.Unmarshal([]byte(live.Metadata.Annotations[workloadPrevious]), &previous) != nil || previous != old {
		t.Fatal("previous revision")
	}
	back := workloadManifest("Deployment", ns, ref, name, previous, live, current)
	if _, rev := read(back); rev != old || limits(back) != `{"limits":{"cpu":"250m","memory":"256Mi"},"requests":{"cpu":"10m","memory":"32Mi"}}` {
		t.Fatal("rollback kept the new size")
	}
	if v, e := readResources([]byte(`{"cpuMillis":250,"memoryMiB":256}`)); e != nil || v != (workloadResources{}) {
		t.Fatal("default size is not the zero value")
	}
	for _, bad := range []string{`null`, `[]`, `{}`, `{"cpuMillis":1000}`, `{"cpuMillis":4001,"memoryMiB":256}`, `{"cpuMillis":1000,"memoryMiB":8193}`, `{"cpuMillis":1000,"memoryMiB":256,"diskGiB":21}`, `{"cpuMillis":1000,"memoryMiB":256,"gpu":1}`} {
		if _, e := readResources([]byte(bad)); e == nil {
			t.Fatal("accepted", bad)
		}
	}
}

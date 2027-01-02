package catalog

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestInputLifecycle(t *testing.T) {
	raw := `[{"kind":"secret","version":"v1","target":"npm","bindingRef":"binding://acme/provider/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}]`
	items, e := externalInputs([]byte(raw), "acme", true)
	if e != nil {
		t.Fatal(e)
	}
	for _, s := range []string{strings.Replace(raw, "acme", "other", 1), strings.Replace(raw, "npm", "../bad", 1), strings.Replace(raw, "{", `{"value":"bad",`, 1)} {
		if _, err := externalInputs([]byte(s), "acme", true); err == nil {
			t.Fatal("invalid input accepted")
		}
	}
	source := workloadObject{"context": "https://github.com/acme/app", "revision": strings.Repeat("a", 40), "externalInputs": items}
	p := workloadObject{"target": "acme/search/api:tag", "files": nil}
	if gitPayload(p, source) != nil || p["context"] != source["context"] {
		t.Fatal(p)
	}
	if _, ok := p["files"]; ok {
		t.Fatal("inline files")
	}
	old := p["target"]
	items[0]["version"] = "v2"
	if gitPayload(p, source) != nil || p["target"] == old {
		t.Fatal("version ignored")
	}
	rev := workloadRevision{"registry.re8ch.com/acme/search/api@sha256:" + strings.Repeat("a", 64), 8080, raw, 0, workloadResources{}}
	manifest := workloadManifest("Deployment", "acme", "acme/search/api", "app", rev, nil, workloadRevision{})
	data, _ := json.Marshal(manifest)
	var live workloadLive
	if json.Unmarshal(data, &live) != nil {
		t.Fatal("manifest")
	}
	current, err := workloadCurrent(&live, "acme/search/api")
	if err != nil || current != rev {
		t.Fatal(current, err)
	}
	refs, e := executorInputs(current.Inputs, "acme")
	if e != nil || refs[0]["binding_ref"] == nil {
		t.Fatal(e)
	}
}

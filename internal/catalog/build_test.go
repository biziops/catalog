package catalog

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestBuildSnapshot(t *testing.T) {
	for _, path := range []string{"../main", "/app", "dir/.git/config", "a//b", "src/main.go"} {
		raw, _ := json.Marshal(map[string]string{"Dockerfile": "FROM scratch", path: "hello"})
		_, e := sourceTree(object{"files": raw})
		if (e == nil) != (path == "src/main.go") {
			t.Fatal(path)
		}
	}
}
func TestBuildBinding(t *testing.T) {
	id := "op_" + strings.Repeat("a", 32)
	digest := "sha256:" + strings.Repeat("b", 64)
	data := map[string]any{"operationId": id, "state": "Ready", "digest": digest, "target": "tenant/project/demo:tag", "secret": "private"}
	out, e := buildResponse(data, "tenant/project/demo", "project/demo", id)
	if e != nil || len(out) != 4 || out["imageRef"] != "registry.re8ch.com/tenant/project/demo@"+digest {
		t.Fatal(out)
	}
	if _, e := buildResponse(data, "tenant/project/other", "project/other", id); e == nil {
		t.Fatal("wrong service")
	}
}

func TestSourcePathCollisionIsConflict(t *testing.T) {
	_, e := sourceTree(object{"files": json.RawMessage(`{"Dockerfile":"FROM scratch","src":"","src/app":"hello"}`)})
	if e == nil || e.status != 409 {
		t.Fatal(e)
	}
}

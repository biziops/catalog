package catalog

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"regexp"
	"strings"
)

const inputAnnotation = "catalog.re8ch.com/workload-inputs"

var bindingPath = regexp.MustCompile("^[a-zA-Z0-9_][a-zA-Z0-9_.-]*(/[a-zA-Z0-9_-][a-zA-Z0-9_.-]*)*$")
var gitLocation = regexp.MustCompile("^https://github[.]com/[a-zA-Z0-9_-][a-zA-Z0-9_.-]*/[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$")
var gitSHA = regexp.MustCompile("^[a-f0-9]{40}$")
var inputVersion = regexp.MustCompile("^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$")
var fileSHA = regexp.MustCompile("^[a-f0-9]{64}$")

func externalInputs(raw []byte, tenant string, build bool) ([]workloadObject, *apiError) {
	var items []workloadObject
	bad := invalid("invalid versioned external inputs")
	if json.Unmarshal(raw, &items) != nil || len(items) < 1 || len(items) > 16 {
		return nil, bad
	}
	ref := regexp.MustCompile("^binding://" + regexp.QuoteMeta(tenant) + "/provider/[0-9a-f]{32}$")
	total := 0
	var paths []string
	for _, item := range items {
		target, _ := item["target"].(string)
		v, _ := item["version"].(string)
		b, _ := item["bindingRef"].(string)
		if len(target) > 240 || !bindingPath.MatchString(target) || !inputVersion.MatchString(v) || !regexp.MustCompile("^binding://[a-z0-9-]+/provider/[a-f0-9]{32}$").MatchString(b) {
			return nil, bad
		}
		if !ref.MatchString(b) {
			return nil, fail(403, "tenant binding denied")
		}
		for _, p := range paths {
			if strings.HasPrefix(p+"/", target+"/") || strings.HasPrefix(target+"/", p+"/") {
				return nil, fail(409, "input targets overlap")
			}
		}
		paths = append(paths, target)
		switch item["kind"] {
		case "secret":
			if len(item) != 4 || build && !regexp.MustCompile("^[a-z][a-z0-9-]{0,62}$").MatchString(target) {
				return nil, bad
			}
		case "file", "config":
			n, _ := item["sizeBytes"].(float64)
			hash, _ := item["sha256"].(string)
			if len(item) != 6 || n < 1 || n > 1048576 || n != float64(int(n)) || !fileSHA.MatchString(hash) {
				return nil, bad
			}
			total += int(n)
			if total > 1048576 {
				return nil, fail(409, "aggregate input budget exceeded")
			}
			if build {
				for _, p := range strings.Split(strings.ToLower(target), "/") {
					if p == "dockerfile" || p == "dockerfile.dockerignore" {
						return nil, fail(409, "source path protected")
					}
				}
			}
		default:
			return nil, bad
		}
	}
	return items, nil
}

func gitPayload(payload, source workloadObject) *apiError {
	if payload["registryMode"] == "shared" {
		return fail(409, "dedicated registry required for Git inputs")
	}
	delete(payload, "files")
	for _, key := range []string{"context", "revision", "externalInputs"} {
		payload[key] = source[key]
	}
	base, _, _ := strings.Cut(payload["target"].(string), ":")
	snapshot, _ := json.Marshal([]any{base, source, payload["credentialRef"]})
	tag := fmt.Sprintf("src-%x", sha256.Sum256(snapshot))
	payload["idempotencyKey"] = tag
	payload["target"] = base + ":" + tag
	return nil
}
func executorInputs(raw, owner string) ([]workloadObject, *apiError) {
	items, e := externalInputs([]byte(raw), owner, false)
	if e != nil {
		return nil, e
	}
	for _, i := range items {
		i["binding_ref"] = i["bindingRef"]
		delete(i, "bindingRef")
		if n, ok := i["sizeBytes"]; ok {
			i["size_bytes"] = n
			delete(i, "sizeBytes")
		}
	}
	return items, nil
}

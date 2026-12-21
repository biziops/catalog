package catalog

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"net/http"
	"regexp"
	"strings"
)

var buildIDPattern = regexp.MustCompile("^op_[a-f0-9]{32}$")
var buildDigestPattern = regexp.MustCompile("^sha256:[a-f0-9]{64}$")
var buildSegment = regexp.MustCompile("^[a-z0-9]+([._-][a-z0-9]+)*$")
var buildPath = regexp.MustCompile("^[a-zA-Z0-9_.-]+(/[a-zA-Z0-9_.-]+)*$")

func (s *Server) buildRoutes() []route {
	return []route{
		{"POST", "/catalog/v1/builds", "createBuild", s.build},
		{"GET", "/catalog/v1/builds/{buildId}", "getBuild", s.build},
	}
}

func sourceTree(o object) (map[string]string, *apiError) {
	raw, ok := o.take("files")
	var files map[string]string
	if !ok || len(raw) > 65536 || json.Unmarshal(raw, &files) != nil || len(files) > 128 || files["Dockerfile"] == "" {
		return nil, invalid("expected up to 128 UTF-8 source files including Dockerfile within 64 KiB")
	}
	for path := range files {
		if len(path) > 240 || !buildPath.MatchString(path) {
			return nil, invalid("invalid source path")
		}
		parts := strings.Split(path, "/")
		for i, part := range parts {
			if part == "." || part == ".." || part == ".git" {
				return nil, invalid("invalid source path")
			}
			if _, exists := files[strings.Join(parts[:i], "/")]; exists {
				return nil, invalid("source path collision")
			}
		}
	}
	return files, nil
}

func (s *Server) build(w http.ResponseWriter, r *http.Request) {
	ctx, ok := s.authorize(w, r)
	if !ok {
		return
	}
	ref := r.URL.Query().Get("serviceRef")
	id := r.PathValue("buildId")
	var files map[string]string
	var credential string
	stages := []string{"build"}
	if r.Method == "POST" {
		o, e := readObject(r, false)
		if e != nil {
			reply(w, e)
			return
		}
		var e1, e2, e3 *apiError
		ref, _, e1 = o.str("serviceRef", true, false, checkServiceRef)
		credential, _, e2 = o.str("credentialRef", false, false, length(1, 256))
		files, e3 = sourceTree(o)
		if err := first(e1, e2, e3, o.done()); err != nil {
			reply(w, err)
			return
		}
		stages = []string{"source", "build", "image"}
	} else if !buildIDPattern.MatchString(id) {
		reply(w, invalid("invalid buildId"))
		return
	}
	parts := strings.Split(ref, "/")
	if len(parts) != 3 || checkServiceRef(ref) != nil || !buildSegment.MatchString(parts[1]) || !buildSegment.MatchString(parts[2]) {
		reply(w, invalid("expected tenant/project/service"))
		return
	}
	for _, stage := range stages {
		var denied *apiError
		ctx, denied = s.authorizeStage(r, ctx, parts[0], ref, stage)
		if denied != nil {
			reply(w, denied)
			return
		}
	}
	repo := parts[1] + "/" + parts[2]
	args := map[string]any{"action": "get", "operation_id": id}
	if files != nil {
		snapshot, _ := json.Marshal([]any{ref, files, credential})
		tag := fmt.Sprintf("src-%x", sha256.Sum256(snapshot))
		args = map[string]any{"action": "start", "apply": true, "files": files, "repository": repo, "tag": tag, "idempotency_key": tag}
		if credential != "" {
			if !regexp.MustCompile("^credential://harbor/" + regexp.QuoteMeta(parts[0]) + "/[a-f0-9]{32}$").MatchString(credential) {
				reply(w, invalid("invalid Harbor credential reference"))
				return
			}
			args["credential_ref"] = credential
		}
	}
	data, err := s.tenantTool(r, ctx.ActiveTenantRef, "runtime_image_build", args)
	if err != nil {
		reply(w, err)
		return
	}
	out, e := buildResponse(data, ref, repo, id)
	if e != nil {
		reply(w, e)
		return
	}
	write(w, 200, out)
}

func buildResponse(data map[string]any, ref, repo, id string) (map[string]any, *apiError) {
	op, _ := data["operationId"].(string)
	target, _ := data["target"].(string)
	prefix, tag, _ := strings.Cut(target, ":")
	project, actual, _ := strings.Cut(prefix, "/")
	state, _ := data["state"].(string)
	if !buildIDPattern.MatchString(op) || (id != "" && id != op) || !projectSegment.MatchString(project) || actual != repo || tag == "" {
		return nil, fail(502, "invalid build binding")
	}
	out := map[string]any{"operationId": op, "state": state, "serviceRef": ref}
	switch state {
	case "Pending", "Running", "Cancelled", "Failed":
	case "Ready":
		digest, _ := data["digest"].(string)
		if !buildDigestPattern.MatchString(digest) {
			return nil, fail(502, "invalid build digest")
		}
		out["imageRef"] = "registry.re8ch.com/" + prefix + "@" + digest
	default:
		return nil, fail(502, "invalid build state")
	}
	return out, nil
}

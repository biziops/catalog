package catalog

import (
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"regexp"
	"strings"
	"time"
)

var buildIDPattern = regexp.MustCompile("^op_[a-f0-9]{32}$")
var buildDigestPattern = regexp.MustCompile("^sha256:[a-f0-9]{64}$")
var buildSegment = regexp.MustCompile("^[a-z0-9]+([._-][a-z0-9]+)*$")
var buildPath = regexp.MustCompile("^[a-zA-Z0-9_.-]+(/[a-zA-Z0-9_.-]+)*$")

func (s *Server) buildRoutes() []route {
	return []route{
		{"POST", "/catalog/v1/builds/authorize", "authorizeInlineBuild", s.build},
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
				return nil, fail(http.StatusConflict, "source path collision")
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
	if id == "authorize" {
		w.Header().Set("Allow", http.MethodPost)
		reply(w, fail(http.StatusMethodNotAllowed, "method not allowed"))
		return
	}
	var files map[string]string
	var credential string
	var gitSource workloadObject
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
		if raw, exists := o.take("externalInputs"); exists {
			context, _, ce := o.str("context", true, false, checker(gitLocation, "GitHub HTTPS source required"))
			revision, _, re := o.str("revision", true, false, checker(gitSHA, "commit required"))
			items, ie := externalInputs(raw, ctx.ActiveTenantRef, true)
			e3 = first(ce, re, ie)
			gitSource = workloadObject{"context": context, "revision": revision, "externalInputs": items}
		} else {
			files, e3 = sourceTree(o)
		}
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
	active := ctx.ActiveTenantRef
	for _, stage := range stages {
		var denied *apiError
		ctx, denied = s.authorizeStage(r, ctx, parts[0], ref, stage)
		if denied != nil {
			reply(w, denied)
			return
		}
	}
	repo := parts[1] + "/" + parts[2]
	var data map[string]any
	var err *apiError
	if files != nil || gitSource != nil {
		if r.URL.Path == "/catalog/v1/builds/authorize" {
			if parts[0] != active {
				reply(w, fail(403, "select service owner organization"))
				return
			}
			if e := s.registeredOwner(r, ctx, active, ref); e != nil {
				reply(w, e)
				return
			}
			payload, e := s.authorizeInline(r, parts[0], ref, repo, files, credential)
			if e != nil {
				reply(w, e)
				return
			}
			w.Header().Set("Cache-Control", "no-store")
			if gitSource != nil {
				if err := gitPayload(payload, gitSource); err != nil {
					reply(w, err)
					return
				}
			}
			write(w, 200, payload)
			return
		}
		input := workloadObject{"serviceRef": ref, "files": files}
		if gitSource != nil {
			input = gitSource
			input["serviceRef"] = ref
		}
		if credential != "" {
			input["credentialRef"] = credential
		}
		data, err = s.submitInline(r, input)
	} else {
		data, err = s.tenantTool(r, ctx.ActiveTenantRef, ref, "runtime_image_build", workloadObject{"action": "get", "operation_id": id})
	}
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
	host := "registry.re8ch.com/"
	if prefix == "re8ch/workloads/"+ref {
		host = "workload-images.service.re8ch.com/"
		actual = repo
	}
	if !buildIDPattern.MatchString(op) || (id != "" && id != op) || !projectSegment.MatchString(project) || actual != repo || tag == "" {
		return nil, fail(502, "invalid build binding")
	}
	out := map[string]any{"operationId": op, "state": state, "serviceRef": ref}
	switch state {
	case "Pending", "Running", "Cancelled", "Failed":
		switch data["stage"] {
		case "supplier", "build", "push", "sign", "verify", "source":
			out["stage"] = data["stage"]
		}
		switch data["reason"] {
		case "SourceAuthorizationRequired", "SourceRepositoryDenied", "SourceRevisionNotFound", "BuildExecutionFailed", "BuildDigestMissing", "BuildNetworkUnavailable", "BuildRegistryAuthorizationDenied", "BuildSandboxDenied", "BuildStepFailed", "BuildTimeout", "ValueError", "HTTPError", "RuntimeError", "CalledProcessError", "PermissionError", "OSError":
			out["reason"] = data["reason"]
		}
	case "Ready":
		digest, _ := data["digest"].(string)
		if !buildDigestPattern.MatchString(digest) {
			return nil, fail(502, "invalid build digest")
		}
		out["imageRef"] = host + prefix + "@" + digest
	default:
		return nil, fail(502, "invalid build state")
	}
	return out, nil
}

const workerURL = "http://harbor-supply-chain.tenant-infrastructure.svc/v1/catalog/builds"

func (s *Server) submitInline(r *http.Request, input workloadObject) (workloadObject, *apiError) {
	raw, _ := json.Marshal(input)
	if len(raw) > 131072 {
		return nil, invalid("encoded source too large")
	}
	endpoint := workerURL
	if input["externalInputs"] != nil {
		endpoint += "/with-inputs"
	}
	req, err := http.NewRequestWithContext(r.Context(), "POST", endpoint, bytes.NewReader(raw))
	if err != nil {
		return nil, fail(503, "worker unavailable")
	}
	req.Header.Set("Authorization", r.Header.Get("Authorization"))
	req.Header.Set("Content-Type", "application/json")
	client := *s.client
	client.Timeout = 90 * time.Second
	client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	resp, err := client.Do(req)
	if err != nil {
		return nil, fail(502, "build submission unconfirmed")
	}
	defer resp.Body.Close()
	switch resp.StatusCode {
	case 202:
	case 401, 403, 409, 422, 429:
		return nil, fail(resp.StatusCode, "build request rejected")
	default:
		return nil, fail(502, "unexpected build worker response")
	}
	var data workloadObject
	if json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&data) != nil {
		return nil, fail(502, "invalid build receipt")
	}
	return data, nil
}

// The worker reauthorizes the original caller and uses only this canonical payload.
func (s *Server) authorizeInline(r *http.Request, tenant, ref, repo string, files map[string]string, requested string) (workloadObject, *apiError) {
	result, e := s.tenantTool(r, tenant, ref, "service_instance_list", workloadObject{})
	if e != nil {
		return nil, e
	}
	if result["tenantRef"] != tenant {
		return nil, fail(403, "registry owner mismatch")
	}
	items, _ := result["instances"].([]any)
	project, robot := "", ""
	pattern := regexp.MustCompile("^credential://harbor/" + regexp.QuoteMeta(tenant) + "/[a-f0-9]{32}$")
	for _, raw := range items {
		item, _ := raw.(workloadObject)
		spec, _ := item["spec"].(workloadObject)
		params, _ := spec["parameters"].(workloadObject)
		meta, _ := item["metadata"].(workloadObject)
		status, _ := item["status"].(workloadObject)
		access, _ := status["access"].(workloadObject)
		gen, _ := meta["generation"].(float64)
		p, _ := access["project"].(string)
		c, _ := access["robotCredentialRef"].(string)
		if access["registryMode"] == "shared" || spec["tenantRef"] != tenant || spec["serviceClass"] != "registry.harbor.v1" || spec["plan"] != "build-push" || spec["lifecycle"] != "Requested" || params["project"] != p || !projectSegment.MatchString(p) || meta["deletionTimestamp"] != nil || gen <= 0 || status["observedGeneration"] != gen || status["phase"] != "Ready" || access["credentialVerified"] != true || !pattern.MatchString(c) || requested != "" && requested != c {
			continue
		}
		if robot != "" {
			return nil, fail(409, "select a unique registry credential")
		}
		project, robot = p, c
	}
	if robot == "" {
		if requested != "" || !verifiedShared(result, tenant) {
			return nil, fail(409, "verified push registry required")
		}
		if e := s.registryGrant(r, tenant, ref); e != nil {
			return nil, e
		}
		project = "re8ch"
		repo = "workloads/" + ref
	}
	snapshot, _ := json.Marshal([]any{ref, files, robot})
	tag := fmt.Sprintf("src-%x", sha256.Sum256(snapshot))
	payload := workloadObject{"tenant": tenant, "project": project, "target": project + "/" + repo + ":" + tag, "context": "inline", "dockerfile": "Dockerfile", "platforms": []string{"linux/amd64"}, "buildArgs": workloadObject{}, "credentialRef": robot, "attestations": workloadObject{"sbom": true, "provenance": "mode=max"}, "sign": true, "scan": true, "idempotencyKey": tag, "files": files}
	if robot == "" {
		delete(payload, "credentialRef")
		payload["registryMode"] = "shared"
	}
	return payload, nil
}

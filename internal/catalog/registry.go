package catalog

import (
	"net/http"
	"strings"
)

func (s *Server) prepareRegistry(w http.ResponseWriter, r *http.Request) {
	ctx, ok := s.authorize(w, r)
	if !ok {
		return
	}
	obj, e := readObject(r, false)
	if e != nil {
		reply(w, e)
		return
	}
	ref, _, err := obj.str("serviceRef", true, false, checkServiceRef)
	if e = first(err, obj.done()); e != nil {
		reply(w, e)
		return
	}
	owner := ctx.ActiveTenantRef
	for _, stage := range []string{"build", "image"} {
		if _, e = s.authorizeStage(r, ctx, owner, ref, stage); e != nil {
			reply(w, e)
			return
		}
	}
	result, e := s.tenantTool(r, owner, "service_instance_list", map[string]any{})
	if e != nil {
		reply(w, e)
		return
	}
	list, valid := result["instances"].([]any)
	if !valid || result["tenantRef"] != owner {
		reply(w, fail(502, "unconfirmed registry inventory"))
		return
	}
	for _, raw := range list {
		item, _ := raw.(map[string]any)
		spec, _ := item["spec"].(map[string]any)
		if spec["tenantRef"] != owner || spec["serviceClass"] != "registry.harbor.v1" || spec["plan"] != "build-push" || spec["lifecycle"] != "Requested" {
			continue
		}
		meta, _ := item["metadata"].(map[string]any)
		status, _ := item["status"].(map[string]any)
		if status["phase"] == "Deleted" || meta["deletionTimestamp"] != nil {
			continue
		}
		if status["phase"] == "Failed" {
			reply(w, fail(409, "registry provisioning failed"))
			return
		}
		access, _ := status["access"].(map[string]any)
		generation, _ := meta["generation"].(float64)
		if generation > 0 && status["observedGeneration"] == generation && status["phase"] == "Ready" && access["credentialVerified"] == true {
			write(w, 200, map[string]any{"tenantRef": owner, "ready": true})
			return
		}
		write(w, 202, map[string]any{"tenantRef": owner, "ready": false})
		return
	}
	name := owner + "-build"
	if !workloadNS.MatchString(name) {
		reply(w, invalid("unsupported registry name"))
		return
	}
	args := map[string]any{"name": name, "spec": map[string]any{"serviceClass": "registry.harbor.v1", "planRef": "build-push", "parameters": map[string]any{"quotaGiB": 1, "robotDurationDays": 7}}}
	plan, e := s.tenantTool(r, owner, "service_instance_plan", args)
	if e != nil {
		reply(w, e)
		return
	}
	hash, _ := plan["requestHash"].(string)
	if plan["decision"] != "preview" || plan["tenantRef"] != owner || plan["resourceRef"] != "service://"+owner+"/"+name || !buildDigestPattern.MatchString(hash) {
		reply(w, fail(502, "unconfirmed registry plan"))
		return
	}
	args["idempotency_key"] = "catalog-" + strings.TrimPrefix(hash, "sha256:")
	if _, e = s.tenantTool(r, owner, "service_instance_create", args); e != nil {
		reply(w, e)
		return
	}
	write(w, 202, map[string]any{"tenantRef": owner, "ready": false})
}

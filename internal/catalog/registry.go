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
	if e := s.registeredOwner(r, ctx, owner, ref); e != nil {
		reply(w, e)
		return
	}
	result, e := s.tenantTool(r, owner, ref, "service_instance_list", map[string]any{})
	if e != nil {
		reply(w, e)
		return
	}
	list, valid := result["instances"].([]any)
	if !valid || result["tenantRef"] != owner {
		reply(w, fail(502, "unconfirmed registry inventory"))
		return
	}
	if verifiedShared(result, owner) {
		if e := s.registryGrant(r, owner, ref); e != nil {
			reply(w, e)
			return
		}
		write(w, 200, workloadObject{"tenantRef": owner, "ready": true})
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
		if status["phase"] == "Failed" && meta["name"] != owner+"-build" {
			reply(w, fail(409, "registry provisioning failed"))
			return
		}
		access, _ := status["access"].(map[string]any)
		generation, _ := meta["generation"].(float64)
		params, _ := spec["parameters"].(workloadObject)
		project, _ := params["project"].(string)
		if access["registryMode"] != "shared" && projectSegment.MatchString(project) && access["project"] == project && access["pullCredentialVerified"] == true && generation > 0 && status["observedGeneration"] == generation && status["phase"] == "Ready" && access["credentialVerified"] == true {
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
	plan, e := s.tenantTool(r, owner, ref, "service_instance_plan", args)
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
	if _, e = s.tenantTool(r, owner, ref, "service_instance_create", args); e != nil {
		reply(w, e)
		return
	}
	write(w, 202, map[string]any{"tenantRef": owner, "ready": false})
}

const providerPullSecret = "catalog-registry-pull"

func pullInstance(result workloadObject, owner, project string) string {
	if result["tenantRef"] != owner {
		return ""
	}
	list, _ := result["instances"].([]any)
	found := ""
	for _, raw := range list {
		item, _ := raw.(workloadObject)
		spec, _ := item["spec"].(workloadObject)
		params, _ := spec["parameters"].(workloadObject)
		meta, _ := item["metadata"].(workloadObject)
		status, _ := item["status"].(workloadObject)
		access, _ := status["access"].(workloadObject)
		name, _ := meta["name"].(string)
		gen, _ := meta["generation"].(float64)
		if access["registryMode"] == "shared" || spec["tenantRef"] != owner || spec["serviceClass"] != "registry.harbor.v1" || spec["lifecycle"] != "Requested" || params["project"] != project || access["project"] != project || meta["deletionTimestamp"] != nil || gen <= 0 || status["observedGeneration"] != gen || status["phase"] != "Ready" {
			continue
		}
		if (spec["plan"] == "pull" && access["credentialVerified"] == true) || (spec["plan"] == "build-push" && access["pullCredentialVerified"] == true) {
			if found != "" || !workloadNS.MatchString(name) {
				return ""
			}
			found = name
		}
	}
	return found
}

func (s *Server) bindPull(r *http.Request, owner, ref, ns, image string) *apiError {
	if ns != owner+"-default" {
		return fail(403, "registry projection requires the tenant default namespace")
	}
	result, e := s.tenantTool(r, owner, ref, "service_instance_list", workloadObject{})
	if e != nil {
		return e
	}
	if m := sharedImage.FindStringSubmatch(image); len(m) == 2 {
		if m[1] != ref || !verifiedShared(result, owner) {
			return fail(409, "shared projection not confirmed")
		}
		return s.registryGrant(r, owner, ref)
	}
	project, _, _ := strings.Cut(strings.TrimPrefix(image, "registry.re8ch.com/"), "/")
	instance := pullInstance(result, owner, project)
	if instance == "" {
		return fail(409, "expected one verified pull robot for image project")
	}
	resource := "service://" + owner + "/" + instance
	const secret = providerPullSecret
	const kind = "kubernetes:image-pull-secret"
	out, e := s.tenantTool(r, owner, ref, "service_binding_create", workloadObject{"resource_ref": resource, "binding_type": kind, "parameters": workloadObject{"namespace": ns, "secretName": secret}})
	if e != nil {
		return e
	}
	if out["resourceRef"] != resource || out["bindingType"] != kind || out["state"] != "Ready" || out["namespace"] != ns || out["secretName"] != secret || out["credentialMaterialReturned"] != false {
		return fail(502, "pull binding not confirmed")
	}
	return nil
}

func verifiedShared(result workloadObject, tenant string) bool {
	if result["tenantRef"] != tenant {
		return false
	}
	rows, _ := result["instances"].([]any)
	for _, raw := range rows {
		row, _ := raw.(workloadObject)
		meta, _ := row["metadata"].(workloadObject)
		spec, _ := row["spec"].(workloadObject)
		status, _ := row["status"].(workloadObject)
		access, _ := status["access"].(workloadObject)
		gen, _ := meta["generation"].(float64)
		if meta["name"] == tenant+"-build" && meta["deletionTimestamp"] == nil && gen > 0 && status["observedGeneration"] == gen && status["phase"] == "Ready" && spec["tenantRef"] == tenant && spec["serviceClass"] == "registry.harbor.v1" && spec["plan"] == "build-push" && spec["lifecycle"] == "Requested" && access["registryMode"] == "shared" && access["project"] == "re8ch" && access["repositoryPrefix"] == "workloads/"+tenant && access["credentialVerified"] == true && access["pullCredentialVerified"] == true && access["pullSecretName"] == providerPullSecret && access["pullSecretNamespace"] == tenant+"-default" {
			return true
		}
	}
	return false
}

func (s *Server) registryGrant(r *http.Request, owner, ref string) *apiError {
	state, e := s.tenantTool(r, owner, ref, "tenant_self_service_capabilities", workloadObject{})
	if e != nil {
		return e
	}
	if state["tenantRef"] == owner && (state["role"] == "admin" || state["role"] == "operator") {
		grants, _ := state["grantedConsumables"].([]any)
		for _, v := range grants {
			g, _ := v.(workloadObject)
			if g["consumableRef"] == "registry.harbor.v1" && g["canRequest"] == true {
				return nil
			}
		}
	}
	return fail(403, "registry entitlement required")
}

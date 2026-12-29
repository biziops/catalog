package catalog

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"regexp"
	"slices"
)

const ownerService = "re8ch/merchant/codex-owner"
const ownerNS = "re8ch-merchant-owner"

// The image-only release binds the existing Portal identity. Rotations require
// a reviewed release, never an environment override or a caller-supplied ID.
const reviewedOwnerDigest = "eca1745a63645c7773d610f4457c35db7e88a2b1c4fa7f9453c308a06deaad8f"
const reviewedOwnerImage = "ghcr.io/8iops/merchant-codex@sha256:03f57ab4e09c1dc06721c31a5dc132150d7b7681109b89f6055396a26f2559ad"

func ownerSubjectDigest(id string) string {
	digest := sha256.Sum256([]byte(ownerService + ":v1:" + id))
	return hex.EncodeToString(digest[:])
}

var ownerImage = regexp.MustCompile(`^ghcr\.io/8iops/merchant-codex@sha256:[a-f0-9]{64}$`)

func (s *Server) ownerEnabled(ctx identityContext) bool {
	return ctx.ActiveTenantRef == "re8ch" && roles(ctx, "admin") && uuidPattern.MatchString(ctx.UserID) && ownerSubjectDigest(ctx.UserID) == s.cfg.CodexOwnerSubjectDigest && ownerImage.MatchString(s.cfg.CodexOwnerImage)
}

// The dedicated namespace, private RBD claim, service account and effective
// Portal-only network policy must be verified before enabling this profile.
func ownerObjects(image string) []workloadObject {
	name := catalogWorkloadName(ownerService)
	labels := workloadObject{"app.kubernetes.io/name": name}
	meta := func() workloadObject {
		return workloadObject{"name": name, "namespace": ownerNS, "annotations": workloadObject{workloadOwner: ownerService}, "labels": labels}
	}
	mount := func(name, path string) workloadObject { return workloadObject{"name": name, "mountPath": path} }
	container := func(mode string) workloadObject {
		mounts := []any{mount("display", "/display"), mount("x11", "/tmp/.X11-unix")}
		c := workloadObject{"name": mode, "args": []string{mode}, "image": image,
			"securityContext": workloadObject{"allowPrivilegeEscalation": false, "capabilities": workloadObject{"drop": []string{"ALL"}}},
			"resources":       workloadObject{"requests": workloadObject{"cpu": "100m", "memory": "256Mi"}, "limits": workloadObject{"cpu": "1", "memory": "1536Mi"}}}
		if mode == "desktop" {
			mounts = append(mounts, mount("home", "/var/lib/re8ch-merchant-owner"))
			c["ports"] = []any{workloadObject{"name": "rfb", "containerPort": 5900}}
			c["env"] = []any{workloadObject{"name": "POD_IP", "valueFrom": workloadObject{"fieldRef": workloadObject{"fieldPath": "status.podIP"}}}}
			c["readinessProbe"] = workloadObject{"exec": workloadObject{"command": []string{"xdpyinfo"}}}
		} else {
			mounts = append(mounts, mount("browser", "/tmp/browser"), mount("shm", "/dev/shm"))
		}
		c["volumeMounts"] = mounts
		return c
	}
	volumes := []any{workloadObject{"name": "home", "persistentVolumeClaim": workloadObject{"claimName": name + "-home"}}}
	for _, v := range []string{"display", "x11", "browser", "shm"} {
		volumes = append(volumes, workloadObject{"name": v, "emptyDir": workloadObject{"medium": "Memory", "sizeLimit": "256Mi"}})
	}
	pod := workloadObject{"serviceAccountName": name, "automountServiceAccountToken": false, "enableServiceLinks": false,
		"nodeSelector":    workloadObject{"kubernetes.io/arch": "amd64", "kubernetes.io/hostname": "r640"},
		"securityContext": workloadObject{"runAsNonRoot": true, "runAsUser": 1000, "runAsGroup": 1000, "fsGroup": 1000, "seccompProfile": workloadObject{"type": "RuntimeDefault"}},
		"volumes":         volumes, "containers": []any{container("desktop"), container("browser")}}
	return []workloadObject{
		{"apiVersion": "v1", "kind": "Service", "metadata": meta(), "spec": workloadObject{"type": "ClusterIP", "selector": labels, "ports": []any{workloadObject{"name": "rfb", "port": 5900, "targetPort": "rfb"}}}},
		{"apiVersion": "apps/v1", "kind": "Deployment", "metadata": meta(), "spec": workloadObject{"replicas": 1, "strategy": workloadObject{"type": "Recreate"}, "selector": workloadObject{"matchLabels": labels}, "template": workloadObject{"metadata": workloadObject{"labels": labels}, "spec": pod}}}}
}

func (s *Server) codexOwner(w http.ResponseWriter, r *http.Request) {
	ctx, ok := s.authorize(w, r)
	if !ok {
		return
	}
	if !s.ownerEnabled(ctx) {
		reply(w, fail(403, "private owner profile unavailable"))
		return
	}
	obj, e := readObject(r, false)
	if e != nil {
		reply(w, e)
		return
	}
	_, _, a := obj.str("serviceRef", true, false, oneOf(ownerService))
	action, _, b := obj.str("action", true, false, oneOf("preview", "create", "status"))
	if e := first(a, b, obj.done()); e != nil {
		reply(w, e)
		return
	}
	if _, e = s.authorizeStage(r, ctx, "re8ch", ownerService, "workload"); e != nil {
		reply(w, e)
		return
	}
	if e = s.registeredOwner(r, ctx, "re8ch", ownerService); e != nil {
		reply(w, e)
		return
	}
	caps, e := s.tenantTool(r, "re8ch", ownerService, "tenant_self_service_capabilities", workloadObject{})
	if e != nil {
		reply(w, e)
		return
	}
	ready, _ := caps["readyNamespaces"].([]any)
	if caps["tenantRef"] != "re8ch" || caps["nativeAccess"] != true || !slices.Contains(ready, any(ownerNS)) {
		reply(w, fail(409, "dedicated native namespace unavailable"))
		return
	}
	name := catalogWorkloadName(ownerService)
	out := workloadObject{"serviceRef": ownerService, "namespace": ownerNS, "name": name, "image": s.cfg.CodexOwnerImage}
	dep, e := s.workloadRead(r, "re8ch", ownerNS, ownerService, name, "deployment")
	if e != nil {
		reply(w, e)
		return
	}
	svc, e := s.workloadRead(r, "re8ch", ownerNS, ownerService, name, "service")
	if e != nil {
		reply(w, e)
		return
	}
	var selector map[string]string
	if svc != nil && (json.Unmarshal(svc.Spec.Selector, &selector) != nil || len(selector) != 1 || selector["app.kubernetes.io/name"] != name || svc.Spec.Type != "ClusterIP" || len(svc.Spec.Ports) != 1 || svc.Spec.Ports[0].Name != "rfb" || svc.Spec.Ports[0].Port != 5900 || svc.Spec.Ports[0].TargetPort != "rfb" || svc.Metadata.DeletionTimestamp != nil) {
		reply(w, fail(409, "private service drift"))
		return
	}
	if dep != nil {
		cs := dep.Spec.Template.Spec.Containers
		if len(cs) != 2 || cs[0].Name != "desktop" || cs[1].Name != "browser" || cs[0].Image != s.cfg.CodexOwnerImage || cs[1].Image != s.cfg.CodexOwnerImage || dep.Metadata.DeletionTimestamp != nil {
			reply(w, fail(409, "owner workload drift"))
			return
		}
	}
	if action == "status" {
		out["present"] = dep != nil
		out["available"] = dep != nil && svc != nil && dep.Metadata.Generation > 0 && dep.Status.ObservedGeneration == dep.Metadata.Generation && dep.Status.AvailableReplicas == 1 && dep.Status.UpdatedReplicas == 1
		write(w, 200, out)
		return
	}
	if dep != nil {
		reply(w, fail(409, "owner workload already exists"))
		return
	}
	objects := ownerObjects(s.cfg.CodexOwnerImage)
	if svc != nil {
		objects = objects[1:]
	}
	for _, apply := range []bool{false, true} {
		if apply && action == "preview" {
			break
		}
		for _, manifest := range objects {
			result, e := s.tenantTool(r, "re8ch", ownerService, "tenant_kubernetes_apply", workloadObject{"namespace": ownerNS, "apply": apply, "object": manifest})
			if e != nil {
				reply(w, e)
				return
			}
			if result["tenantRef"] != "re8ch" || result["namespace"] != ownerNS || result["applied"] != apply {
				reply(w, fail(502, "private workload not confirmed"))
				return
			}
		}
	}
	out["applied"] = action == "create"
	if action == "preview" {
		write(w, 200, out)
		return
	}
	write(w, 202, out)
}

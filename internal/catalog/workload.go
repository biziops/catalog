package catalog

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"net/http"
	"regexp"
	"strings"
)

type workloadObject = map[string]any

const workloadOwner = "catalog.re8ch.com/service"
const workloadPrevious = "catalog.re8ch.com/previous"

var workloadNS = regexp.MustCompile("^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$")
var workloadImage = regexp.MustCompile(`^registry\.re8ch\.com/[a-z0-9][a-z0-9._-]*/([a-z0-9][a-z0-9._-]*/[a-z0-9][a-z0-9._-]*)@sha256:[a-f0-9]{64}$`)

type workloadRevision struct {
	Image string `json:"image"`
	Port  int64  `json:"port"`
}

func (v workloadRevision) valid(ref string) bool {
	m := workloadImage.FindStringSubmatch(v.Image)
	_, path, ok := strings.Cut(ref, "/")
	return ok && len(m) == 2 && m[1] == path && v.Port >= 1024 && v.Port <= 65535
}

type workloadLive struct {
	Metadata struct {
		Name, Namespace, ResourceVersion string
		Annotations                      map[string]string
		Generation                       int64
	}
	Spec struct {
		Template struct {
			Spec struct {
				Containers []struct {
					Name, Image string
					Ports       []struct{ ContainerPort int64 }
				}
			}
		}
	}
	Status struct{ ObservedGeneration, AvailableReplicas, UpdatedReplicas, Replicas int64 }
}

func (s *Server) workloadRoutes() []route {
	var out []route
	for _, action := range []string{"deploy", "update", "rollback", "status"} {
		id := action + "Workload"
		if action == "status" {
			id = "getWorkloadStatus"
		}
		out = append(out, route{"POST", "/catalog/v1/workloads/" + action, id, s.workload(action)})
	}
	return out
}

func (s *Server) workloadRead(r *http.Request, owner, ns, ref, name, kind string) (*workloadLive, *apiError) {
	result, e := s.tenantTool(r, owner, "tenant_kubernetes_get", workloadObject{"namespace": ns, "name": name, "kind": kind})
	if e != nil {
		return nil, e
	}
	return decodeWorkload(result, owner, ns, ref, name)
}

func decodeWorkload(result workloadObject, owner, ns, ref, name string) (*workloadLive, *apiError) {
	if result["tenantRef"] != owner || result["namespace"] != ns || result["truncated"] != false {
		return nil, fail(502, "invalid workload context")
	}
	if result["exit_code"] != float64(0) {
		if msg, _ := result["stderr"].(string); strings.Contains(msg, "(NotFound)") && strings.Contains(msg, `"`+name+`"`) {
			return nil, nil
		}
		return nil, fail(502, "workload lookup failed")
	}
	var live workloadLive
	body, _ := result["stdout"].(string)
	if json.Unmarshal([]byte(body), &live) != nil || live.Metadata.Name != name || live.Metadata.Namespace != ns || live.Metadata.ResourceVersion == "" {
		return nil, fail(502, "invalid workload identity")
	}
	if live.Metadata.Annotations[workloadOwner] != ref {
		return nil, fail(409, "workload belongs to a different service")
	}
	return &live, nil
}

func workloadCurrent(live *workloadLive, ref string) (workloadRevision, *apiError) {
	cs := live.Spec.Template.Spec.Containers
	if len(cs) == 1 && cs[0].Name == "http" && len(cs[0].Ports) == 1 {
		rev := workloadRevision{cs[0].Image, cs[0].Ports[0].ContainerPort}
		if rev.valid(ref) {
			return rev, nil
		}
	}
	return workloadRevision{}, fail(409, "deployment has drifted from the registered workload")
}

func workloadManifest(kind, ns, ref, name string, rev workloadRevision, live *workloadLive, previous workloadRevision) workloadObject {
	labels := workloadObject{"app.kubernetes.io/name": name}
	annotations := workloadObject{workloadOwner: ref}
	meta := workloadObject{"name": name, "namespace": ns, "annotations": annotations, "labels": labels}
	if live != nil {
		meta["resourceVersion"] = live.Metadata.ResourceVersion
	}
	if kind == "Service" {
		return workloadObject{"apiVersion": "v1", "kind": kind, "metadata": meta, "spec": workloadObject{"type": "ClusterIP", "selector": labels, "ports": []any{workloadObject{"name": "http", "port": 80, "targetPort": "http"}}}}
	}
	if previous.Image != "" {
		raw, _ := json.Marshal(previous)
		annotations[workloadPrevious] = string(raw)
	}
	container := workloadObject{"name": "http", "image": rev.Image,
		"ports":           []any{workloadObject{"name": "http", "containerPort": rev.Port}},
		"readinessProbe":  workloadObject{"tcpSocket": workloadObject{"port": "http"}},
		"securityContext": workloadObject{"allowPrivilegeEscalation": false, "capabilities": workloadObject{"drop": []string{"ALL"}}},
		"resources":       workloadObject{"requests": workloadObject{"cpu": "10m", "memory": "32Mi"}, "limits": workloadObject{"cpu": "250m", "memory": "256Mi"}}}
	pod := workloadObject{"automountServiceAccountToken": false, "securityContext": workloadObject{"runAsNonRoot": true, "seccompProfile": workloadObject{"type": "RuntimeDefault"}}, "containers": []any{container}}
	return workloadObject{"apiVersion": "apps/v1", "kind": kind, "metadata": meta, "spec": workloadObject{"replicas": 1, "selector": workloadObject{"matchLabels": labels}, "template": workloadObject{"metadata": workloadObject{"labels": labels}, "spec": pod}}}
}

func (s *Server) workload(action string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ctx, ok := s.authorize(w, r)
		if !ok {
			return
		}
		obj, e := readObject(r, false)
		if e != nil {
			reply(w, e)
			return
		}
		ref, _, a := obj.str("serviceRef", true, false, checkServiceRef)
		ns, _, b := obj.str("namespace", true, false, checker(workloadNS, "invalid namespace"))
		var revision workloadRevision
		if action == "deploy" || action == "update" {
			image, _, c := obj.str("image", true, false, length(1, 512))
			port, d := obj.integer("port", false, 1024, 65535)
			if c != nil || d != nil || port == nil {
				reply(w, invalid("immutable image and port required"))
				return
			}
			revision = workloadRevision{image, *port}
			if !revision.valid(ref) {
				reply(w, invalid("image must match project/service and digest"))
				return
			}
		}
		var expected string
		if action == "rollback" || action == "update" {
			var err *apiError
			expected, _, err = obj.str("expectedImage", true, false, length(1, 512))
			if err != nil {
				reply(w, err)
				return
			}
		}
		if e := first(a, b, obj.done()); e != nil {
			reply(w, e)
			return
		}
		stage := "workload"
		if action == "rollback" {
			stage = "rollback"
		}
		owner := ctx.ActiveTenantRef
		if owner == "admin" || !strings.HasPrefix(ref, owner+"/") {
			reply(w, fail(403, "select service owner organization"))
			return
		}
		if _, e := s.authorizeStage(r, ctx, owner, ref, stage); e != nil {
			reply(w, e)
			return
		}
		code, data := s.rpc(r, false, "billing_services_list", actorPayload(ctx))
		var catalog struct {
			Items []struct {
				Ref   string `json:"service_ref"`
				Owner string `json:"owner_tenant_ref"`
			}
		}
		if code != 200 || json.Unmarshal(data, &catalog) != nil {
			reply(w, fail(502, "service lookup failed"))
			return
		}
		found := false
		for _, item := range catalog.Items {
			if item.Ref == ref && item.Owner == owner {
				found = true
			}
		}
		if !found {
			reply(w, fail(404, "registered service not found"))
			return
		}
		name := fmt.Sprintf("catalog-%x", sha256.Sum256([]byte(ref)))[:32]
		dep, e := s.workloadRead(r, owner, ns, ref, name, "deployment")
		if e != nil {
			reply(w, e)
			return
		}
		svc, e := s.workloadRead(r, owner, ns, ref, name, "service")
		if e != nil {
			reply(w, e)
			return
		}
		var current workloadRevision
		if dep != nil {
			current, e = workloadCurrent(dep, ref)
			if e != nil {
				reply(w, e)
				return
			}
		} else if action != "deploy" {
			reply(w, fail(404, "deployment not found"))
			return
		}
		if expected != "" && expected != current.Image {
			reply(w, fail(409, "current image has changed"))
			return
		}
		response := workloadObject{"namespace": ns, "name": name, "serviceRef": ref}
		if action == "status" {
			status := dep.Status
			response["ready"] = svc != nil && status.ObservedGeneration == dep.Metadata.Generation && status.UpdatedReplicas == 1 && status.AvailableReplicas == 1 && status.Replicas == 1
			response["revision"] = current
			write(w, 200, response)
			return
		}
		if action == "deploy" && dep != nil && revision != current {
			reply(w, fail(409, "use update for existing deployment"))
			return
		}
		if action == "rollback" {
			if json.Unmarshal([]byte(dep.Metadata.Annotations[workloadPrevious]), &revision) != nil || !revision.valid(ref) {
				reply(w, fail(409, "no previous revision"))
				return
			}
		}
		var objects []workloadObject
		if svc == nil {
			objects = append(objects, workloadManifest("Service", ns, ref, name, revision, nil, workloadRevision{}))
		}
		if revision != current {
			objects = append(objects, workloadManifest("Deployment", ns, ref, name, revision, dep, current))
		}
		for _, manifest := range objects {
			result, e := s.tenantTool(r, owner, "tenant_kubernetes_apply", workloadObject{"namespace": ns, "object": manifest, "apply": true})
			if e != nil {
				reply(w, e)
				return
			}
			if result["applied"] != true || result["namespace"] != ns || result["tenantRef"] != owner {
				reply(w, fail(502, "workload write not confirmed"))
				return
			}
		}
		response["revision"] = revision
		write(w, 202, response)
	}
}

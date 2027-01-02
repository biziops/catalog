package catalog

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"maps"
	"net/http"
	"regexp"
	"strings"
)

type workloadObject = map[string]any

const workloadOwner = "catalog.re8ch.com/service"
const workloadPrevious = "catalog.re8ch.com/previous"
const resourcesAnnotation = "catalog.re8ch.com/workload-resources"
const scrapeLabel = "observability.re8ch.com/scrape"
const metricsServicePort = 9090

var workloadNS = regexp.MustCompile("^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$")
var workloadImage = regexp.MustCompile(`^registry\.re8ch\.com/[a-z0-9][a-z0-9._-]*/([a-z0-9][a-z0-9._-]*/[a-z0-9][a-z0-9._-]*)@sha256:[a-f0-9]{64}$`)

var sharedImage = regexp.MustCompile(`^workload-images\.service\.re8ch\.com/re8ch/workloads/([a-z0-9][a-z0-9._-]*/[a-z0-9][a-z0-9._-]*/[a-z0-9][a-z0-9._-]*)@sha256:[a-f0-9]{64}$`)

type workloadRevision struct {
	Image  string `json:"image"`
	Port   int64  `json:"port"`
	Inputs string `json:"inputRevision,omitempty"`
	// Metrics is the observability port registered with Siren. Zero means the
	// service is only observed at the gateway.
	Metrics int64 `json:"metricsPort,omitempty"`
	// Resources is zero for the default size, so revisions stored before sizes existed stay valid.
	Resources workloadResources `json:"resources,omitzero"`
}

// workloadResources holds the limits of one container. The caps fit the tenant LimitRange.
type workloadResources struct {
	CPU    int64 `json:"cpuMillis,omitempty"`
	Memory int64 `json:"memoryMiB,omitempty"`
	Disk   int64 `json:"diskGiB,omitempty"`
}

var defaultResources = workloadResources{CPU: 250, Memory: 256}

func (v workloadResources) valid() bool {
	return v == workloadResources{} || v.CPU >= 250 && v.CPU <= 4000 && v.Memory >= 256 && v.Memory <= 8192 && v.Disk >= 0 && v.Disk <= 20
}

func (v workloadResources) manifest() workloadObject {
	if v == (workloadResources{}) {
		return workloadObject{"requests": workloadObject{"cpu": "10m", "memory": "32Mi"}, "limits": workloadObject{"cpu": "250m", "memory": "256Mi"}}
	}
	// A quarter is reserved, so an idle service leaves the rest to others.
	requests := workloadObject{"cpu": fmt.Sprintf("%dm", v.CPU/4), "memory": fmt.Sprintf("%dMi", v.Memory/4)}
	limits := workloadObject{"cpu": fmt.Sprintf("%dm", v.CPU), "memory": fmt.Sprintf("%dMi", v.Memory)}
	if v.Disk != 0 {
		requests["ephemeral-storage"] = "1Gi"
		limits["ephemeral-storage"] = fmt.Sprintf("%dGi", v.Disk)
	}
	return workloadObject{"requests": requests, "limits": limits}
}

func readResources(raw json.RawMessage) (workloadResources, *apiError) {
	var o object
	if json.Unmarshal(raw, &o) != nil || o == nil {
		return workloadResources{}, invalid("resources must be an object")
	}
	cpu, a := o.integer("cpuMillis", false, 250, 4000)
	memory, b := o.integer("memoryMiB", false, 256, 8192)
	disk, c := o.integer("diskGiB", false, 1, 20)
	if e := first(a, b, c, o.done()); e != nil {
		return workloadResources{}, e
	}
	if cpu == nil || memory == nil {
		return workloadResources{}, invalid("resources need cpuMillis and memoryMiB")
	}
	out := workloadResources{CPU: *cpu, Memory: *memory}
	if disk != nil {
		out.Disk = *disk
	}
	if out == defaultResources {
		return workloadResources{}, nil
	}
	return out, nil
}

func (v workloadRevision) valid(ref string) bool {
	if v.Inputs != "" {
		if _, err := externalInputs([]byte(v.Inputs), strings.Split(ref, "/")[0], false); err != nil {
			return false
		}
	}
	if !v.Resources.valid() {
		return false
	}
	// A separate port keeps metrics off the public route, which serves every path of the http port.
	if v.Metrics != 0 && (v.Metrics < 1024 || v.Metrics > 65535 || v.Metrics == v.Port) {
		return false
	}
	if m := sharedImage.FindStringSubmatch(v.Image); len(m) == 2 {
		return m[1] == ref && v.Port >= 1024 && v.Port <= 65535
	}
	m := workloadImage.FindStringSubmatch(v.Image)
	_, path, ok := strings.Cut(ref, "/")
	return ok && len(m) == 2 && m[1] == path && v.Port >= 1024 && v.Port <= 65535
}

type workloadLive struct {
	Metadata struct {
		Name, Namespace, ResourceVersion string
		Annotations                      map[string]string
		Generation                       int64
		DeletionTimestamp                *string
	}
	Spec struct {
		Replicas *int64
		Type     string
		Selector json.RawMessage
		Ports    []struct {
			Name       string
			Port       int
			TargetPort any
		}
		Template struct {
			Spec struct {
				Containers []struct {
					Name, Image string
					Ports       []struct {
						Name          string
						ContainerPort int64
					}
				}
			}
		}
	}
	Status struct{ ObservedGeneration, ReadyReplicas, AvailableReplicas, UpdatedReplicas, Replicas int64 }
}

func (s *Server) workloadRoutes() []route {
	var out []route
	for _, action := range []string{"deploy", "update", "rollback", "status", "expose", "unexpose", "pause", "resume"} {
		id := action + "Workload"
		if action == "status" {
			id = "getWorkloadStatus"
		}
		out = append(out, route{"POST", "/catalog/v1/workloads/" + action, id, s.workload(action)})
	}
	return out
}

func (s *Server) workloadRead(r *http.Request, owner, ns, ref, name, kind string) (*workloadLive, *apiError) {
	result, e := s.tenantTool(r, owner, ref, "tenant_kubernetes_get", workloadObject{"namespace": ns, "name": name, "kind": kind})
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
	if len(cs) == 1 && cs[0].Name == "http" {
		rev := workloadRevision{Image: cs[0].Image, Inputs: live.Metadata.Annotations[inputAnnotation]}
		raw, sized := live.Metadata.Annotations[resourcesAnnotation]
		known := !sized || json.Unmarshal([]byte(raw), &rev.Resources) == nil
		for _, port := range cs[0].Ports {
			switch {
			case port.Name == "metrics" && rev.Metrics == 0:
				rev.Metrics = port.ContainerPort
			case port.Name != "metrics" && rev.Port == 0:
				rev.Port = port.ContainerPort
			default:
				known = false
			}
		}
		if known && rev.valid(ref) {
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
		ports := []any{workloadObject{"name": "http", "port": 80, "targetPort": "http"}}
		if rev.Metrics != 0 {
			// Siren discovers any Service with these labels and a port named metrics.
			ports = append(ports, workloadObject{"name": "metrics", "port": metricsServicePort, "targetPort": "metrics"})
			meta["labels"] = merge(maps.Clone(labels), workloadObject{scrapeLabel: "true", "observability.re8ch.com/tier": "standard"})
			annotations["observability.re8ch.com/owner"] = ref
			annotations["observability.re8ch.com/metrics-doc"] = "https://catalog.re8ch.com/openapi.json"
		}
		return workloadObject{"apiVersion": "v1", "kind": kind, "metadata": meta, "spec": workloadObject{"type": "ClusterIP", "selector": labels, "ports": ports}}
	}
	if previous.Image != "" {
		raw, _ := json.Marshal(previous)
		annotations[workloadPrevious] = string(raw)
	}
	podLabels, ports := labels, []any{workloadObject{"name": "http", "containerPort": rev.Port}}
	if rev.Metrics != 0 {
		// The tenant network policy admits Siren only to pods with this label, on this named port.
		podLabels = merge(maps.Clone(labels), workloadObject{scrapeLabel: "true"})
		ports = append(ports, workloadObject{"name": "metrics", "containerPort": rev.Metrics})
	}
	container := workloadObject{"name": "http", "image": rev.Image,
		"ports":           ports,
		"readinessProbe":  workloadObject{"tcpSocket": workloadObject{"port": "http"}},
		"securityContext": workloadObject{"allowPrivilegeEscalation": false, "capabilities": workloadObject{"drop": []string{"ALL"}}},
		"resources":       rev.Resources.manifest()}
	pod := workloadObject{"imagePullSecrets": []any{workloadObject{"name": providerPullSecret}}, "automountServiceAccountToken": false, "securityContext": workloadObject{"runAsNonRoot": true, "seccompProfile": workloadObject{"type": "RuntimeDefault"}}, "containers": []any{container}}
	if rev.Resources != (workloadResources{}) {
		raw, _ := json.Marshal(rev.Resources)
		annotations[resourcesAnnotation] = string(raw)
	}
	if rev.Inputs != "" {
		annotations[inputAnnotation] = rev.Inputs
		pod["securityContext"].(workloadObject)["fsGroup"] = 65532
	}
	return workloadObject{"apiVersion": "apps/v1", "kind": kind, "metadata": meta, "spec": workloadObject{"replicas": 1, "selector": workloadObject{"matchLabels": labels}, "template": workloadObject{"metadata": workloadObject{"labels": podLabels}, "spec": pod}}}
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
		runtime, _, err := obj.str("runtime", false, false, oneOf("native", "managed"))
		if err != nil {
			reply(w, err)
			return
		}
		var ns string
		var ttl int64
		scale := action == "pause" || action == "resume"
		var public, probe, diagnostics bool
		if action == "status" {
			if runtime != "managed" {
				diagnostics, _, err = obj.boolean("diagnostics", false)
				if err != nil {
					reply(w, err)
					return
				}
			}
			probe, _, err = obj.boolean("probePublic", false)
			if err != nil {
				reply(w, err)
				return
			}
		}
		if runtime == "managed" {
			if scale || action == "expose" || action == "unexpose" {
				reply(w, invalid("native namespace required"))
				return
			}
			if action == "deploy" {
				seconds, err := obj.integer("ttlSeconds", false, 300, 2592000)
				if err != nil || seconds == nil {
					reply(w, invalid("ttlSeconds required for managed deployment"))
					return
				}
				ttl = *seconds
				public, _, err = obj.boolean("public", false)
				if err != nil {
					reply(w, err)
					return
				}
			}
		} else {
			ns, _, err = obj.str("namespace", true, false, checker(workloadNS, "invalid namespace"))
			if err != nil {
				reply(w, err)
				return
			}
		}
		if ns == ownerNS || ref == ownerService {
			reply(w, fail(403, "private owner operation required"))
			return
		}
		var revision workloadRevision
		var previewInputs, sized bool
		if action == "deploy" || action == "update" {
			image, _, c := obj.str("image", true, false, length(1, 512))
			port, d := obj.integer("port", false, 1024, 65535)
			if c != nil || d != nil || port == nil {
				reply(w, invalid("immutable image and port required"))
				return
			}
			revision = workloadRevision{Image: image, Port: *port}
			metrics, me := obj.integer("metricsPort", false, 1024, 65535)
			if me != nil {
				reply(w, me)
				return
			}
			if metrics != nil {
				if runtime == "managed" {
					reply(w, invalid("native namespace required for metricsPort"))
					return
				}
				if *metrics == *port {
					reply(w, fail(http.StatusConflict, "metricsPort must differ from port"))
					return
				}
				revision.Metrics = *metrics
			}
			if raw, ok := obj.take("resources"); ok {
				if runtime == "managed" {
					reply(w, invalid("native namespace required for resources"))
					return
				}
				var re *apiError
				if revision.Resources, re = readResources(raw); re != nil {
					reply(w, re)
					return
				}
				sized = true
			}
			if raw, ok := obj.take("externalInputs"); ok {
				items, ie := externalInputs(raw, ctx.ActiveTenantRef, false)
				if ie != nil {
					reply(w, ie)
					return
				}
				if runtime == "managed" {
					reply(w, invalid("native versioned inputs required"))
					return
				}
				previewInputs, _, err = obj.boolean("previewInputs", false)
				if err != nil {
					reply(w, err)
					return
				}
				encoded, _ := json.Marshal(items)
				revision.Inputs = string(encoded)
			}
			if !revision.valid(ref) {
				if workloadImage.MatchString(image) || sharedImage.MatchString(image) {
					reply(w, fail(http.StatusConflict, "image does not belong to the requested service"))
				} else {
					reply(w, invalid("image must match project/service and digest"))
				}
				return
			}
		}
		var expected string
		if scale || action == "unexpose" || action == "expose" || action == "rollback" || action == "update" {
			var err *apiError
			expected, _, err = obj.str("expectedImage", true, false, length(1, 512))
			if err != nil {
				reply(w, err)
				return
			}
		}
		if e := first(a, obj.done()); e != nil {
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
		if action == "expose" || action == "unexpose" {
			if _, e := s.authorizeStage(r, ctx, owner, ref, "publish"); e != nil {
				reply(w, e)
				return
			}
		}
		if e := s.registeredOwner(r, ctx, owner, ref); e != nil {
			reply(w, e)
			return
		}
		name := catalogWorkloadName(ref)
		if runtime == "managed" {
			s.managedWorkload(w, r, action, owner, ref, name, expected, revision, ttl, public, probe)
			return
		}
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
		if action == "update" && current.Inputs != "" && revision.Inputs == "" {
			revision.Inputs = current.Inputs
		}
		if action == "update" && !sized {
			revision.Resources = current.Resources
		}
		if action == "update" && revision.Metrics == 0 && current.Metrics != revision.Port {
			revision.Metrics = current.Metrics
		}
		if expected != "" && expected != current.Image {
			reply(w, fail(409, "current image has changed"))
			return
		}
		response := workloadObject{"namespace": ns, "name": name, "serviceRef": ref}
		if action == "unexpose" {
			out, e := s.tenantTool(r, owner, ref, "tenant_exposure_delete", workloadObject{"name": name, "namespace": ns, "apply": true})
			if e != nil {
				reply(w, e)
				return
			}
			if out["tenantRef"] != owner || out["namespace"] != ns || out["name"] != name || out["deleted"] != true {
				reply(w, fail(502, "route removal unconfirmed"))
				return
			}
			response["deleted"] = true
			write(w, 200, response)
			return
		}
		paused := dep != nil && dep.Spec.Replicas != nil && *dep.Spec.Replicas == 0
		if dep != nil {
			response["pauseRequested"] = paused
		}
		if paused && action != "status" && !scale {
			reply(w, fail(409, "resume workload before changing revision or exposure"))
			return
		}
		if action == "status" || action == "expose" {
			status := dep.Status
			response["paused"] = paused && dep.Metadata.Generation > 0 && status.ObservedGeneration == dep.Metadata.Generation && status.Replicas == 0 && status.AvailableReplicas == 0 && status.UpdatedReplicas == 0
			response["ready"] = !paused && svc != nil && dep.Metadata.Generation > 0 && status.ObservedGeneration == dep.Metadata.Generation && status.UpdatedReplicas == 1 && status.AvailableReplicas == 1 && status.Replicas == 1
			if action == "expose" {
				if paused || dep.Metadata.Generation <= 0 || response["ready"] != true || !exposableService(svc, name) {
					reply(w, fail(409, "service rollout or binding not ready"))
					return
				}
				endpoint, e := s.exposeWorkload(r, owner, ref, ns, name)
				if e != nil {
					reply(w, e)
					return
				}
				response["endpoint"] = endpoint
				response["applied"] = true
			}
			if action == "status" && exposableService(svc, name) {
				if endpoint := s.observedEndpoint(r, owner, ref, ns, name); endpoint != "" {
					response["endpoint"] = endpoint
				}
			}
			if probe {
				addProbe(r, response, owner, name)
			}
			if diagnostics {
				data, e := s.tenantTool(r, owner, ref, "tenant_workload_diagnostics", workloadObject{"namespace": ns, "name": name})
				if e != nil || data["serviceRef"] != ref || data["namespace"] != ns {
					response["diagnostics"] = workloadObject{"state": "unavailable"}
				} else {
					response["diagnostics"] = data
				}
			}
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
		if scale {
			if svc == nil {
				reply(w, fail(409, "missing service binding"))
				return
			}
			manifest, err := scaleManifest(dep, ref, current, action == "pause")
			if err != nil {
				reply(w, err)
				return
			}
			revision = current
			response["pauseRequested"] = action == "pause"
			if manifest != nil {
				objects = append(objects, manifest)
			}
		}
		if svc == nil || serviceMetrics(svc) != (revision.Metrics != 0) {
			objects = append(objects, workloadManifest("Service", ns, ref, name, revision, svc, workloadRevision{}))
		}
		if revision != current || previewInputs {
			objects = append(objects, workloadManifest("Deployment", ns, ref, name, revision, dep, current))
		}
		var inputs []workloadObject
		if revision.Inputs != "" {
			inputs, e = executorInputs(revision.Inputs, owner)
			if e != nil {
				reply(w, e)
				return
			}
			for _, manifest := range objects {
				if manifest["kind"] != "Deployment" {
					continue
				}
				preview, pe := s.tenantTool(r, owner, ref, "tenant_kubernetes_apply", workloadObject{"namespace": ns, "object": manifest, "external_inputs": inputs, "apply": false})
				if pe != nil {
					reply(w, pe)
					return
				}
				plan, _ := preview["inputPlan"].(workloadObject)
				summary, valid := checkedInputPlan(preview, plan, owner, ns, name, revision.Image)
				if !valid {
					reply(w, fail(409, "versioned workload inputs unavailable"))
					return
				}
				if previewInputs {
					response["inputPlan"] = summary
					response["applied"] = false
					write(w, 200, response)
					return
				}
			}
		}
		if previewInputs {
			reply(w, fail(409, "missing input plan"))
			return
		}
		if revision != current {
			if e := s.bindPull(r, owner, ref, ns, revision.Image); e != nil {
				reply(w, e)
				return
			}
		}
		for _, manifest := range objects {
			args := workloadObject{"namespace": ns, "object": manifest, "apply": true}
			if manifest["kind"] == "Deployment" && inputs != nil {
				args["external_inputs"] = inputs
			}
			result, e := s.tenantTool(r, owner, ref, "tenant_kubernetes_apply", args)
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

type managedWorkloadClaim struct {
	Metadata struct {
		Name, Namespace string
		Generation      int64
	}
	Spec struct {
		TenantRef, IdempotencyKey, Capability, DesiredState string
		TTLSeconds                                          int64
		Parameters                                          struct {
			ImageDigest, Kind string
			Env               map[string]string
			Exposure          struct{ Enabled bool }
		}
	}
	Status struct {
		Phase, ExpiresAt   string
		ObservedGeneration int64
		Endpoint           struct{ URL string }
	}
}

func decodeManaged(row workloadObject, owner, ref, name string) (managedWorkloadClaim, workloadRevision, *apiError) {
	var c managedWorkloadClaim
	raw, _ := json.Marshal(row)
	if json.Unmarshal(raw, &c) != nil || c.Metadata.Name != name || c.Metadata.Namespace == "" || c.Spec.TenantRef != owner || c.Spec.Capability != "compute.workload.v1" || c.Spec.IdempotencyKey != name || c.Spec.Parameters.Kind != "Deployment" || c.Spec.Parameters.Env["CATALOG_SERVICE_REF"] != ref {
		return c, workloadRevision{}, fail(409, "managed workload identity mismatch")
	}
	var revision workloadRevision
	if json.Unmarshal([]byte(c.Spec.Parameters.Env["CATALOG_REVISION"]), &revision) != nil || !revision.valid(ref) || revision.Image != c.Spec.Parameters.ImageDigest {
		return c, revision, fail(409, "managed workload revision mismatch")
	}
	return c, revision, nil
}

func managedClaim(owner, ref, name string, rev, prev workloadRevision, ttl int64, public bool) workloadObject {
	encoded, _ := json.Marshal(rev)
	previous, _ := json.Marshal(prev)
	env := workloadObject{"CATALOG_SERVICE_REF": ref, "CATALOG_REVISION": string(encoded), "CATALOG_PREVIOUS": string(previous), "PORT": fmt.Sprint(rev.Port)}
	exposure := workloadObject{"enabled": public}
	if public {
		exposure["port"] = rev.Port
		exposure["healthPath"] = "/"
	}
	params := workloadObject{"kind": "Deployment", "imageDigest": rev.Image, "env": env, "replicas": 1, "resources": workloadObject{"cpu": "250m", "memory": "256Mi", "ephemeralStorage": "128Mi"}, "exposure": exposure}
	return workloadObject{"apiVersion": "tenancy.re8ch.com/v1alpha1", "kind": "TenantResourceClaim", "metadata": workloadObject{"name": name}, "spec": workloadObject{"tenantRef": owner, "capability": "compute.workload.v1", "idempotencyKey": name, "ttlSeconds": ttl, "parameters": params}}
}

func (s *Server) managedWorkload(w http.ResponseWriter, r *http.Request, action, owner, ref, name, expected string, rev workloadRevision, ttl int64, public, probe bool) {
	var current workloadRevision
	var generation int64
	resp := workloadObject{"name": name, "serviceRef": ref}
	if action != "deploy" {
		raw, e := s.tenantTool(r, owner, ref, "tenant_claim_get", workloadObject{"name": name})
		if e != nil {
			reply(w, e)
			return
		}
		live, revision, e := decodeManaged(raw, owner, ref, name)
		if e != nil {
			reply(w, e)
			return
		}
		generation = live.Metadata.Generation
		if action == "status" {
			resp["revision"] = revision
			resp["namespace"] = live.Metadata.Namespace
			resp["phase"] = live.Status.Phase
			resp["expiresAt"] = live.Status.ExpiresAt
			resp["ready"] = generation > 0 && live.Status.ObservedGeneration == generation && (live.Status.Phase == "Ready" || live.Status.Phase == "Expiring")
			if live.Spec.Parameters.Exposure.Enabled {
				resp["endpoint"] = live.Status.Endpoint.URL
			}
			if probe {
				addProbe(r, resp, owner, name)
			}
			write(w, 200, resp)
			return
		}
		if expected != revision.Image || live.Spec.DesiredState != "Active" {
			reply(w, fail(409, "managed workload changed or inactive"))
			return
		}
		ttl = live.Spec.TTLSeconds
		public = live.Spec.Parameters.Exposure.Enabled
		current = revision
		if action == "rollback" {
			if json.Unmarshal([]byte(live.Spec.Parameters.Env["CATALOG_PREVIOUS"]), &rev) != nil || !rev.valid(ref) {
				reply(w, fail(409, "no previous managed revision"))
				return
			}
		}
		if rev == current {
			reply(w, fail(409, "revision already active"))
			return
		}
	}
	if sharedImage.MatchString(rev.Image) {
		reply(w, fail(409, "shared image projection requires the native default namespace"))
		return
	}
	claim := managedClaim(owner, ref, name, rev, current, ttl, public)
	plan, e := s.tenantTool(r, owner, ref, "tenant_claim_plan", workloadObject{"claim": claim})
	if e != nil {
		reply(w, e)
		return
	}
	hash, _ := plan["claimHash"].(string)
	if hash == "" {
		reply(w, fail(502, "claim plan did not return a hash"))
		return
	}
	args := workloadObject{"claim": claim, "claim_hash": hash}
	tool := "tenant_claim_create"
	if action != "deploy" {
		tool = "tenant_claim_update"
		args["name"] = name
		args["idempotency_key"] = fmt.Sprintf("%x", sha256.Sum256([]byte(fmt.Sprintf("%s/%d/%s", name, generation, hash))))
	}
	row, e := s.tenantTool(r, owner, ref, tool, args)
	if e != nil {
		reply(w, e)
		return
	}
	live, confirmed, e := decodeManaged(row, owner, ref, name)
	if e != nil || confirmed != rev {
		reply(w, fail(502, "managed revision not confirmed; check status"))
		return
	}
	resp["namespace"] = live.Metadata.Namespace
	resp["revision"] = confirmed
	write(w, 202, resp)
}

func (s *Server) registeredOwner(r *http.Request, ctx identityContext, owner, ref string) *apiError {
	code, data := s.rpc(r, false, "billing_services_list", actorPayload(ctx))
	var catalog struct {
		Items []struct {
			Ref   string `json:"service_ref"`
			Owner string `json:"owner_tenant_ref"`
		}
	}
	if code != 200 || json.Unmarshal(data, &catalog) != nil {
		return fail(502, "service lookup failed")
	}
	found := false
	for _, item := range catalog.Items {
		if item.Ref == ref && item.Owner == owner {
			found = true
		}
	}
	if !found {
		return fail(404, "registered service not found")
	}
	return nil
}

func serviceMetrics(svc *workloadLive) bool {
	return len(svc.Spec.Ports) == 2 && svc.Spec.Ports[1].Name == "metrics"
}

func exposableService(svc *workloadLive, name string) bool {
	if svc == nil || svc.Spec.Type != "ClusterIP" || len(svc.Spec.Ports) != 1 && !serviceMetrics(svc) {
		return false
	}
	var selector map[string]string
	if json.Unmarshal(svc.Spec.Selector, &selector) != nil || selector["app.kubernetes.io/name"] != name {
		return false
	}
	port := svc.Spec.Ports[0]
	return port.Port == 80 && port.Name == "http" && port.TargetPort == "http"
}

func (s *Server) exposeWorkload(r *http.Request, owner, ref, ns, name string) (string, *apiError) {
	out, e := s.tenantTool(r, owner, ref, "tenant_exposure_create", workloadObject{"namespace": ns, "name": name, "service": name, "port": 80, "path": "/", "apply": true})
	if e != nil {
		return "", e
	}
	url := canonicalURL(owner, name)
	if out["tenantRef"] != owner || url == "" || out["applied"] != true || out["namespace"] != ns || out["name"] != name || out["url"] != url {
		return "", fail(502, "public exposure unconfirmed")
	}
	return url, nil
}

func canonicalURL(owner, name string) string {
	label := owner + "-" + name
	if len(label) > 63 {
		label = strings.TrimRight(label[:54], "-") + "-" + fmt.Sprintf("%x", sha256.Sum256([]byte(label)))[:8]
	}
	if !workloadNS.MatchString(label) {
		return ""
	}
	return "https://" + label + ".apps.re8ch.com"

}
func (s *Server) observedEndpoint(r *http.Request, owner, ref, ns, name string) string {
	out, e := s.tenantTool(r, owner, ref, "tenant_exposure_get", workloadObject{"name": name, "namespace": ns})
	if e != nil || out["tenantRef"] != owner || out["namespace"] != ns {
		return ""
	}
	items, _ := out["items"].([]any)
	if len(items) != 1 {
		return ""
	}
	route, _ := items[0].(workloadObject)
	url := canonicalURL(owner, name)
	if route["name"] != name || route["namespace"] != ns || route["url"] != url {
		return ""
	}
	backends, _ := route["backends"].([]any)
	if len(backends) != 1 {
		return ""
	}
	backend, _ := backends[0].(workloadObject)
	if backend["name"] != name || backend["port"] != 80.0 || (backend["namespace"] != nil && backend["namespace"] != ns) || (backend["kind"] != nil && backend["kind"] != "Service") {
		return ""
	}
	return url
}

func scaleManifest(dep *workloadLive, ref string, current workloadRevision, pause bool) (workloadObject, *apiError) {
	if dep.Spec.Replicas == nil || *dep.Spec.Replicas < 0 || *dep.Spec.Replicas > 1 {
		return nil, fail(409, "unexpected replica count")
	}
	target := 1
	if pause {
		target = 0
	}
	if int64(target) == *dep.Spec.Replicas {
		return nil, nil
	}
	var previous workloadRevision
	if raw := dep.Metadata.Annotations[workloadPrevious]; raw != "" && (json.Unmarshal([]byte(raw), &previous) != nil || !previous.valid(ref)) {
		return nil, fail(409, "invalid rollback history")
	}
	obj := workloadManifest("Deployment", dep.Metadata.Namespace, ref, dep.Metadata.Name, current, dep, previous)
	obj["spec"].(workloadObject)["replicas"] = target
	return obj, nil
}

func catalogWorkloadName(ref string) string {
	return fmt.Sprintf("catalog-%x", sha256.Sum256([]byte(ref)))[:32]
}

func publishableRevision(dep, svc *workloadLive, name, ref string) (workloadRevision, *apiError) {
	if dep == nil || dep.Metadata.DeletionTimestamp != nil || !exposableService(svc, name) || svc.Metadata.DeletionTimestamp != nil || dep.Spec.Replicas == nil || *dep.Spec.Replicas != 1 {
		return workloadRevision{}, fail(409, "service binding or deployment unavailable")
	}
	status := dep.Status
	if dep.Metadata.Generation <= 0 || status.ObservedGeneration != dep.Metadata.Generation || status.UpdatedReplicas != 1 || status.ReadyReplicas != 1 || status.AvailableReplicas != 1 || status.Replicas != 1 {
		return workloadRevision{}, fail(409, "workload rollout not ready")
	}
	return workloadCurrent(dep, ref)
}

func (s *Server) recordWorkloadHealth(r *http.Request, ctx identityContext, ref, ns string) *apiError {
	owner := ctx.ActiveTenantRef
	if _, e := s.authorizeStage(r, ctx, owner, ref, "workload"); e != nil {
		return e
	}
	if e := s.registeredOwner(r, ctx, owner, ref); e != nil {
		return e
	}
	name := catalogWorkloadName(ref)
	dep, e := s.workloadRead(r, owner, ns, ref, name, "deployment")
	if e != nil {
		return e
	}
	svc, e := s.workloadRead(r, owner, ns, ref, name, "service")
	if e != nil {
		return e
	}
	revision, e := publishableRevision(dep, svc, name, ref)
	if e != nil {
		return e
	}
	payload := merge(serviceManagement(ctx), map[string]any{"p_service_ref": ref, "p_namespace": ns, "p_workload": name, "p_image": revision.Image, "p_generation": dep.Metadata.Generation})
	code, _ := s.rpc(r, true, "billing_service_workload_health", payload)
	if code != 200 {
		return fail(502, "billing did not accept workload evidence")
	}
	return nil
}

func checkedInputPlan(result, plan workloadObject, owner, ns, name, image string) (workloadObject, bool) {
	_, digest, ok := strings.Cut(image, "@")
	hash, _ := plan["templateSha256"].(string)
	if !ok || result["tenantRef"] != owner || result["namespace"] != ns || result["applied"] != false || plan["authorized"] != false || plan["workload"] != ns+"/"+name || plan["revision"] != digest || !fileSHA.MatchString(hash) {
		return nil, false
	}
	return workloadObject{"templateSha256": hash, "revision": digest, "workload": ns + "/" + name, "authorized": false}, true
}

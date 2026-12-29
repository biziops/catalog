package catalog

import (
	"net/http"
	"strings"
)

// One private Linux VM per registered service. The executor pins the guest,
// placement and network. Callers have no access to manifests or guest data.
func (s *Server) desktop(w http.ResponseWriter, r *http.Request) {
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
	action, _, b := obj.str("action", true, false, oneOf("create", "status", "start", "stop", "delete", "network_attach", "network_detach"))
	if e := first(a, b); e != nil {
		reply(w, e)
		return
	}
	expected := ""
	if action != "create" && action != "status" {
		expected, _, e = obj.str("expectedUid", true, false, checkUUID)
	}
	if e := first(e, obj.done()); e != nil {
		reply(w, e)
		return
	}
	mode := ""
	switch action {
	case "network_attach":
		mode = "google-relay"
	case "network_detach":
		mode = "offline"
	}
	if mode != "" {
		if ref != "re8ch/merchant/desktop-a" {
			reply(w, fail(403, "network migration unavailable for this service"))
			return
		}
		if expected != strings.ToLower(expected) || expected == "00000000-0000-0000-0000-000000000000" {
			reply(w, fail(400, "expectedUid must be a canonical nonzero UUID"))
			return
		}
	}
	owner := ctx.ActiveTenantRef
	parts := strings.Split(ref, "/")
	if ref == ownerService || owner != "re8ch" || len(parts) != 3 || parts[0] != owner || !projectSegment.MatchString(parts[1]) || !projectSegment.MatchString(parts[2]) {
		reply(w, fail(403, "desktop unavailable for this service owner"))
		return
	}
	if _, e := s.authorizeStage(r, ctx, owner, ref, "workload"); e != nil {
		reply(w, e)
		return
	}
	if e := s.registeredOwner(r, ctx, owner, ref); e != nil {
		reply(w, e)
		return
	}
	ns, name := owner+"-desktop", catalogWorkloadName(ref)
	args := workloadObject{"namespace": ns, "name": name, "service_ref": ref, "action": action}
	if expected != "" {
		args["expected_uid"] = expected
	}
	row, e := s.tenantTool(r, owner, ref, "tenant_desktop_vm", args)
	if e != nil {
		reply(w, e)
		return
	}
	uid, hasUID := row["uid"].(string)
	phase, _ := row["phase"].(string)
	ready, hasReady := row["ready"].(bool)
	if row["tenantRef"] != owner || row["serviceRef"] != ref || row["namespace"] != ns || row["name"] != name ||
		!hasUID || !hasReady || (ready && phase != "Running") || !desktopPhase(action, phase) ||
		(phase == "Absent" && uid != "") || (phase != "Absent" && !uuidPattern.MatchString(uid)) || (expected != "" && uid != expected) {
		reply(w, fail(502, "unconfirmed desktop identity or state; check status"))
		return
	}
	status := http.StatusAccepted
	if action == "status" {
		status = http.StatusOK
	}
	out := workloadObject{"tenantRef": owner, "serviceRef": ref, "namespace": ns, "name": name, "uid": uid, "phase": phase, "ready": ready}
	if mode != "" {
		if row["networkMode"] != mode {
			reply(w, fail(502, "unconfirmed desktop network mode"))
			return
		}
		out["networkMode"] = mode
	}
	write(w, status, out)
}

func desktopPhase(action, phase string) bool {
	switch phase {
	case "Provisioning":
		return action == "status" || action == "create"
	case "Stopped":
		return action == "status" || action == "create" || action == "stop" || action == "network_attach" || action == "network_detach"
	case "Starting", "Running":
		return action == "status" || action == "start"
	case "Stopping":
		return action == "status" || action == "stop"
	case "Deleting":
		return action == "status" || action == "delete"
	case "Absent", "Error":
		return action == "status"
	}
	return false
}

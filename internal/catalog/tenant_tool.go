package catalog

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"time"
)

const tenantEndpoint = "http://workload-executor.tenant-infrastructure.svc/mcp"

// tenantTool is internal to typed handlers. The selected organization comes
// from their verified membership, never from the browser's routing headers.
func (s *Server) tenantTool(r *http.Request, tenant, ref, name string, args map[string]any) (map[string]any, *apiError) {
	switch name {
	case "tenant_desktop_vm", "service_database_query", "tenant_workload_diagnostics", "tenant_exposure_get", "tenant_exposure_create", "tenant_exposure_delete", "service_binding_create", "service_instance_list", "service_instance_plan", "service_instance_create", "tenant_self_service_capabilities", "tenant_namespace_create", "tenant_claim_get", "tenant_claim_plan", "tenant_claim_create", "tenant_claim_update", "runtime_image_build", "tenant_kubernetes_get", "tenant_kubernetes_apply":
	default:
		return nil, fail(403, "unsupported tenant operation")
	}
	auth := r.Header.Get("Authorization")
	if !strings.HasPrefix(auth, "Bearer ") || len(auth) <= 7 {
		return nil, fail(401, "authentication required")
	}
	if tenant == "" || tenant == "admin" {
		return nil, fail(403, "a customer organization is required")
	}
	payload, err := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": map[string]any{"name": name, "arguments": args}})
	if err != nil || len(payload) > 1<<20 {
		return nil, invalid("invalid tenant tool request")
	}
	req, err := http.NewRequestWithContext(r.Context(), "POST", tenantEndpoint, bytes.NewReader(payload))
	if err != nil {
		return nil, fail(503, "tenant service unavailable")
	}
	req.Header.Set("Authorization", auth)
	req.Header.Set("X-RE8CH-Tenant", tenant)
	if ref != "" {
		if !strings.HasPrefix(ref, tenant+"/") || checkServiceRef(ref) != nil {
			return nil, fail(403, "invalid workload service scope")
		}
		req.Header.Set("X-Catalog-Service-Ref", ref)
	} else if name != "tenant_self_service_capabilities" {
		return nil, fail(403, "missing workload service scope")
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json, text/event-stream")
	req.Header.Set("MCP-Protocol-Version", "2025-06-18")
	client := *s.client
	client.Timeout = 90 * time.Second
	client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	resp, err := client.Do(req)
	if err != nil {
		return nil, fail(502, "tenant transport failed; check operation status before retrying")
	}
	defer resp.Body.Close()
	switch resp.StatusCode {
	case 200:
	case 401, 403, 409, 429:
		return nil, fail(resp.StatusCode, "tenant operation rejected")
	default:
		return nil, fail(502, "tenant endpoint unavailable")
	}
	var rpc struct {
		JSONRPC string
		ID      int
		Error   *struct{ Code int }
		Result  *struct {
			IsError           bool
			StructuredContent map[string]any
			Content           []struct{ Type, Text string }
		}
	}
	data, err := io.ReadAll(io.LimitReader(resp.Body, (2<<20)+1))
	if err != nil || len(data) > 2<<20 || json.Unmarshal(data, &rpc) != nil || rpc.JSONRPC != "2.0" || rpc.ID != 1 {
		return nil, fail(502, "invalid tenant reply")
	}
	if rpc.Error != nil {
		if rpc.Error.Code == -32601 {
			return nil, fail(503, "tenant operation unavailable")
		}
		if rpc.Error.Code == -32602 {
			return nil, invalid("tenant operation arguments rejected")
		}
		return nil, fail(502, "tenant protocol failure")
	}
	result := rpc.Result
	if result == nil {
		return nil, fail(502, "missing tenant tool result")
	}
	if result.IsError {
		return nil, fail(422, "tenant tool rejected the operation")
	}
	out := result.StructuredContent
	if out == nil && len(result.Content) == 1 && result.Content[0].Type == "text" {
		if json.Unmarshal([]byte(result.Content[0].Text), &out) != nil {
			return nil, fail(502, "invalid tenant result")
		}
	}
	if wrapped, ok := out["output"].(map[string]any); ok && len(out) == 1 {
		out = wrapped
	}
	if out == nil || out["error"] != nil {
		return nil, fail(502, "unconfirmed tenant result")
	}
	return out, nil
}

func (s *Server) runtimeInfo(w http.ResponseWriter, r *http.Request) {
	ctx, ok := s.authorize(w, r)
	if !ok {
		return
	}
	owner := ctx.ActiveTenantRef
	var ref string
	if r.Method == http.MethodPost {
		obj, e := readObject(r, false)
		if e != nil {
			reply(w, e)
			return
		}
		var err *apiError
		ref, _, err = obj.str("serviceRef", true, false, checkServiceRef)
		if e = first(err, obj.done()); e != nil {
			reply(w, e)
			return
		}
		if _, e = s.authorizeStage(r, ctx, owner, ref, "workload"); e != nil {
			reply(w, e)
			return
		}
	}
	state, e := s.tenantTool(r, owner, ref, "tenant_self_service_capabilities", map[string]any{})
	if e != nil {
		reply(w, e)
		return
	}
	native, valid := state["nativeAccess"].(bool)
	if !valid || state["tenantRef"] != owner {
		reply(w, fail(502, "runtime organization not confirmed"))
		return
	}
	ready := []string{}
	entries, _ := state["readyNamespaces"].([]any)
	for _, value := range entries {
		if n, ok := value.(string); ok && workloadNS.MatchString(n) {
			ready = append(ready, n)
		}
	}
	tools := []string{}
	caps, _ := state["capabilities"].([]any)
	for _, item := range caps {
		cap, _ := item.(map[string]any)
		if cap["canWrite"] != true {
			continue
		}
		switch cap["id"] {
		case "workload":
			if native {
				tools = append(tools, "tenant_kubernetes_apply")
			}
		case "namespace":
			tools = append(tools, "tenant_namespace_create")
		}
	}
	if r.Method != http.MethodPost {
		write(w, 200, map[string]any{"tenantRef": owner, "nativeAccess": native, "namespaces": ready, "tools": tools})
		return
	}
	if !native {
		reply(w, fail(409, "managed workloads use claims"))
		return
	}
	ns := owner + "-default"
	if !workloadNS.MatchString(ns) {
		reply(w, invalid("invalid default namespace"))
		return
	}
	for _, n := range ready {
		if n == ns {
			write(w, 200, map[string]any{"tenantRef": owner, "namespace": ns, "ready": true})
			return
		}
	}
	for _, name := range tools {
		if name == "tenant_namespace_create" {
			if _, e = s.tenantTool(r, owner, ref, name, map[string]any{"namespace": ns}); e != nil {
				reply(w, e)
				return
			}
			write(w, 202, map[string]any{"tenantRef": owner, "namespace": ns, "ready": false})
			return
		}
	}
	reply(w, fail(403, "namespace creation not granted"))
}

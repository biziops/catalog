package catalog

import (
	"crypto/sha256"
	"fmt"
	"net/http"
	"strings"
)

const sharedPG = "database.postgresql.shared.v1"

// Derive the provider key only after checking the registered service owner.
func databaseInstance(ref string) string {
	digest := sha256.Sum256([]byte(ref))
	return fmt.Sprintf("db-%x", digest[:16])
}

func (s *Server) database(w http.ResponseWriter, r *http.Request) {
	s.serviceDatabase(w, r, false)
}

func (s *Server) databaseQuery(w http.ResponseWriter, r *http.Request) {
	s.serviceDatabase(w, r, true)
}

func (s *Server) serviceDatabase(w http.ResponseWriter, r *http.Request, execute bool) {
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
	var query string
	var size *int64
	var b *apiError
	if execute {
		query, _, b = obj.str("query", true, false, nil)
		if first(a, b, obj.done()) != nil || strings.TrimSpace(query) == "" || len(query) > 16384 || strings.ContainsRune(query, 0) {
			reply(w, invalid("serviceRef and query of up to 16384 bytes required"))
			return
		}
	} else {
		size, b = obj.integer("storageGiB", false, 1, 1024)
	}
	if !execute && (first(a, b, obj.done()) != nil || size == nil) {
		reply(w, invalid("serviceRef and storageGiB required"))
		return
	}
	owner := ctx.ActiveTenantRef
	if _, e := s.authorizeStage(r, ctx, owner, ref, "workload"); e != nil {
		reply(w, e)
		return
	}
	if e := s.registeredOwner(r, ctx, owner, ref); e != nil {
		reply(w, e)
		return
	}
	if execute {
		data, e := s.tenantTool(r, owner, ref, "service_database_query", workloadObject{"query": query})
		if e != nil {
			reply(w, e)
			return
		}
		cols, okCols := data["columns"].([]any)
		rows, okRows := data["rows"].([]any)
		count, okCount := data["rowCount"].(float64)
		truncated, okFlag := data["truncated"].(bool)
		if !okCols || !okRows || !okCount || !okFlag {
			reply(w, fail(502, "unconfirmed database response"))
			return
		}
		write(w, 200, workloadObject{"columns": cols, "rows": rows, "rowCount": count, "truncated": truncated})
		return
	}
	name := databaseInstance(ref)
	inventory, e := s.tenantTool(r, owner, ref, "service_instance_list", workloadObject{})
	if e != nil {
		reply(w, e)
		return
	}
	list, ok := inventory["instances"].([]any)
	if !ok || inventory["tenantRef"] != owner {
		reply(w, fail(502, "unconfirmed database inventory"))
		return
	}
	result := workloadObject{"tenantRef": owner, "serviceRef": ref, "instance": name, "phase": "Pending", "ready": false}
	for _, raw := range list {
		item, _ := raw.(workloadObject)
		meta, _ := item["metadata"].(workloadObject)
		if meta["name"] != name {
			continue
		}
		spec, _ := item["spec"].(workloadObject)
		params, _ := spec["parameters"].(workloadObject)
		if spec["tenantRef"] != owner || spec["serviceClass"] != sharedPG || spec["plan"] != "standard" || spec["lifecycle"] != "Requested" || meta["deletionTimestamp"] != nil || fmt.Sprint(params["storageGiB"]) != fmt.Sprint(*size) {
			reply(w, fail(409, "existing database scope, lifecycle or size differs"))
			return
		}
		status, _ := item["status"].(workloadObject)
		generation, gok := meta["generation"].(float64)
		phase, _ := status["phase"].(string)
		if gok && generation > 0 && status["observedGeneration"] == generation && phase != "" {
			result["phase"] = phase
			result["ready"] = phase == "Ready"
		}
		write(w, 200, result)
		return
	}
	args := workloadObject{"name": name, "spec": workloadObject{"serviceClass": sharedPG, "planRef": "standard", "parameters": workloadObject{"storageGiB": *size}}}
	plan, e := s.tenantTool(r, owner, ref, "service_instance_plan", args)
	if e != nil {
		reply(w, e)
		return
	}
	hash, _ := plan["requestHash"].(string)
	intent, _ := plan["intent"].(workloadObject)
	if plan["decision"] != "preview" || plan["tenantRef"] != owner || plan["resourceRef"] != "service://"+owner+"/"+name || !buildDigestPattern.MatchString(hash) || intent["adapter"] != "pigsty-postgresql" || intent["accessUnit"] != "DatabaseRoleSchema" {
		reply(w, fail(502, "unconfirmed shared PostgreSQL plan"))
		return
	}
	args["idempotency_key"] = "catalog-" + strings.TrimPrefix(hash, "sha256:")
	if _, e = s.tenantTool(r, owner, ref, "service_instance_create", args); e != nil {
		reply(w, e)
		return
	}
	write(w, 202, result)
}

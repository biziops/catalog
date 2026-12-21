package contract

import (
	"encoding/json"
	"fmt"
	"os"
	"sort"
	"strings"

	"gopkg.in/yaml.v3"
)

// Manifest is contracts/frontend-calls.json: how page calls map to contracts, which operations of
// the contracts Catalog owns are deliberately not called by the page, and which calls still have
// no contract (each with the issue that owns the gap; the list may only shrink).
type Manifest struct {
	Surfaces  map[string]Surface           `json:"surfaces"`
	Wrappers  []Wrapper                    `json:"wrappers"`
	Owns      []Owned                      `json:"owns"`
	NotCalled map[string]map[string]string `json:"notCalled"`
	Pending   []Pending                    `json:"pending"`
}

type Surface struct {
	Base        string `json:"base"`
	Contract    string `json:"contract"` // "catalog-bff" (local OpenAPI) or "identity-gitops" (pinned inventory)
	Description string `json:"description"`
}

type Owned struct {
	Contract string `json:"contract"`
	Issue    string `json:"issue,omitempty"` // set while the contract is not yet in the pinned inventory
}

type Pending struct {
	Surface   string `json:"surface"`
	Method    string `json:"method"`
	Operation string `json:"operation"`
	Issue     string `json:"issue"`
}

func (p Pending) key() string { return p.Surface + " " + p.Method + " " + p.Operation }

// Upstream is contracts/upstream/identity-gitops.json.
type Upstream struct {
	Repository string `json:"repository"`
	Commit     string `json:"commit"`
	Inventory  string `json:"inventory"`
	Contracts  []struct {
		ID         string `json:"id"`
		Source     string `json:"source"`
		SHA256     string `json:"sha256"`
		Server     string `json:"server"`
		Operations []struct {
			Method      string `json:"method"`
			Path        string `json:"path"`
			OperationID string `json:"operationId"`
		} `json:"operations"`
	} `json:"contracts"`
}

// BFFOperation is one operation of openapi/catalog-bff.yaml.
type BFFOperation struct {
	Method, Path, OperationID string
	Called                    bool
	Reason                    string
}

func LoadJSON(path string, v any) error {
	data, err := os.ReadFile(path)
	if err != nil {
		return err
	}
	dec := json.NewDecoder(strings.NewReader(string(data)))
	dec.DisallowUnknownFields()
	return dec.Decode(v)
}

// LoadBFF reads the operations of an OpenAPI document with their x-frontend markers.
func LoadBFF(path string) ([]BFFOperation, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	var doc struct {
		Paths map[string]map[string]yaml.Node `yaml:"paths"`
	}
	if err := yaml.Unmarshal(data, &doc); err != nil {
		return nil, err
	}
	var ops []BFFOperation
	for p, item := range doc.Paths {
		for method, node := range item {
			switch method {
			case "get", "put", "post", "delete", "patch", "head", "options", "trace":
			default:
				continue
			}
			var op struct {
				OperationID string `yaml:"operationId"`
				Frontend    *struct {
					Called *bool  `yaml:"called"`
					Reason string `yaml:"reason"`
				} `yaml:"x-frontend"`
			}
			if err := node.Decode(&op); err != nil {
				return nil, fmt.Errorf("%s %s: %w", method, p, err)
			}
			if op.Frontend == nil || op.Frontend.Called == nil {
				return nil, fmt.Errorf("%s %s: x-frontend.called is required", strings.ToUpper(method), p)
			}
			ops = append(ops, BFFOperation{Method: strings.ToUpper(method), Path: p, OperationID: op.OperationID, Called: *op.Frontend.Called, Reason: op.Frontend.Reason})
		}
	}
	sort.Slice(ops, func(i, j int) bool { return ops[i].Path+ops[i].Method < ops[j].Path+ops[j].Method })
	return ops, nil
}

// Status of one call in the report.
type Status struct {
	Call
	Contract string // contract id that declares it ("" when pending)
	Declared string // operationId in that contract
	Issue    string // pending: the issue that owns the gap
}

// Result is the closure check outcome.
type Result struct {
	Errors   []string
	Calls    []Status
	Awaiting []Owned // owned contracts not yet in the pinned inventory
	Unused   map[string][]string
}

// BFFPrefix is the path prefix the page's catalogApi base URLs already include.
const BFFPrefix = "/catalog/v1"

// Check compares the scanned calls with the contracts, in both directions.
func Check(scan Scan, m Manifest, up Upstream, bff []BFFOperation) Result {
	var r Result
	errf := func(format string, args ...any) { r.Errors = append(r.Errors, fmt.Sprintf(format, args...)) }
	for _, f := range scan.Findings {
		errf("%s", f)
	}

	// Index every upstream operation by METHOD + absolute URL.
	type decl struct{ contract, operationID string }
	index := map[string]decl{}
	contracts := map[string]map[string]bool{} // contract id -> operationIds
	for _, c := range up.Contracts {
		contracts[c.ID] = map[string]bool{}
		for _, o := range c.Operations {
			index[o.Method+" "+strings.TrimRight(c.Server, "/")+o.Path] = decl{c.ID, o.OperationID}
			contracts[c.ID][o.OperationID] = true
		}
	}
	bffByID := map[string]BFFOperation{}
	for _, o := range bff {
		if o.OperationID == "" {
			errf("catalog-bff: %s %s has no operationId", o.Method, o.Path)
			continue
		}
		bffByID[o.OperationID] = o
		if !o.Called && strings.TrimSpace(o.Reason) == "" {
			errf("catalog-bff: %s is marked not called by the page but gives no reason", o.OperationID)
		}
	}
	pending := map[string]Pending{}
	for _, p := range m.Pending {
		if p.Issue == "" {
			errf("pending %s names no issue", p.key())
		}
		pending[p.key()] = p
	}

	called := map[string]map[string]bool{"catalog-bff": {}}
	pendingUsed := map[string]bool{}
	for _, c := range scan.Calls {
		st := Status{Call: c}
		surface, ok := m.Surfaces[c.Surface]
		if !ok {
			errf("%s:%d: unknown surface %q", c.File, c.Line, c.Surface)
			continue
		}
		switch surface.Contract {
		case "catalog-bff":
			op, ok := bffByID[c.Operation]
			if !ok {
				errf("%s:%d: catalogApi(%q) is not an operation of openapi/catalog-bff.yaml", c.File, c.Line, c.Operation)
				continue
			}
			if !op.Called {
				errf("%s:%d: %s is called by the page but the contract marks it x-frontend.called: false", c.File, c.Line, c.Operation)
			}
			st.Method, st.Contract, st.Declared = op.Method, "catalog-bff", op.OperationID
			called["catalog-bff"][op.OperationID] = true
		default:
			url := strings.TrimRight(surface.Base, "/")
			if c.Surface == "identity-rpc" {
				url += "/" + c.Operation
			} else {
				url += c.Operation
			}
			if d, ok := index[c.Method+" "+url]; ok {
				st.Contract, st.Declared = d.contract, d.operationID
				if called[d.contract] == nil {
					called[d.contract] = map[string]bool{}
				}
				called[d.contract][d.operationID] = true
				if p, stale := pending[st.key()]; stale {
					errf("pending %s is now declared by %s (%s); remove it from contracts/frontend-calls.json", p.key(), d.contract, p.Issue)
				}
			} else if p, ok := pending[st.key()]; ok {
				st.Issue = p.Issue
			} else {
				errf("%s:%d: %s %s is in no contract; declare it upstream or add it to pending with an issue", c.File, c.Line, c.Method, url)
			}
			pendingUsed[st.key()] = true
		}
		r.Calls = append(r.Calls, st)
	}
	for _, p := range m.Pending {
		if !pendingUsed[p.key()] {
			errf("pending %s is no longer called; remove it from contracts/frontend-calls.json", p.key())
		}
	}

	// Reverse direction: each operation of a contract Catalog owns has a caller or a stated reason.
	r.Unused = map[string][]string{}
	check := func(contract string, ops []string) {
		reasons := m.NotCalled[contract]
		for _, id := range ops {
			reason, excused := reasons[id]
			switch {
			case called[contract][id] && excused:
				errf("%s: %s is called by the page; remove it from notCalled", contract, id)
			case !called[contract][id] && !excused:
				errf("%s: %s has no caller in static/*.js and no notCalled reason", contract, id)
			case excused && strings.TrimSpace(reason) == "":
				errf("%s: notCalled %s needs a reason", contract, id)
			case !called[contract][id]:
				r.Unused[contract] = append(r.Unused[contract], id)
			}
		}
		for id := range reasons {
			if !contains(ops, id) {
				errf("%s: notCalled %s is not an operation of the contract", contract, id)
			}
		}
	}
	for _, o := range bff {
		if o.Called && !called["catalog-bff"][o.OperationID] {
			errf("catalog-bff: %s is marked x-frontend.called: true but static/*.js never calls it", o.OperationID)
		}
	}
	for _, o := range bff {
		if !o.Called {
			r.Unused["catalog-bff"] = append(r.Unused["catalog-bff"], o.OperationID)
		}
	}
	if len(m.NotCalled["catalog-bff"]) > 0 {
		errf("catalog-bff: state reasons in x-frontend, not in notCalled")
	}
	for _, owned := range m.Owns {
		ops, present := contracts[owned.Contract]
		if !present {
			if owned.Issue == "" {
				errf("owned contract %s is not in %s@%s", owned.Contract, up.Repository, short(up.Commit))
			} else {
				r.Awaiting = append(r.Awaiting, owned)
			}
			continue
		}
		if owned.Issue != "" {
			errf("owned contract %s is now in the pinned inventory; drop its issue from contracts/frontend-calls.json", owned.Contract)
		}
		var ids []string
		for id := range ops {
			ids = append(ids, id)
		}
		sort.Strings(ids)
		check(owned.Contract, ids)
	}

	// The page's operation table must agree with the contract.
	for id, mp := range scan.BFFTable {
		op, ok := bffByID[id]
		if !ok {
			errf("CATALOG_API.%s is not an operation of openapi/catalog-bff.yaml", id)
			continue
		}
		if op.Method != mp[0] || op.Path != BFFPrefix+mp[1] {
			errf("CATALOG_API.%s is %s %s; the contract says %s %s", id, mp[0], BFFPrefix+mp[1], op.Method, op.Path)
		}
	}
	for id := range called["catalog-bff"] {
		if _, ok := scan.BFFTable[id]; !ok {
			errf("catalogApi(%q) is called but missing from CATALOG_API", id)
		}
	}
	for _, list := range r.Unused {
		sort.Strings(list)
	}
	return r
}

func (s Status) key() string { return s.Surface + " " + s.Method + " " + s.Operation }

func contains(list []string, v string) bool {
	for _, x := range list {
		if x == v {
			return true
		}
	}
	return false
}

func short(sha string) string {
	if len(sha) > 12 {
		return sha[:12]
	}
	return sha
}

// Run loads the manifest, pinned inventory, BFF contract and pages from a repository root and checks them.
func Run(root string) (Result, Manifest, Upstream, error) {
	var m Manifest
	var up Upstream
	if err := LoadJSON(root+"/contracts/frontend-calls.json", &m); err != nil {
		return Result{}, m, up, err
	}
	if err := LoadJSON(root+"/contracts/upstream/identity-gitops.json", &up); err != nil {
		return Result{}, m, up, err
	}
	bff, err := LoadBFF(root + "/openapi/catalog-bff.yaml")
	if err != nil {
		return Result{}, m, up, err
	}
	scan, err := ScanDir(root+"/static", m.Wrappers)
	if err != nil {
		return Result{}, m, up, err
	}
	return Check(scan, m, up, bff), m, up, nil
}

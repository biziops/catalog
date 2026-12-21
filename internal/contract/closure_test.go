package contract

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

const root = "../.."

// TestFrontendCallsAreClosed: every request static/*.js can send is declared by a contract (or is a
// listed gap with an owning issue), and every operation of a contract Catalog owns has a caller or a reason.
func TestFrontendCallsAreClosed(t *testing.T) {
	r, m, up, err := Run(root)
	if err != nil {
		t.Fatal(err)
	}
	for _, e := range r.Errors {
		t.Error(e)
	}
	want := Markdown(r, m, up)
	got, _ := os.ReadFile(filepath.Join(root, "contracts/frontend-inventory.md"))
	if string(got) != want {
		t.Error("contracts/frontend-inventory.md is stale; run: go run ./cmd/contract-inventory > contracts/frontend-inventory.md")
	}
}

func scanSource(t *testing.T, src string, wrappers []Wrapper) Scan {
	t.Helper()
	dir := filepath.Join(t.TempDir(), "static")
	os.Mkdir(dir, 0o755)
	if err := os.WriteFile(filepath.Join(dir, "page.js"), []byte(src), 0o644); err != nil {
		t.Fatal(err)
	}
	s, err := ScanDir(dir, wrappers)
	if err != nil {
		t.Fatal(err)
	}
	return s
}

var testWrappers = []Wrapper{{Function: "ledgerRpc", Surface: "identity-rpc"}, {Function: "catalogApi", Surface: "catalog-bff"}}

func TestScanRejectsUnattributedCalls(t *testing.T) {
	for name, src := range map[string]string{
		"bare fetch":          "fetch('https://example.com/x');",
		"window fetch":        "window.fetch(url);",
		"dynamic rpc":         "const n = 'catalog_' + kind; ledgerRpc(n);",
		"dynamic bff":         "catalogApi(op, {});",
		"xhr":                 "new XMLHttpRequest();",
		"beacon":              "navigator.sendBeacon('/x', data);",
		"websocket":           "const s = new WebSocket('wss://x');",
		"bad note":            "// contract: somewhere\nfetch(u);",
		"undeclared wrapper":  "// contract: wrapper mystery\nfetch(u);",
		"pass-through abroad": "// contract: pass-through call\nledgerRpc(name);",
	} {
		t.Run(name, func(t *testing.T) {
			if s := scanSource(t, src, testWrappers); len(s.Findings) == 0 {
				t.Fatalf("no finding for %q", src)
			}
		})
	}
}

func TestScanReadsLiteralOperations(t *testing.T) {
	src := "async function go() {\n  await ledgerRpc('catalog_services');\n  await catalogApi(`getContext`);\n  // contract: user-hub-auth POST /oauth/token\n  await fetch(AUTH + '/oauth/token', {});\n}\nconst CATALOG_API = { getContext: ['GET', '/context'] };\n"
	s := scanSource(t, src, testWrappers)
	if len(s.Findings) != 0 {
		t.Fatal(s.Findings)
	}
	got := []string{}
	for _, c := range s.Calls {
		got = append(got, c.Surface+" "+c.Method+" "+c.Operation)
	}
	if strings.Join(got, "|") != "identity-rpc POST catalog_services|catalog-bff  getContext|user-hub-auth POST /oauth/token" {
		t.Fatalf("calls: %q", got)
	}
	if s.BFFTable["getContext"] != [2]string{"GET", "/context"} {
		t.Fatalf("table: %v", s.BFFTable)
	}
}

func TestCheckFailsBothDirections(t *testing.T) {
	_, m, up, err := Run(root)
	if err != nil {
		t.Fatal(err)
	}
	bff, _ := LoadBFF(filepath.Join(root, "openapi/catalog-bff.yaml"))
	scan, _ := ScanDir(filepath.Join(root, "static"), m.Wrappers)

	// A call the contracts do not know.
	extra := scan
	extra.Calls = append(append([]Call{}, scan.Calls...), Call{File: "static/x.js", Line: 1, Surface: "identity-rpc", Method: "POST", Operation: "drop_everything"})
	expectError(t, Check(extra, m, up, bff), "drop_everything")

	// An owned operation nobody calls.
	var fewer Scan = scan
	fewer.Calls = nil
	for _, c := range scan.Calls {
		if c.Operation != "catalog_order" {
			fewer.Calls = append(fewer.Calls, c)
		}
	}
	expectError(t, Check(fewer, m, up, bff), "catalog_order has no caller")

	// A BFF operation marked as called that the page no longer calls.
	fewer.Calls = nil
	for _, c := range scan.Calls {
		if c.Operation != "setServiceInterfaces" {
			fewer.Calls = append(fewer.Calls, c)
		}
	}
	expectError(t, Check(fewer, m, up, bff), "setServiceInterfaces is marked x-frontend.called: true")

	// A pending gap that has been closed upstream must be removed.
	stale := m
	stale.Pending = append(append([]Pending{}, m.Pending...), Pending{Surface: "identity-rpc", Method: "POST", Operation: "catalog_services", Issue: "x"})
	expectError(t, Check(scan, stale, up, bff), "remove it from contracts/frontend-calls.json")

	// The page's operation table disagrees with the contract.
	wrong := scan
	wrong.BFFTable = map[string][2]string{}
	for k, v := range scan.BFFTable {
		wrong.BFFTable[k] = v
	}
	wrong.BFFTable["updateService"] = [2]string{"PUT", "/services/{serviceRef}"}
	expectError(t, Check(wrong, m, up, bff), "CATALOG_API.updateService")
}

func expectError(t *testing.T, r Result, fragment string) {
	t.Helper()
	for _, e := range r.Errors {
		if strings.Contains(e, fragment) {
			return
		}
	}
	t.Errorf("expected an error containing %q, got %q", fragment, r.Errors)
}

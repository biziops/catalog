package catalog

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

const desktopRef = "re8ch/merchant/desktop-a"
const desktopUID = "bc45594c-6a71-4fab-82fc-c285d7792bc6"

func desktopFixture(t *testing.T, owner, role string, registered bool, executor func(workloadObject) workloadObject) func(string) *httptest.ResponseRecorder {
	t.Helper()
	s := New(Config{IdentityUserURL: "https://identity.test/user", IdentityRestURL: "https://identity.test", BillingROURL: "https://billing.test", BillingROToken: "test"}, http.NotFoundHandler())
	s.client.Transport = runtimeTransport(func(req *http.Request) (*http.Response, error) {
		var data string
		switch req.URL.String() {
		case "https://identity.test/user":
			data = `{"id":"00000000-0000-4000-8000-000000000001"}`
		case "https://identity.test/rpc/my_tenant_runtime_contexts":
			data = fmt.Sprintf(`[{"tenant_ref":%q,"tenant_role":%q,"is_active":true}]`, owner, role)
		case "https://identity.test/rpc/identity_center":
			data = `{"organizations":[]}`
		case "https://billing.test/rpc/billing_services_list":
			data = `{"items":[]}`
			if registered {
				data = fmt.Sprintf(`{"items":[{"service_ref":%q,"owner_tenant_ref":"re8ch"}]}`, desktopRef)
			}
		case tenantEndpoint:
			if executor == nil {
				t.Fatal("unexpected tenant call")
			}
			if req.Header.Get("Authorization") != "Bearer caller" || req.Header.Get("X-Catalog-Service-Ref") != desktopRef || req.Header.Get("X-RE8CH-Tenant") != "re8ch" {
				t.Fatal("invalid scope")
			}
			var rpc struct {
				Params struct {
					Name      string
					Arguments workloadObject
				}
			}
			if json.NewDecoder(req.Body).Decode(&rpc) != nil || rpc.Params.Name != "tenant_desktop_vm" {
				t.Fatal("unexpected operation")
			}
			body, _ := json.Marshal(executor(rpc.Params.Arguments))
			data = `{"jsonrpc":"2.0","id":1,"result":{"structuredContent":` + string(body) + `}}`
		default:
			t.Fatal(req.URL)
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(data))}, nil
	})
	return func(body string) *httptest.ResponseRecorder {
		r := httptest.NewRequest("POST", "/catalog/v1/workloads/desktop", strings.NewReader(body))
		r.Header.Set("Content-Type", "application/json")
		r.Header.Set("Authorization", "Bearer caller")
		r.Header.Set("X-RE8CH-Tenant", "foreign")
		w := httptest.NewRecorder()
		s.Handler().ServeHTTP(w, r)
		return w
	}
}

func TestDesktopLifecycle(t *testing.T) {
	for _, tc := range []struct {
		action, phase string
		code          int
	}{
		{"create", "Provisioning", 202}, {"create", "Stopped", 202}, {"start", "Starting", 202}, {"status", "Running", 200}, {"stop", "Stopping", 202}, {"delete", "Deleting", 202}, {"status", "Absent", 200},
	} {
		uid := desktopUID
		if tc.phase == "Absent" {
			uid = ""
		}
		body := workloadObject{"serviceRef": desktopRef, "action": tc.action}
		check := tc.action != "create" && tc.action != "status"
		if check {
			body["expectedUid"] = uid
		}
		call := desktopFixture(t, "re8ch", "admin", true, func(args workloadObject) workloadObject {
			if args["action"] != tc.action || args["namespace"] != "re8ch-desktop" || args["name"] != catalogWorkloadName(desktopRef) || args["service_ref"] != desktopRef {
				t.Fatal(args)
			}
			if check && (args["expected_uid"] != uid || len(args) != 5) || !check && len(args) != 4 {
				t.Fatal(args)
			}
			return workloadObject{"tenantRef": "re8ch", "namespace": args["namespace"], "name": args["name"], "serviceRef": desktopRef, "uid": uid, "phase": tc.phase, "ready": tc.phase == "Running", "private": "secret"}
		})
		raw, _ := json.Marshal(body)
		w := call(string(raw))
		var out workloadObject
		if w.Code != tc.code || json.Unmarshal(w.Body.Bytes(), &out) != nil || out["phase"] != tc.phase || out["uid"] != uid || len(out) != 7 || strings.Contains(w.Body.String(), "secret") {
			t.Fatal(tc, w.Code, w.Body.String())
		}
	}
}
func TestDesktopInvalidInputAndAuthorization(t *testing.T) {
	for _, tc := range []struct {
		owner, role string
		registered  bool
		fields      string
		code        int
	}{
		{"admin", "admin", true, `"action":"status"`, 403},
		{"other", "admin", true, `"action":"create"`, 403},
		{"re8ch", "viewer", true, `"action":"status"`, 403},
		{"re8ch", "operator", true, `"action":"create"`, 403},
		{"re8ch", "admin", false, `"action":"create"`, 404},
		{"re8ch", "admin", true, `"action":"create","namespace":"other"`, 400},
		{"re8ch", "admin", true, `"action":"create","image":"anything"`, 400},
		{"re8ch", "admin", true, `"action":"status","expectedUid":"` + desktopUID + `"`, 400},
		{"re8ch", "admin", true, `"action":"delete"`, 400},
		{"re8ch", "admin", true, `"action":"stop","expectedUid":null`, 400},
		{"re8ch", "admin", true, `"action":"start","expectedUid":"bad"`, 400},
		{"re8ch", "admin", true, `"action":"exec"`, 400},
	} {
		call := desktopFixture(t, tc.owner, tc.role, tc.registered, nil)
		w := call(`{"serviceRef":"` + desktopRef + `",` + tc.fields + `}`)
		if w.Code != tc.code {
			t.Fatalf("%+v: %d %s", tc, w.Code, w.Body.String())
		}
	}
}
func TestDesktopRejectsUnconfirmedMutation(t *testing.T) {
	for key, value := range (workloadObject{"tenantRef": "other", "namespace": "other", "name": "other", "serviceRef": "other", "uid": "00000000-0000-4000-8000-000000000001", "phase": "Running", "ready": true}) {
		call := desktopFixture(t, "re8ch", "admin", true, func(args workloadObject) workloadObject {
			row := workloadObject{"tenantRef": "re8ch", "namespace": args["namespace"], "name": args["name"], "serviceRef": desktopRef, "uid": desktopUID, "phase": "Deleting", "ready": false}
			row[key] = value
			return row
		})
		w := call(`{"serviceRef":"` + desktopRef + `","action":"delete","expectedUid":"` + desktopUID + `"}`)
		if w.Code != 502 {
			t.Fatal(key, w.Code, w.Body.String())
		}
	}
}

func TestDesktopNetworkMigration(t *testing.T) {
	for action, mode := range map[string]string{"network_attach": "google-relay", "network_detach": "offline"} {
		raw := fmt.Sprintf(`{"serviceRef":%q,"action":%q,"expectedUid":%q}`, desktopRef, action, desktopUID)
		deny := desktopFixture(t, "re8ch", "admin", true, nil)
		for _, invalid := range []string{
			strings.Replace(raw, desktopRef, "re8ch/merchant/metricool-a", 1),
			strings.Replace(raw, desktopUID, strings.ToUpper(desktopUID), 1),
			strings.Replace(raw, desktopUID, "00000000-0000-0000-0000-000000000000", 1),
			strings.Replace(raw, `,"expectedUid":"`+desktopUID+`"`, "", 1),
			strings.TrimSuffix(raw, "}") + `,"networkMode":"custom"}`,
		} {
			if w := deny(invalid); w.Code != 400 && w.Code != 403 {
				t.Fatal(invalid, w.Code)
			}
		}
		for _, tc := range []struct {
			phase, observed string
			code            int
		}{{"Stopped", mode, 202}, {"Stopped", "", 502}, {"Running", mode, 502}, {"Stopped", "foreign", 502}} {
			call := desktopFixture(t, "re8ch", "admin", true, func(args workloadObject) workloadObject {
				if len(args) != 5 || args["expected_uid"] != desktopUID || args["action"] != action || args["service_ref"] != desktopRef {
					t.Fatal(args)
				}
				return workloadObject{"tenantRef": "re8ch", "namespace": args["namespace"], "name": args["name"], "serviceRef": desktopRef, "uid": desktopUID, "phase": tc.phase, "ready": false, "networkMode": tc.observed}
			})
			w := call(raw)
			if w.Code != tc.code || (tc.code == 202 && !strings.Contains(w.Body.String(), `"networkMode":"`+mode+`"`)) {
				t.Fatal(tc, w.Code, w.Body.String())
			}
		}
	}
}

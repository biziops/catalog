package catalog

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"

	"github.com/modelcontextprotocol/go-sdk/mcp"
	"github.com/re8ch-business/catalog/openapi"
	"gopkg.in/yaml.v3"
)

const resource = "https://db-rw.re8ch.com/catalog/v1/mcp"
const metadataPath = "/catalog/v1/.well-known/oauth-protected-resource"

type mcpCaller struct{}
type verifiedCaller struct {
	identityContext
	bearer string
}
type schema = map[string]any

// MCP is a second transport over the existing route table. Neither the
// destination nor a tenant, bearer, or internal service token is a tool input.
func (s *Server) mountMCP(mux *http.ServeMux, routes []route) {
	ms := mcp.NewServer(&mcp.Implementation{Name: "biziops-catalog", Version: "1"}, nil)
	var spec schema
	if err := yaml.Unmarshal(openapi.Catalog, &spec); err != nil {
		panic(err)
	}
	revision := fmt.Sprintf("sha256:%x", sha256.Sum256(openapi.Catalog))
	native := map[string]bool{}
	for _, rt := range routes {
		if !strings.HasPrefix(rt.Path, "/catalog/v1/") {
			continue
		}
		op := operationFor(spec, rt)
		native["oas_"+rt.OperationID] = true
		// Keep OpenAPI regex syntax intact. Validation stays in the REST handler.
		ms.AddTool(&mcp.Tool{Name: "oas_" + rt.OperationID, Description: op.summary, InputSchema: op.input,
			Meta:        mcp.Meta{"re8ch.com/catalog": schema{"revision": revision, "operationId": rt.OperationID}},
			Annotations: &mcp.ToolAnnotations{ReadOnlyHint: rt.Method == http.MethodGet}}, op.call)
	}
	ms.AddReceivingMiddleware(s.publishedOperations(native))
	transport := mcp.NewStreamableHTTPHandler(func(*http.Request) *mcp.Server { return ms }, &mcp.StreamableHTTPOptions{Stateless: true, JSONResponse: true, MaxRequestBodyBytes: 2 * maxBody})
	mux.HandleFunc("GET "+metadataPath, func(w http.ResponseWriter, r *http.Request) {
		write(w, 200, schema{"resource": resource, "authorization_servers": []string{"https://db-rw.re8ch.com/auth/v1"}, "scopes_supported": strings.Fields("openid profile email offline_access")})
	})
	mux.HandleFunc("/catalog/v1/mcp", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			w.Header().Set("Allow", "POST")
			w.WriteHeader(405)
			return
		}
		if origin := r.Header.Get("Origin"); origin != "" && w.Header().Get("Access-Control-Allow-Origin") != origin {
			w.WriteHeader(403)
			return
		}
		id, e := s.identity(r)
		if e != nil {
			if e.status == 401 {
				w.Header().Set("WWW-Authenticate", `Bearer resource_metadata="https://db-rw.re8ch.com`+metadataPath+`"`)
			}
			reply(w, e)
			return
		}
		ctx := context.WithValue(r.Context(), mcpCaller{}, verifiedCaller{id, r.Header.Get("Authorization")})
		transport.ServeHTTP(w, r.WithContext(ctx))
	})
}

type operation struct {
	route
	summary string
	input   schema
	grouped bool
}

// Resolve only references inside the reviewed embedded document.
func expand(spec schema, value any) any {
	switch v := value.(type) {
	case schema:
		if ref, ok := v["$ref"].(string); ok {
			if !strings.HasPrefix(ref, "#/components/") {
				panic("external contract reference")
			}
			var target any = spec
			for _, k := range strings.Split(ref[2:], "/") {
				target = target.(schema)[k]
			}
			return expand(spec, target)
		}
		out := schema{}
		for k, x := range v {
			out[k] = expand(spec, x)
		}
		return out
	case []any:
		out := make([]any, len(v))
		for i, x := range v {
			out[i] = expand(spec, x)
		}
		return out
	}
	return value
}

func operationFor(spec schema, rt route) operation {
	path := spec["paths"].(schema)[rt.Path].(schema)
	op := path[strings.ToLower(rt.Method)].(schema)
	if op["operationId"] != rt.OperationID {
		panic("OpenAPI route drift")
	}
	summary, _ := op["summary"].(string)
	props := schema{}
	input := schema{"type": "object", "properties": props, "additionalProperties": false}
	var required []string
	for _, part := range []schema{path, op} {
		params, _ := part["parameters"].([]any)
		for _, raw := range params {
			p := expand(spec, raw).(schema)
			k := p["in"].(string)
			if k != "path" && k != "query" {
				panic("unsupported parameter location")
			}
			group, ok := props[k].(schema)
			if !ok {
				group = schema{"type": "object", "properties": schema{}, "additionalProperties": false}
				props[k] = group
			}
			name := p["name"].(string)
			group["properties"].(schema)[name] = p["schema"]
			if p["required"] == true {
				names, _ := group["required"].([]string)
				if len(names) == 0 {
					required = append(required, k)
				}
				group["required"] = append(names, name)
			}
		}
	}
	grouped := len(props) > 0
	if b, ok := op["requestBody"].(schema); ok {
		body := expand(spec, b["content"].(schema)["application/json"].(schema)["schema"]).(schema)
		if grouped {
			props["body"] = body
			if b["required"] == true {
				required = append(required, "body")
			}
		} else {
			input = body
		}
	}
	if len(required) > 0 {
		input["required"] = required
	}
	return operation{rt, summary, input, grouped}
}

func (op operation) call(ctx context.Context, req *mcp.CallToolRequest) (*mcp.CallToolResult, error) {
	raw := req.Params.Arguments
	if len(raw) == 0 {
		raw = json.RawMessage("{}")
	}
	r, _ := http.NewRequestWithContext(ctx, op.Method, resource, nil)
	r.URL.Path = op.Path
	r.Body = http.NoBody
	caller, ok := ctx.Value(mcpCaller{}).(verifiedCaller)
	if !ok {
		return nil, fmt.Errorf("verified session required")
	}
	r.Header.Set("Authorization", caller.bearer)
	invalid := func() (*mcp.CallToolResult, error) { return nil, fmt.Errorf("invalid operation arguments") }
	if !op.grouped && op.Method == http.MethodGet {
		var args map[string]json.RawMessage
		if json.Unmarshal(raw, &args) != nil || args == nil || len(args) != 0 {
			return invalid()
		}
	}
	if op.grouped {
		var groups map[string]json.RawMessage
		if json.Unmarshal(raw, &groups) != nil || groups == nil {
			return invalid()
		}
		required, _ := op.input["required"].([]string)
		for _, key := range required {
			if groups[key] == nil {
				return invalid()
			}
		}
		raw = nil
		for key, data := range groups {
			group, ok := op.input["properties"].(schema)[key].(schema)
			if !ok {
				return invalid()
			}
			if key == "body" {
				raw = data
				continue
			}
			var fields map[string]string
			if json.Unmarshal(data, &fields) != nil {
				return invalid()
			}
			query := url.Values{}
			for k, v := range fields {
				if _, ok := group["properties"].(schema)[k]; !ok {
					return invalid()
				}
				if key == "path" {
					r.SetPathValue(k, v)
				} else {
					query.Set(k, v)
				}
			}
			if key == "query" {
				r.URL.RawQuery = query.Encode()
			}
		}
	}
	if op.Method != http.MethodGet && raw != nil {

		r.Header.Set("Content-Type", "application/json")
		r.Body = io.NopCloser(bytes.NewReader(raw))
		r.ContentLength = int64(len(raw))
	}
	rec := httptest.NewRecorder()
	op.handler(rec, r)
	return &mcp.CallToolResult{IsError: rec.Code >= 400, Content: []mcp.Content{&mcp.TextContent{Text: rec.Body.String()}}}, nil
}

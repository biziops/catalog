package catalog

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"regexp"
	"time"

	"github.com/modelcontextprotocol/go-sdk/mcp"
)

const publishedRuntime = "http://re8ch-catalog-runtime.tenant-infrastructure.svc:19448/internal/openapi/mcp"

var publishedName = regexp.MustCompile("^oas_[a-z][a-z0-9_]{0,58}$")
var unavailable = errors.New("published operation unavailable for the active organization; refresh tools/list")

// Never use endpoint_ref or interface_source as a bearer destination. The
// runtime resolves the active binding and exchanges the token for each call.
func (s *Server) publishedRPC(ctx context.Context, method string, params schema, out any) error {
	id, ok := ctx.Value(mcpCaller{}).(verifiedCaller)
	if !ok || id.ActiveTenantRef == "" || id.bearer == "" {
		return unavailable
	}
	data, err := json.Marshal(schema{"jsonrpc": "2.0", "id": 1, "method": method, "params": params})
	if err != nil {
		return unavailable
	}
	r, err := http.NewRequestWithContext(ctx, http.MethodPost, publishedRuntime, bytes.NewReader(data))
	if err != nil {
		return unavailable
	}
	r.Header.Set("Authorization", id.bearer)
	r.Header.Set("X-RE8CH-Tenant", id.ActiveTenantRef)
	r.Header.Set("Content-Type", "application/json")
	r.Header.Set("Accept", "application/json, text/event-stream")
	r.Header.Set("MCP-Protocol-Version", "2025-06-18")
	client := *s.client
	client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	client.Timeout = 35 * time.Second
	res, err := client.Do(r)
	if err != nil {
		return unavailable
	}
	defer res.Body.Close()
	if res.StatusCode != 200 {
		return unavailable
	}
	const limit = 4 << 20
	raw, err := io.ReadAll(io.LimitReader(res.Body, limit+1))
	var msg struct {
		JSONRPC       string
		ID            int
		Result, Error json.RawMessage
	}
	if err != nil || len(raw) > limit || json.Unmarshal(raw, &msg) != nil || msg.ID != 1 || msg.JSONRPC != "2.0" || msg.Error != nil || len(msg.Result) == 0 || msg.Result[0] != '{' || json.Unmarshal(msg.Result, out) != nil {
		return unavailable
	}
	return nil
}

// Discovery belongs to one request. Never add tenant tools to the shared server.
func (s *Server) publishedOperations(native map[string]bool) mcp.Middleware {
	return func(next mcp.MethodHandler) mcp.MethodHandler {
		return func(ctx context.Context, method string, req mcp.Request) (mcp.Result, error) {
			if call, ok := req.(*mcp.CallToolRequest); ok && method == "tools/call" && !native[call.Params.Name] && publishedName.MatchString(call.Params.Name) {
				var result mcp.CallToolResult
				args := call.Params.Arguments
				if len(args) == 0 {
					args = json.RawMessage("{}")
				}
				if err := s.publishedRPC(ctx, method, schema{"name": call.Params.Name, "arguments": args}, &result); err != nil {
					return nil, err
				}
				return &result, nil
			}
			result, err := next(ctx, method, req)
			list, ok := result.(*mcp.ListToolsResult)
			if err != nil || !ok || method != "tools/list" || list.NextCursor != "" {
				return result, err
			}
			ctx, cancel := context.WithTimeout(ctx, 4*time.Second)
			defer cancel()
			params := schema{}
			seen := map[string]bool{}
			var extra []*mcp.Tool
			for page := 0; page < 16; page++ {
				var remote mcp.ListToolsResult
				if s.publishedRPC(ctx, method, params, &remote) != nil || remote.Tools == nil {
					break
				}
				for _, tool := range remote.Tools {
					if tool == nil || native[tool.Name] || !publishedName.MatchString(tool.Name) || tool.InputSchema == nil || seen[tool.Name] {
						continue
					}
					seen[tool.Name] = true
					extra = append(extra, tool)
				}
				if remote.NextCursor == "" {
					list.Tools = append(list.Tools, extra...)
					return list, nil
				}
				params["cursor"] = remote.NextCursor
			}
			list.Meta = mcp.Meta{"re8ch.com/publishedOperations": "unavailable"}
			return list, nil
		}
	}
}

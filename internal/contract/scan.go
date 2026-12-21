// Package contract inventories the requests the Catalog pages send and checks them against
// the contracts that govern them: the BFF's openapi/catalog-bff.yaml and the identity-gitops
// contract inventory (api/contracts.json), pinned in contracts/upstream/identity-gitops.json.
package contract

import (
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"regexp"
	"sort"
	"strings"

	"github.com/dop251/goja/ast"
	"github.com/dop251/goja/file"
	"github.com/dop251/goja/parser"
)

// Call is one request a page can send.
type Call struct {
	File      string `json:"file"`
	Line      int    `json:"line"`
	Surface   string `json:"surface"`
	Method    string `json:"method,omitempty"`
	Operation string `json:"operation"` // RPC name, BFF operationId, or path for annotated fetches
}

// Finding is a call site the scan cannot attribute to a contract.
type Finding struct {
	File string
	Line int
	Msg  string
}

func (f Finding) String() string { return fmt.Sprintf("%s:%d: %s", f.File, f.Line, f.Msg) }

// Wrapper is a function whose first argument names an operation on a surface.
type Wrapper struct {
	Function string   `json:"function"`
	Surface  string   `json:"surface"`
	Files    []string `json:"files,omitempty"` // empty: every file
}

func (w Wrapper) appliesTo(file string) bool {
	if len(w.Files) == 0 {
		return true
	}
	for _, f := range w.Files {
		if f == file {
			return true
		}
	}
	return false
}

// Scan is the result of reading every static/*.js file.
type Scan struct {
	Calls    []Call
	Findings []Finding
	// BFFTable is the CATALOG_API object literal: operationId -> [method, path].
	BFFTable map[string][2]string
}

var annotation = regexp.MustCompile(`//\s*contract:\s*(.+?)\s*$`)

// network APIs other than fetch that would bypass the inventory.
var forbiddenCallees = map[string]bool{"XMLHttpRequest": true, "WebSocket": true, "EventSource": true, "sendBeacon": true, "importScripts": true}

// ScanDir parses each .js file under dir. Paths in results are "static/<name>" relative to dir's parent.
func ScanDir(dir string, wrappers []Wrapper) (Scan, error) {
	files, err := filepath.Glob(filepath.Join(dir, "*.js"))
	if err != nil {
		return Scan{}, err
	}
	sort.Strings(files)
	out := Scan{BFFTable: map[string][2]string{}}
	for _, path := range files {
		src, err := os.ReadFile(path)
		if err != nil {
			return Scan{}, err
		}
		name := filepath.ToSlash(filepath.Join(filepath.Base(dir), filepath.Base(path)))
		program, err := parser.ParseFile(nil, name, string(src), 0)
		if err != nil {
			return Scan{}, fmt.Errorf("%s: %w", name, err)
		}
		s := &fileScan{name: name, lines: strings.Split(string(src), "\n"), file: program.File, wrappers: wrappers, out: &out}
		s.walk(reflect.ValueOf(program))
	}
	sort.Slice(out.Calls, func(i, j int) bool {
		a, b := out.Calls[i], out.Calls[j]
		if a.File != b.File {
			return a.File < b.File
		}
		return a.Line < b.Line
	})
	return out, nil
}

type fileScan struct {
	name     string
	lines    []string
	file     *file.File
	wrappers []Wrapper
	out      *Scan
}

var astPkg = reflect.TypeOf(ast.Identifier{}).PkgPath()

func (s *fileScan) walk(v reflect.Value) {
	switch v.Kind() {
	case reflect.Interface:
		if !v.IsNil() {
			s.walk(v.Elem())
		}
	case reflect.Pointer:
		if v.IsNil() || v.Elem().Kind() != reflect.Struct || v.Elem().Type().PkgPath() != astPkg {
			return
		}
		switch n := v.Interface().(type) {
		case *ast.CallExpression:
			s.call(n.Callee, n.ArgumentList, n.Idx0())
		case *ast.NewExpression:
			s.call(n.Callee, n.ArgumentList, n.Idx0())
		case *ast.Binding:
			s.binding(n)
		}
		s.walk(v.Elem())
	case reflect.Struct:
		if v.Type().PkgPath() != astPkg {
			return
		}
		for i := 0; i < v.NumField(); i++ {
			s.walk(v.Field(i))
		}
	case reflect.Slice:
		for i := 0; i < v.Len(); i++ {
			s.walk(v.Index(i))
		}
	}
}

func (s *fileScan) line(idx file.Idx) int { return s.file.Position(int(idx) - s.file.Base()).Line }

// annotationAt returns the "// contract:" text on the call's line or in the comment lines just above it.
func (s *fileScan) annotationAt(line int) string {
	if m := annotation.FindStringSubmatch(s.lines[line-1]); m != nil {
		return m[1]
	}
	for l := line - 1; l >= 1; l-- {
		text := strings.TrimSpace(s.lines[l-1])
		if !strings.HasPrefix(text, "//") {
			break
		}
		if m := annotation.FindStringSubmatch(text); m != nil {
			return m[1]
		}
	}
	return ""
}

func (s *fileScan) find(line int, format string, args ...any) {
	s.out.Findings = append(s.out.Findings, Finding{File: s.name, Line: line, Msg: fmt.Sprintf(format, args...)})
}

func calleeName(e ast.Expression) string {
	switch c := e.(type) {
	case *ast.Identifier:
		return string(c.Name)
	case *ast.DotExpression:
		return string(c.Identifier.Name)
	}
	return ""
}

func literal(e ast.Expression) (string, bool) {
	switch v := e.(type) {
	case *ast.StringLiteral:
		return string(v.Value), true
	case *ast.TemplateLiteral:
		if len(v.Expressions) == 0 && v.Tag == nil && len(v.Elements) == 1 {
			return string(v.Elements[0].Parsed), true
		}
	}
	return "", false
}

func (s *fileScan) call(callee ast.Expression, args []ast.Expression, idx file.Idx) {
	name := calleeName(callee)
	line := s.line(idx)
	if forbiddenCallees[name] {
		s.find(line, "%s bypasses the contract inventory; use ledgerRpc, catalogApi or an annotated fetch", name)
		return
	}
	if name == "fetch" {
		s.fetch(line)
		return
	}
	for _, w := range s.wrappers {
		if w.Function != name || !w.appliesTo(s.name) {
			continue
		}
		if len(args) == 0 {
			s.find(line, "%s called without an operation", name)
			return
		}
		op, ok := literal(args[0])
		if !ok {
			if !s.passThrough(line) {
				s.find(line, "%s needs a string literal operation, or a `// contract: pass-through <wrapper>` note naming a wrapper declared for this file", name)
			}
			return
		}
		method := ""
		if w.Surface == "identity-rpc" {
			method = "POST"
		}
		s.out.Calls = append(s.out.Calls, Call{File: s.name, Line: line, Surface: w.Surface, Method: method, Operation: op})
		return
	}
}

// passThrough reports whether the line forwards a caller's operation from a wrapper declared for this file.
func (s *fileScan) passThrough(line int) bool {
	fn, ok := strings.CutPrefix(s.annotationAt(line), "pass-through ")
	if !ok {
		return false
	}
	for _, w := range s.wrappers {
		if w.Function == strings.TrimSpace(fn) && w.appliesTo(s.name) {
			return true
		}
	}
	return false
}

func (s *fileScan) fetch(line int) {
	note := s.annotationAt(line)
	if note == "" {
		s.find(line, "fetch without a `// contract:` note")
		return
	}
	if fn, ok := strings.CutPrefix(note, "wrapper "); ok {
		for _, w := range s.wrappers {
			if w.Function == strings.TrimSpace(fn) && w.appliesTo(s.name) {
				return
			}
		}
		s.find(line, "fetch is noted as wrapper %q, which contracts/frontend-calls.json does not declare", fn)
		return
	}
	for _, part := range strings.Split(note, ";") {
		f := strings.Fields(part)
		if len(f) != 3 || !strings.HasPrefix(f[2], "/") {
			s.find(line, "contract note %q is not `<surface> <METHOD> </path>`", strings.TrimSpace(part))
			continue
		}
		s.out.Calls = append(s.out.Calls, Call{File: s.name, Line: line, Surface: f[0], Method: f[1], Operation: f[2]})
	}
}

// binding records the CATALOG_API operation table.
func (s *fileScan) binding(b *ast.Binding) {
	id, ok := b.Target.(*ast.Identifier)
	if !ok || id.Name != "CATALOG_API" {
		return
	}
	obj, ok := b.Initializer.(*ast.ObjectLiteral)
	if !ok {
		s.find(s.line(id.Idx), "CATALOG_API must be an object literal")
		return
	}
	for _, p := range obj.Value {
		kv, ok := p.(*ast.PropertyKeyed)
		if !ok {
			s.find(s.line(id.Idx), "CATALOG_API entries must be `operationId: ['METHOD', '/path']`")
			continue
		}
		key, ok := literal(kv.Key)
		if !ok {
			if ident, isIdent := kv.Key.(*ast.Identifier); isIdent {
				key, ok = string(ident.Name), true
			}
		}
		arr, isArr := kv.Value.(*ast.ArrayLiteral)
		if !ok || !isArr || len(arr.Value) != 2 {
			s.find(s.line(kv.Key.Idx0()), "CATALOG_API entries must be `operationId: ['METHOD', '/path']`")
			continue
		}
		method, ok1 := literal(arr.Value[0])
		path, ok2 := literal(arr.Value[1])
		if !ok1 || !ok2 {
			s.find(s.line(kv.Key.Idx0()), "CATALOG_API %s must use string literals", key)
			continue
		}
		s.out.BFFTable[key] = [2]string{method, path}
	}
}

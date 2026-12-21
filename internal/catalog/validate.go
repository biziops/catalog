package catalog

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"mime"
	"net/http"
	"regexp"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

// The BFF rejects every request body its OpenAPI contract (openapi/catalog-bff.yaml) does not
// accept, before any upstream call: unknown fields, wrong types, nulls where none are allowed and
// values outside the billing constraints. Billing still enforces its own rules; this keeps the
// contract closed even when an upstream would accept more.

type apiError struct {
	status int
	msg    string
}

func (e *apiError) Error() string { return e.msg }

func fail(status int, format string, args ...any) *apiError {
	return &apiError{status: status, msg: fmt.Sprintf(format, args...)}
}

func invalid(format string, args ...any) *apiError {
	return fail(http.StatusBadRequest, format, args...)
}

var (
	serviceRefPattern    = regexp.MustCompile(`^[a-z0-9][a-z0-9._/-]{2,127}$`)
	meterCodePattern     = regexp.MustCompile(`^[a-z][a-z0-9_]{1,63}$`)
	interfacePathPattern = regexp.MustCompile(`^/[A-Za-z0-9._~{}:/-]{0,255}$`)
	httpsPattern         = regexp.MustCompile(`^https://[^\s]+$`)
	uuidPattern          = regexp.MustCompile(`^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$`)
)

const maxBody = 1 << 20

// object is a decoded JSON object whose members are read once each; leftover members are rejected.
type object map[string]json.RawMessage

// readObject requires an application/json body holding exactly one JSON object.
// When optional is set, an absent body reads as an empty object.
func readObject(r *http.Request, optional bool) (object, *apiError) {
	raw, err := io.ReadAll(io.LimitReader(r.Body, maxBody+1))
	if err != nil {
		return nil, invalid("request body unreadable")
	}
	if len(raw) > maxBody {
		return nil, fail(http.StatusRequestEntityTooLarge, "request body too large")
	}
	if optional && len(bytes.TrimSpace(raw)) == 0 {
		return object{}, nil
	}
	if media, _, err := mime.ParseMediaType(r.Header.Get("Content-Type")); err != nil || media != "application/json" {
		return nil, fail(http.StatusUnsupportedMediaType, "application/json required")
	}
	if !utf8.Valid(raw) {
		return nil, invalid("request body must be UTF-8 JSON")
	}
	dec := json.NewDecoder(bytes.NewReader(raw))
	var o object
	if err := dec.Decode(&o); err != nil || o == nil {
		return nil, invalid("request body must be a JSON object")
	}
	if _, err := dec.Token(); !errors.Is(err, io.EOF) {
		return nil, invalid("request body must hold a single JSON object")
	}
	return o, nil
}

// done rejects members that no field consumed.
func (o object) done() *apiError {
	for key := range o {
		return invalid("unknown field %q", key)
	}
	return nil
}

func (o object) take(key string) (json.RawMessage, bool) {
	v, ok := o[key]
	delete(o, key)
	return v, ok
}

func isNull(v json.RawMessage) bool { return string(bytes.TrimSpace(v)) == "null" }

// str reads a string member. present reports whether it was given (and not null when nullable).
func (o object) str(key string, required, nullable bool, check func(string) error) (value string, present bool, e *apiError) {
	v, ok := o.take(key)
	if !ok || (nullable && isNull(v)) {
		if required {
			return "", false, invalid("%s is required", key)
		}
		return "", false, nil
	}
	if err := json.Unmarshal(v, &value); err != nil || isNull(v) {
		return "", false, invalid("%s must be a string", key)
	}
	if check != nil {
		if err := check(value); err != nil {
			return "", false, invalid("%s %s", key, err.Error())
		}
	}
	return value, true, nil
}

func (o object) boolean(key string, required bool) (value, present bool, e *apiError) {
	v, ok := o.take(key)
	if !ok {
		if required {
			return false, false, invalid("%s is required", key)
		}
		return false, false, nil
	}
	if err := json.Unmarshal(v, &value); err != nil || isNull(v) {
		return false, false, invalid("%s must be a boolean", key)
	}
	return value, true, nil
}

// integer reads a JSON integer in [min, max]; null is accepted when nullable.
func (o object) integer(key string, nullable bool, min, max int64) (value *int64, e *apiError) {
	v, ok := o.take(key)
	if !ok || (nullable && isNull(v)) {
		return nil, nil
	}
	n, err := wholeNumber(v)
	if err != nil || n < min || n > max {
		return nil, invalid("%s must be an integer between %d and %d", key, min, max)
	}
	return &n, nil
}

func wholeNumber(v json.RawMessage) (int64, error) {
	var n json.Number
	dec := json.NewDecoder(bytes.NewReader(v))
	dec.UseNumber()
	if err := dec.Decode(&n); err != nil {
		return 0, err
	}
	i, err := n.Int64()
	if err != nil {
		f, ferr := n.Float64()
		if ferr != nil || f != math.Trunc(f) || f > math.MaxInt64 || f < math.MinInt64 {
			return 0, errors.New("not an integer")
		}
		i = int64(f)
	}
	return i, nil
}

func (o object) raw(key string, required bool) (json.RawMessage, *apiError) {
	v, ok := o.take(key)
	if !ok && required {
		return nil, invalid("%s is required", key)
	}
	return v, nil
}

func objects(v json.RawMessage, key string, maxItems int) ([]object, *apiError) {
	var items []json.RawMessage
	if err := json.Unmarshal(v, &items); err != nil || isNull(v) {
		return nil, invalid("%s must be an array", key)
	}
	if len(items) > maxItems {
		return nil, invalid("%s has more than %d items", key, maxItems)
	}
	out := make([]object, 0, len(items))
	for i, item := range items {
		var o object
		if err := json.Unmarshal(item, &o); err != nil || o == nil {
			return nil, invalid("%s[%d] must be an object", key, i)
		}
		out = append(out, o)
	}
	return out, nil
}

func checker(pattern *regexp.Regexp, describe string) func(string) error {
	return func(v string) error {
		if !pattern.MatchString(v) {
			return errors.New(describe)
		}
		return nil
	}
}

func length(min, max int) func(string) error {
	return func(v string) error {
		if n := utf8.RuneCountInString(v); n < min || n > max {
			return fmt.Errorf("must be %d to %d characters", min, max)
		}
		return nil
	}
}

// trimmedLength bounds the length and requires a character that is not whitespace, using the
// ECMAScript meaning of \S that the contract's pattern '\S' has for Schemathesis and browsers.
func trimmedLength(min, max int) func(string) error {
	return func(v string) error {
		if n := utf8.RuneCountInString(v); n < min || n > max || !strings.ContainsFunc(v, func(r rune) bool { return !ecmaSpace(r) }) {
			return fmt.Errorf("must be %d to %d characters and not blank", min, max)
		}
		return nil
	}
}

func ecmaSpace(r rune) bool {
	switch r {
	case '\t', '\n', '\v', '\f', '\r', ' ', '\u00a0', '\ufeff', '\u2028', '\u2029':
		return true
	}
	return unicode.Is(unicode.Zs, r)
}

func oneOf(values ...string) func(string) error {
	return func(v string) error {
		for _, allowed := range values {
			if v == allowed {
				return nil
			}
		}
		return fmt.Errorf("must be one of %s", strings.Join(values, ", "))
	}
}

func dateTime(v string) error {
	if _, err := time.Parse(time.RFC3339Nano, v); err != nil {
		return errors.New("must be an RFC 3339 date-time")
	}
	return nil
}

var idempotencyKeyPattern = regexp.MustCompile(`^[!-~]{8,100}$`)

// idempotencyKey allows visible ASCII only; billing additionally requires 8 to 100 characters, trimmed.
func idempotencyKey(v string) error {
	if !idempotencyKeyPattern.MatchString(v) {
		return errors.New("must be 8 to 100 visible ASCII characters")
	}
	return nil
}

var (
	checkServiceRef  = checker(serviceRefPattern, "must match "+serviceRefPattern.String())
	checkUUID        = checker(uuidPattern, "must be a UUID")
	checkPricingMode = oneOf("fixed", "metered", "fixed_and_metered")
)

// pathServiceRef validates the {serviceRef} path parameter.
func pathServiceRef(r *http.Request) (string, *apiError) {
	ref := r.PathValue("serviceRef")
	if err := checkServiceRef(ref); err != nil {
		return "", invalid("serviceRef %s", err.Error())
	}
	return ref, nil
}

func pathQuoteID(r *http.Request) (string, *apiError) {
	id := r.PathValue("quoteId")
	if !uuidPattern.MatchString(id) {
		return "", invalid("quoteId must be a UUID")
	}
	return id, nil
}

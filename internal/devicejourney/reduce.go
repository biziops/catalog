// Package devicejourney correlates offline observations. It neither authenticates
// producers nor establishes that Catalog owns a device preference.
package devicejourney

import (
	"regexp"
	"time"
)

type Verdict string

const (
	Unknown  Verdict = "unknown"
	Rejected Verdict = "rejected"
	Matched  Verdict = "matched"
)

type Result struct {
	Verdict Verdict
	Reason  string
}

// Expected comes from the harness, independently of the observations.
// Revision is the deployed commit. Change identifies the specific mutation.
// All other identifiers are synthetic, opaque handles.
type Expected struct {
	Scenario, Run, Revision, Owner, Other, Change string
	Start, Expires                                time.Time
}

type Step string

const (
	Save        Step = "save"
	Reload      Step = "reload"
	Persistence Step = "persistence"
	Denial      Step = "denial"
	Cleanup     Step = "cleanup"
)

// Observation describes a completed probe. Subject is the target, Actor
// the caller. Reader identifies the observation channel, not a credential.
type Observation struct {
	Scenario, Run, Revision, Subject, Actor, Change, Reader string
	At                                                      time.Time
	Step                                                    Step
	Outcome                                                 string
}

var handle = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)
var commit = regexp.MustCompile(`^[0-9a-f]{40}$`)

// Reduce expects chronological observations. Reload and the independent
// read may arrive in either order. Cleanup must follow every probe.
func Reduce(w Expected, now time.Time, observations []Observation) Result {
	ids := map[string]bool{}
	for _, id := range []string{w.Scenario, w.Run, w.Owner, w.Other, w.Change} {
		if !handle.MatchString(id) || ids[id] {
			return Result{Rejected, "invalid_handles"}
		}
		ids[id] = true
	}
	if !commit.MatchString(w.Revision) {
		return Result{Rejected, "invalid_revision"}
	}
	if w.Start.IsZero() || !w.Start.Before(w.Expires) || now.Before(w.Start) || !now.Before(w.Expires) {
		return Result{Unknown, "inactive_window"}
	}
	outcomes := map[Step]string{Save: "saved", Reload: "observed_change", Persistence: "persisted_change", Denial: "access_denied", Cleanup: "restored_baseline"}
	seen := map[Step]string{}
	last := w.Start
	for _, o := range observations {
		if o.Scenario != w.Scenario || o.Run != w.Run || o.Revision != w.Revision || o.Change != w.Change {
			return Result{Rejected, "context_mismatch"}
		}
		actor := w.Owner
		if o.Step == Denial {
			actor = w.Other
		}
		if o.Subject != w.Owner || o.Actor != actor {
			return Result{Rejected, "subject_mismatch"}
		}
		if o.At.Before(w.Start) || o.At.After(now) {
			return Result{Unknown, "outside_window"}
		}
		if o.At.Before(last) || seen[o.Step] != "" || seen[Cleanup] != "" || (o.Step != Save && seen[Save] == "") {
			return Result{Rejected, "invalid_sequence"}
		}
		outcome, ok := outcomes[o.Step]
		if !ok || !handle.MatchString(o.Reader) {
			return Result{Rejected, "invalid_probe"}
		}
		if o.Outcome == "" || o.Outcome == "unknown" {
			return Result{Unknown, "unconfirmed_probe"}
		}
		if o.Outcome != outcome {
			return Result{Rejected, "unexpected_outcome"}
		}
		seen[o.Step] = o.Reader
		last = o.At
	}
	for _, step := range []Step{Save, Reload, Persistence, Denial, Cleanup} {
		if seen[step] == "" {
			return Result{Unknown, "missing_" + string(step)}
		}
	}
	if seen[Persistence] == seen[Save] || seen[Persistence] == seen[Reload] {
		return Result{Rejected, "shared_reader"}
	}
	return Result{Matched, "correlated"}
}

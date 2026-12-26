package devicejourney

import (
	"testing"
	"time"
)

func TestReduce(t *testing.T) {
	start := time.Unix(1700000000, 0)
	base := Expected{"s1", "r9", "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "a1", "b2", "c3", start, start.Add(time.Minute)}
	// Fake adapter with separate UI and storage readers.
	fixture := func() []Observation {
		var rows []Observation
		add := func(step Step, actor, reader, outcome string) {
			rows = append(rows, Observation{base.Scenario, base.Run, base.Revision, base.Owner, actor, base.Change, reader, start.Add(time.Duration(len(rows)+1) * time.Second), step, outcome})
		}
		add(Save, "a1", "ui", "saved")
		add(Reload, "a1", "ui", "observed_change")
		add(Persistence, "a1", "store", "persisted_change")
		add(Denial, "b2", "ui", "access_denied")
		add(Cleanup, "a1", "ui", "restored_baseline")
		return rows
	}
	for _, tc := range []struct {
		name    string
		verdict Verdict
		reason  string
		edit    func(*Expected, []Observation)
	}{
		{"complete", Matched, "correlated", nil},
		{"storage_first", Matched, "correlated", func(w *Expected, o []Observation) { o[1], o[2] = o[2], o[1]; o[1].At, o[2].At = o[2].At, o[1].At }},
		{"short_revision", Rejected, "invalid_revision", func(w *Expected, o []Observation) { w.Revision = "aaaa" }},
		{"no_reader", Rejected, "invalid_probe", func(w *Expected, o []Observation) { o[2].Reader = "" }},
		{"future", Unknown, "outside_window", func(w *Expected, o []Observation) { o[4].At = w.Expires }},
		{"unknown_step", Rejected, "invalid_probe", func(w *Expected, o []Observation) { o[2].Step = "extra" }},
		{"expired", Unknown, "inactive_window", func(w *Expected, o []Observation) { w.Expires = start.Add(10 * time.Second) }},
		{"same_run_as_scenario", Rejected, "invalid_handles", func(w *Expected, o []Observation) { w.Run = w.Scenario }},
		{"raw_url", Rejected, "invalid_handles", func(w *Expected, o []Observation) { w.Scenario = "https://example.invalid" }},
		{"wrong_run", Rejected, "context_mismatch", func(w *Expected, o []Observation) { o[4].Run = "r8" }},
		{"wrong_revision", Rejected, "context_mismatch", func(w *Expected, o []Observation) { o[1].Revision = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" }},
		{"different_change", Rejected, "context_mismatch", func(w *Expected, o []Observation) { o[2].Change = "c4" }},
		{"wrong_scenario", Rejected, "context_mismatch", func(w *Expected, o []Observation) { o[0].Scenario = "s2" }},
		{"cross_subject", Rejected, "subject_mismatch", func(w *Expected, o []Observation) { o[2].Subject = "b2" }},
		{"self_denial", Rejected, "subject_mismatch", func(w *Expected, o []Observation) { o[3].Actor = "a1" }},
		{"access_granted", Rejected, "unexpected_outcome", func(w *Expected, o []Observation) { o[3].Outcome = "allowed" }},
		{"timeout", Unknown, "unconfirmed_probe", func(w *Expected, o []Observation) { o[3].Outcome = "unknown" }},
		{"shared_reader", Rejected, "shared_reader", func(w *Expected, o []Observation) { o[2].Reader = "ui" }},
		{"stale", Unknown, "outside_window", func(w *Expected, o []Observation) { o[0].At = start.Add(-time.Second) }},
		{"early_cleanup", Rejected, "invalid_sequence", func(w *Expected, o []Observation) { o[3], o[4] = o[4], o[3] }},
		{"failed_cleanup", Rejected, "unexpected_outcome", func(w *Expected, o []Observation) { o[4].Outcome = "failed" }},
		{"duplicate", Rejected, "invalid_sequence", func(w *Expected, o []Observation) { o[2] = o[1] }},
	} {
		t.Run(tc.name, func(t *testing.T) {
			w, rows := base, fixture()
			if tc.edit != nil {
				tc.edit(&w, rows)
			}
			if got := Reduce(w, start.Add(10*time.Second), rows); got != (Result{tc.verdict, tc.reason}) {
				t.Fatal(got)
			}
		})
	}
	for i := 1; i < 5; i++ {
		rows := fixture()
		step := rows[i].Step
		t.Run("missing_"+string(step), func(t *testing.T) {
			if got := Reduce(base, start.Add(10*time.Second), append(rows[:i], rows[i+1:]...)); got != (Result{Unknown, "missing_" + string(step)}) {
				t.Fatal(got)
			}
		})
	}
}

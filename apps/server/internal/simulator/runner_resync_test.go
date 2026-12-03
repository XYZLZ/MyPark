package simulator

import (
	"context"
	"errors"
	"slices"
	"sync/atomic"
	"testing"
	"time"
)

func states(pairs ...string) []SpaceState {
	out := make([]SpaceState, 0, len(pairs)/2)
	for i := 0; i+1 < len(pairs); i += 2 {
		out = append(out, SpaceState{Code: pairs[i], State: pairs[i+1]})
	}
	return out
}

// resyncRig is a runner whose API reports the given sensor states.
func resyncRig(t *testing.T, read func(context.Context) ([]SpaceState, error)) *runnerRig {
	t.Helper()
	rig := newRunnerRig(t, time.Hour, func(context.Context) ([]string, error) {
		return []string{"E001", "E022", "E030", "E040"}, nil
	})
	rig.run.d.SpaceStates = read
	rig.run.d.ResyncPause = time.Nanosecond
	return rig
}

func freed(api *fakeAPI) []string {
	var out []string
	for _, p := range api.payloads("sensor.space_changed") {
		if p["occupied"] == false {
			out = append(out, p["space_code"].(string))
		}
	}
	slices.Sort(out)
	return out
}

func TestSession_ResyncFreesStaleOccupiedSensors(t *testing.T) {
	rig := resyncRig(t, func(context.Context) ([]SpaceState, error) {
		return states("E001", "out_of_service", "E022", "occupied", "E030", "occupied", "E040", "free"), nil
	})
	if _, err := rig.run.Start(t.Context(), StartParams{Speed: 30, Scenario: ScenarioIdle, Seed: 1, StartAt: monday7}); err != nil {
		t.Fatal(err)
	}
	if _, err := rig.run.Inject(InjectParams{Cred: CredTicket, DwellMinutes: 60}); err != nil {
		t.Fatal(err)
	}
	eventually(t, "the car's first event", func() bool { return len(rig.api.payloads("podium.vehicle_detected")) > 0 })
	if got := freed(rig.api); !slices.Equal(got, []string{"E022", "E030"}) {
		t.Fatalf("freed sensors = %v, want [E022 E030]", got)
	}
	calls := rig.api.snapshot()
	firstCar := slices.IndexFunc(calls, func(c apiCall) bool { return c.Type == "podium.vehicle_detected" })
	for i, c := range calls {
		if c.Type == "sensor.space_changed" && c.Payload["occupied"] == false && i > firstCar {
			t.Errorf("resync event %v after the first car event", c.Payload)
		}
	}
}

func TestSession_ResyncSkipsSpacesHeldByTheSession(t *testing.T) {
	var report atomic.Bool
	rig := resyncRig(t, func(context.Context) ([]SpaceState, error) {
		if !report.Load() {
			return nil, nil
		}
		return states("E022", "occupied", "E030", "occupied", "E040", "occupied"), nil
	})
	if _, err := rig.run.Start(t.Context(), StartParams{Speed: 30, Scenario: ScenarioIdle, Seed: 1, StartAt: monday7}); err != nil {
		t.Fatal(err)
	}
	if _, err := rig.run.Inject(InjectParams{Cred: CredTicket, TicketCode: "ABCDEFGH23456789"}); err != nil {
		t.Fatal(err)
	}
	eventually(t, "the inside car's sensor", func() bool { return len(rig.api.payloads("sensor.space_changed")) == 1 })
	held, _ := rig.api.payloads("sensor.space_changed")[0]["space_code"].(string)

	report.Store(true)
	rig.run.current().resyncSensors(t.Context())

	var want []string
	for _, c := range []string{"E022", "E030", "E040"} {
		if c != held {
			want = append(want, c)
		}
	}
	if got := freed(rig.api); !slices.Equal(got, want) {
		t.Errorf("freed sensors = %v, want %v (the car holds %s)", got, want, held)
	}
}

func TestSession_ResyncReadFailureStillStartsTheSession(t *testing.T) {
	rig := resyncRig(t, func(context.Context) ([]SpaceState, error) { return nil, errors.New("api down") })
	if _, err := rig.run.Start(t.Context(), StartParams{Speed: 30, Scenario: ScenarioIdle, Seed: 1, StartAt: monday7}); err != nil {
		t.Fatal(err)
	}
	if _, err := rig.run.Inject(InjectParams{Cred: CredTicket, DwellMinutes: 60}); err != nil {
		t.Fatal(err)
	}
	eventually(t, "the car's first event", func() bool { return len(rig.api.payloads("podium.vehicle_detected")) > 0 })
	if got := freed(rig.api); len(got) != 0 {
		t.Errorf("freed sensors = %v, want none after a failed read", got)
	}
	if !rig.run.Status().Running {
		t.Error("the session is not running")
	}
}

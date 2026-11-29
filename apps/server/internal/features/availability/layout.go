package availability

import (
	"bytes"
	"encoding/json"
	"errors"
)

// SpaceState is one space of a full spaces frame: its code and state, plus
// the place the map draws it (kind, level and block codes). No device or stay
// data (M2C-7). Reserved is true while a confirmed reservation assigned to the
// space has its hold window open; it can be true on an occupied space.
type SpaceState struct {
	Code     string `json:"code"`
	State    string `json:"state"`
	Kind     string `json:"kind"`
	Level    string `json:"level"`
	Block    string `json:"block"`
	Reserved bool   `json:"reserved"`
}

// SpaceDelta is one space of a delta frame: the code and its new state.
type SpaceDelta struct {
	Code  string `json:"code"`
	State string `json:"state"`
}

// BlockRef names a block of a level.
type BlockRef struct {
	Code string `json:"code"`
	Name string `json:"name"`
}

// LevelRef names a level and lists its blocks.
type LevelRef struct {
	Code   string     `json:"code"`
	Name   string     `json:"name"`
	Blocks []BlockRef `json:"blocks"`
}

// Layout is the full spaces snapshot: the live levels with their blocks, and
// the live spaces ordered by level, block and code.
type Layout struct {
	Levels []LevelRef   `json:"levels"`
	Spaces []SpaceState `json:"spaces"`
}

// SpacesMsg is the payload of an SSE spaces event: a full frame (Layout set)
// or a delta frame (Deltas set).
type SpacesMsg struct {
	Layout *Layout
	Deltas []SpaceDelta
}

// Full reports whether the message is a full frame.
func (m SpacesMsg) Full() bool { return m.Layout != nil }

// MarshalJSON writes {"full":true,"levels":[...],"spaces":[...]} for a full
// frame and {"full":false,"spaces":[...]} for a delta frame. Empty lists
// encode as [], never null.
func (m SpacesMsg) MarshalJSON() ([]byte, error) {
	if m.Layout != nil {
		levels, spaces := m.Layout.Levels, m.Layout.Spaces
		if levels == nil {
			levels = []LevelRef{}
		}
		if spaces == nil {
			spaces = []SpaceState{}
		}
		return json.Marshal(struct {
			Full   bool         `json:"full"`
			Levels []LevelRef   `json:"levels"`
			Spaces []SpaceState `json:"spaces"`
		}{true, levels, spaces})
	}
	deltas := m.Deltas
	if deltas == nil {
		deltas = []SpaceDelta{}
	}
	return json.Marshal(struct {
		Full   bool         `json:"full"`
		Spaces []SpaceDelta `json:"spaces"`
	}{false, deltas})
}

// UnmarshalJSON is the inverse of MarshalJSON, for tests and clients in Go.
func (m *SpacesMsg) UnmarshalJSON(b []byte) error {
	var head struct {
		Full *bool `json:"full"`
	}
	if err := json.Unmarshal(b, &head); err != nil {
		return err
	}
	if head.Full == nil {
		return errors.New("availability: spaces frame without full")
	}
	dec := json.NewDecoder(bytes.NewReader(b))
	dec.DisallowUnknownFields()
	if *head.Full {
		var f struct {
			Full bool `json:"full"`
			Layout
		}
		if err := dec.Decode(&f); err != nil {
			return err
		}
		*m = SpacesMsg{Layout: &f.Layout}
		return nil
	}
	var f struct {
		Full   bool         `json:"full"`
		Spaces []SpaceDelta `json:"spaces"`
	}
	if err := dec.Decode(&f); err != nil {
		return err
	}
	*m = SpacesMsg{Deltas: f.Spaces}
	return nil
}

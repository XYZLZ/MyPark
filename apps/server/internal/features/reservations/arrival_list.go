package reservations

import (
	"context"
	"net/http"
	"net/url"
	"time"

	"github.com/google/uuid"

	"github.com/XYZLZ/MyPark/apps/server/internal/domain/authz"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/admin"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/keyset"
	"github.com/XYZLZ/MyPark/apps/server/internal/transport/http/httpx"
	"github.com/XYZLZ/MyPark/apps/server/internal/transport/http/response"
)

// NamedRef is a user as the arrival exception shows them.
type NamedRef struct {
	ID   uuid.UUID `json:"id"`
	Name string    `json:"name"`
}

// ReopenedWindow is the hold window an arrival exception gave back.
type ReopenedWindow struct {
	Start time.Time `json:"start"`
	End   time.Time `json:"end"`
}

// ArrivalExceptionView is one excused late arrival, as the list and the
// reservation detail show it. RowID is the keyset position only.
type ArrivalExceptionView struct {
	ID                uuid.UUID      `json:"id"`
	CreatedAt         time.Time      `json:"created_at"`
	ReservationID     uuid.UUID      `json:"reservation_id"`
	ArrivalAt         time.Time      `json:"arrival_at"`
	PlateDisplay      string         `json:"plate_display"`
	DriverName        string         `json:"driver_name"`
	Reason            string         `json:"reason"`
	ReopenMinutes     int            `json:"reopen_minutes"`
	ReopenedWindow    ReopenedWindow `json:"reopened_window"`
	PreviousStatus    Status         `json:"previous_status"`
	CreatedBy         NamedRef       `json:"created_by"`
	ReservationStatus Status         `json:"reservation_status"`
	RowID             int64          `json:"-"`
}

// ArrivalExceptionFilter selects one page of the exceptions list. From is the
// inclusive and To the exclusive bound of created_at, both UTC instants of
// lot-local midnights. After is the keyset position.
type ArrivalExceptionFilter struct {
	From, To *time.Time
	After    *ArrivalCursor
	Limit    int
}

// ArrivalCursor is the keyset position after the last row of a page.
type ArrivalCursor struct {
	CreatedAt time.Time
	RowID     int64
}

// ArrivalExceptionQuery is what the repo runs; Limit includes the extra row
// that tells whether there is a next page.
type ArrivalExceptionQuery struct {
	From, To *time.Time
	After    *ArrivalCursor
	Limit    int
}

// reopenableUntil is D8: arrival_at + 2h while an arrival exception would still
// pass D1's status, timing and no-exception rules at now, else nil. The
// driver's account is checked only on POST.
func reopenableUntil(row AdminReservationDetailRow, hasException bool, now time.Time) *time.Time {
	if hasException {
		return nil
	}
	switch {
	case row.Status == StatusExpiredNoShow:
	case row.Status == StatusConfirmed && !row.WindowEnd.After(now):
	default:
		return nil
	}
	limit := row.ArrivalAt.Add(reopenMaxDelay)
	if now.After(limit) {
		return nil
	}
	return &limit
}

// ListArrivalExceptions returns one page of the lot's arrival exceptions,
// newest first, and the cursor of the next page ("" on the last one).
func (s *Service) ListArrivalExceptions(ctx context.Context, p authz.Principal, lotID int64, f ArrivalExceptionFilter) ([]ArrivalExceptionView, string, error) {
	if err := admin.Require(p); err != nil {
		return nil, "", err
	}
	if f.Limit < 1 || f.Limit > keyset.AdminMaxLimit {
		return nil, "", keyset.FieldError("limit", "numeric", "")
	}
	rows, err := s.repo.ListArrivalExceptions(ctx, lotID, ArrivalExceptionQuery{
		From: f.From, To: f.To, After: f.After, Limit: f.Limit + 1,
	})
	if err != nil {
		return nil, "", err
	}
	next := ""
	if len(rows) > f.Limit {
		rows = rows[:f.Limit]
		last := rows[f.Limit-1]
		next = keyset.EncodeID(last.CreatedAt, last.RowID)
	}
	return rows, next, nil
}

// arrivalFilter reads and validates the exceptions list query. from and to are
// lot-local dates, inclusive: To becomes the midnight after the day.
func arrivalFilter(v url.Values, loc *time.Location) (ArrivalExceptionFilter, error) {
	var f ArrivalExceptionFilter
	limit, err := keyset.ParseAdminLimit(v.Get("limit"))
	if err != nil {
		return f, err
	}
	f.Limit = limit
	if f.From, err = parseDay("from", v.Get("from"), loc); err != nil {
		return f, err
	}
	to, err := parseDay("to", v.Get("to"), loc)
	if err != nil {
		return f, err
	}
	if to != nil {
		if f.From != nil && to.Before(*f.From) {
			return f, keyset.FieldError("to", "after", "from")
		}
		day := to.In(loc).AddDate(0, 0, 1).UTC()
		f.To = &day
	}
	if c := v.Get("cursor"); c != "" {
		at, id, err := keyset.DecodeIDField(c)
		if err != nil {
			return f, err
		}
		f.After = &ArrivalCursor{CreatedAt: at, RowID: id}
	}
	return f, nil
}

func (h *AdminHandler) listArrivalExceptions(w http.ResponseWriter, r *http.Request) {
	p, ok := h.principal(w, r)
	if !ok {
		return
	}
	lot, err := h.pilot(r.Context())
	var f ArrivalExceptionFilter
	if err == nil {
		f, err = arrivalFilter(r.URL.Query(), lot.Timezone)
	}
	var rows []ArrivalExceptionView
	var next string
	if err == nil {
		rows, next, err = h.svc.ListArrivalExceptions(r.Context(), p, lot.ID, f)
	}
	if err != nil {
		httpx.WriteError(w, r, h.log, err)
		return
	}
	page := response.Page{Limit: f.Limit}
	if next != "" {
		page.NextCursor = &next
	}
	response.List(w, r, rows, page)
}

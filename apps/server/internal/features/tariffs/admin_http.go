package tariffs

import (
	"log/slog"
	"net/http"
	"time"

	"github.com/XYZLZ/MyPark/apps/server/internal/domain/apperr"
	"github.com/XYZLZ/MyPark/apps/server/internal/domain/authz"
	"github.com/XYZLZ/MyPark/apps/server/internal/domain/errcodes"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/keyset"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/ratelimit"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/validation"
	"github.com/XYZLZ/MyPark/apps/server/internal/transport/http/httpx"
	"github.com/XYZLZ/MyPark/apps/server/internal/transport/http/response"
	"github.com/XYZLZ/MyPark/apps/server/internal/transport/http/router"
)

// AdminHandler serves the admin tariff and policy endpoints.
type AdminHandler struct {
	svc *Admin
	log *slog.Logger
}

// NewAdminHandler returns an AdminHandler.
func NewAdminHandler(svc *Admin, log *slog.Logger) *AdminHandler {
	return &AdminHandler{svc: svc, log: log}
}

// Register adds the admin tariff and policy routes to r.
func (h *AdminHandler) Register(r *router.Router) {
	write := router.Policy{Roles: router.AdminOnly, Limit: &ratelimit.AdminWriteUser}
	r.Handle("GET /v1/admin/tariffs", router.Policy{Roles: router.AdminOnly}, h.listTariffs)
	r.Handle("POST /v1/admin/tariffs", write, h.createTariff)
	r.Handle("GET /v1/admin/policies", router.Policy{Roles: router.AdminOnly}, h.listPolicies)
	r.Handle("POST /v1/admin/policies", write, h.createPolicy)
}

// createTariffRequest is the POST body. Every value is a pointer so that an
// absent field is "required", not a silent zero.
type createTariffRequest struct {
	FirstHourCents         *int64     `json:"first_hour_cents"`
	AdditionalHourCents    *int64     `json:"additional_hour_cents"`
	DailyCapCents          *int64     `json:"daily_cap_cents"`
	LostTicketCents        *int64     `json:"lost_ticket_cents"`
	ReservationFeeCents    *int64     `json:"reservation_fee_cents"`
	ExitGraceMinutes       *int64     `json:"exit_grace_minutes"`
	PostPaymentExitMinutes *int64     `json:"post_payment_exit_minutes"`
	EffectiveFrom          *time.Time `json:"effective_from"`
	Reason                 string     `json:"reason"`
}

// createPolicyRequest is the policy POST body.
type createPolicyRequest struct {
	MaxReservablePct     *int       `json:"max_reservable_pct"`
	BookingHorizonDays   *int       `json:"booking_horizon_days"`
	ArrivalGraceMin      *int       `json:"arrival_grace_min"`
	EarlyArrivalMin      *int       `json:"early_arrival_min"`
	PaymentTimeoutMin    *int       `json:"payment_timeout_min"`
	MaxActivePerUser     *int       `json:"max_active_per_user"`
	SlotMin              *int       `json:"slot_min"`
	NoShowBlockThreshold *int       `json:"noshow_block_threshold"`
	NoShowWindowDays     *int       `json:"noshow_window_days"`
	NoShowBlockDays      *int       `json:"noshow_block_days"`
	EffectiveFrom        *time.Time `json:"effective_from"`
	Reason               string     `json:"reason"`
}

// required collects the "required" field errors of absent values.
type required struct{ missing []validation.FieldError }

// take returns *p, or the zero value and a "required" error when p is nil.
func take[T any](c *required, name string, p *T) T {
	if p == nil {
		c.missing = append(c.missing, validation.FieldError{Field: name, Rule: "required"})
		var zero T
		return zero
	}
	return *p
}

func (c *required) err() error {
	if len(c.missing) == 0 {
		return nil
	}
	return httpx.InvalidFields(c.missing...)
}

func (h *AdminHandler) principal(w http.ResponseWriter, r *http.Request) (authz.Principal, bool) {
	p, ok := authz.PrincipalFrom(r.Context())
	if !ok {
		httpx.WriteError(w, r, h.log, apperr.Unauthenticated(errcodes.AuthUnauthenticated))
	}
	return p, ok
}

func pageOf(limit int, next string) response.Page {
	page := response.Page{Limit: limit}
	if next != "" {
		page.NextCursor = &next
	}
	return page
}

func (h *AdminHandler) listTariffs(w http.ResponseWriter, r *http.Request) {
	p, ok := h.principal(w, r)
	if !ok {
		return
	}
	q := r.URL.Query()
	limit, err := keyset.ParseAdminLimit(q.Get("limit"))
	if err != nil {
		httpx.WriteError(w, r, h.log, err)
		return
	}
	rows, next, err := h.svc.ListTariffs(r.Context(), p, q.Get("cursor"), limit)
	if err != nil {
		httpx.WriteError(w, r, h.log, err)
		return
	}
	response.List(w, r, rows, pageOf(limit, next))
}

func (h *AdminHandler) listPolicies(w http.ResponseWriter, r *http.Request) {
	p, ok := h.principal(w, r)
	if !ok {
		return
	}
	q := r.URL.Query()
	limit, err := keyset.ParseAdminLimit(q.Get("limit"))
	if err != nil {
		httpx.WriteError(w, r, h.log, err)
		return
	}
	rows, next, err := h.svc.ListPolicies(r.Context(), p, q.Get("cursor"), limit)
	if err != nil {
		httpx.WriteError(w, r, h.log, err)
		return
	}
	response.List(w, r, rows, pageOf(limit, next))
}

func (h *AdminHandler) createTariff(w http.ResponseWriter, r *http.Request) {
	p, ok := h.principal(w, r)
	if !ok {
		return
	}
	req, err := httpx.DecodeJSONStrict[createTariffRequest](r)
	if err != nil {
		httpx.WriteError(w, r, h.log, err)
		return
	}
	var c required
	in := TariffInput{EffectiveFrom: req.EffectiveFrom, Reason: req.Reason, Values: Tariff{
		FirstHour:       take(&c, "first_hour_cents", req.FirstHourCents),
		AdditionalHour:  take(&c, "additional_hour_cents", req.AdditionalHourCents),
		DailyCap:        take(&c, "daily_cap_cents", req.DailyCapCents),
		LostTicket:      take(&c, "lost_ticket_cents", req.LostTicketCents),
		ReservationFee:  take(&c, "reservation_fee_cents", req.ReservationFeeCents),
		ExitGrace:       clampMinutes(take(&c, "exit_grace_minutes", req.ExitGraceMinutes)),
		PostPaymentExit: clampMinutes(take(&c, "post_payment_exit_minutes", req.PostPaymentExitMinutes)),
	}}
	if err := c.err(); err != nil {
		httpx.WriteError(w, r, h.log, err)
		return
	}
	out, err := h.svc.CreateTariff(r.Context(), p, in)
	if err != nil {
		httpx.WriteError(w, r, h.log, err)
		return
	}
	response.OK(w, r, http.StatusCreated, out)
}

func (h *AdminHandler) createPolicy(w http.ResponseWriter, r *http.Request) {
	p, ok := h.principal(w, r)
	if !ok {
		return
	}
	req, err := httpx.DecodeJSONStrict[createPolicyRequest](r)
	if err != nil {
		httpx.WriteError(w, r, h.log, err)
		return
	}
	var c required
	in := PolicyInput{EffectiveFrom: req.EffectiveFrom, Reason: req.Reason, Values: PolicyValues{
		MaxReservablePct:   take(&c, "max_reservable_pct", req.MaxReservablePct),
		BookingHorizonDays: take(&c, "booking_horizon_days", req.BookingHorizonDays),
		ArrivalGraceMin:    take(&c, "arrival_grace_min", req.ArrivalGraceMin),
		EarlyArrivalMin:    take(&c, "early_arrival_min", req.EarlyArrivalMin),
		PaymentTimeoutMin:  take(&c, "payment_timeout_min", req.PaymentTimeoutMin),
		MaxActivePerUser:   take(&c, "max_active_per_user", req.MaxActivePerUser),
		SlotMin:            take(&c, "slot_min", req.SlotMin),
		NoShowThreshold:    take(&c, "noshow_block_threshold", req.NoShowBlockThreshold),
		NoShowWindowDays:   take(&c, "noshow_window_days", req.NoShowWindowDays),
		NoShowBlockDays:    take(&c, "noshow_block_days", req.NoShowBlockDays),
	}}
	if err := c.err(); err != nil {
		httpx.WriteError(w, r, h.log, err)
		return
	}
	out, err := h.svc.CreatePolicy(r.Context(), p, in)
	if err != nil {
		httpx.WriteError(w, r, h.log, err)
		return
	}
	response.OK(w, r, http.StatusCreated, out)
}

// clampMinutes converts a minute count to a Duration without overflowing: an
// absurd value stays far above the bound, so CheckTariff still rejects it.
func clampMinutes(m int64) time.Duration {
	const limit = 1 << 20
	return time.Duration(max(-limit, min(m, limit))) * time.Minute
}

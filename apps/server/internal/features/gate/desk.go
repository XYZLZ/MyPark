package gate

import (
	"context"
	"strings"
	"time"

	"github.com/XYZLZ/MyPark/apps/server/internal/domain/apperr"
	"github.com/XYZLZ/MyPark/apps/server/internal/domain/authz"
	"github.com/XYZLZ/MyPark/apps/server/internal/domain/errcodes"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/admin"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/audit"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/notifications"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/vehicles"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/validation"
)

// The desk delivery choices and the default email locale.
const (
	DeliveryEmail = "email"
	DeliveryPrint = "print"

	deskDefaultLocale = "es-DO"
)

// lotZone is the lot's civil time (America/Santo_Domingo, no DST): the email
// shows the entry time the way a clock in the city does.
var lotZone = time.FixedZone("America/Santo_Domingo", -4*60*60)

// DeskAdmitInput is a walk-in admitted at the desk. Email is read only when
// Delivery is "email"; with "print" it is dropped before anything is written.
type DeskAdmitInput struct {
	Plate, Email, Locale string
	Delivery             string // "email" | "print"
	Reason               string
}

// DeskAdmitResult is the admit answer. TicketCode is returned this once and
// never stored or logged: only its hash is kept.
type DeskAdmitResult struct {
	Stay       AdminStayDetail `json:"stay"`
	TicketCode string          `json:"ticket_code"`
}

// deskEmail is the delivery fields that need a validator rule.
type deskEmail struct {
	Email string `json:"email" validate:"required,email,max=254"`
}

func deskFields(fields ...validation.FieldError) error {
	return apperr.Invalid(errcodes.ValidationFailed).WithDetails(map[string]any{"fields": fields})
}

// ParseDesk validates the input in the documented order (reason, plate,
// delivery, email, locale) and returns the normalized plate display, email and
// locale. It runs before any transaction.
func ParseDesk(in DeskAdmitInput) (plate, email, locale, reason string, err error) {
	if reason, err = admin.ParseReason(in.Reason); err != nil {
		return "", "", "", "", err
	}
	if _, plate, err = vehicles.NormalizePlate(in.Plate); err != nil {
		return "", "", "", "", err
	}
	switch in.Delivery {
	case DeliveryEmail, DeliveryPrint:
	default:
		return "", "", "", "", deskFields(validation.FieldError{Field: "delivery", Rule: "oneof", Param: "email print"})
	}
	if in.Delivery == DeliveryEmail {
		email = strings.ToLower(strings.TrimSpace(in.Email))
		if verr := validation.New().Struct(deskEmail{Email: email}); verr != nil {
			if fe, ok := verr.(*validation.Error); ok {
				return "", "", "", "", deskFields(fe.Fields...)
			}
			return "", "", "", "", verr
		}
	}
	switch locale = in.Locale; locale {
	case "":
		locale = deskDefaultLocale
	case "es-DO", "en":
	default:
		return "", "", "", "", deskFields(validation.FieldError{Field: "locale", Rule: "oneof", Param: "es-DO en"})
	}
	return plate, email, locale, reason, nil
}

// AdmitAtDesk admits a walk-in with a ticket that is already inside (U-16).
// It takes the dispenser's path: the tariff in force, then the lot_occupancy
// row FOR UPDATE and the same refusal rule (pending entries and reservation
// holds count), so the desk and a dispenser cannot sell the same last space.
// The stay is inserted active with the entry time now, the occupancy goes up
// by one and clients are told after commit through the NOTIFY the bump
// publishes (D9). The code is returned once; the email of the walk-in lives
// only in the outbox payload.
func (a *Admin) AdmitAtDesk(ctx context.Context, p authz.Principal, lotID int64, in DeskAdmitInput) (DeskAdmitResult, error) {
	if err := admin.Require(p); err != nil {
		return DeskAdmitResult{}, err
	}
	plate, email, locale, reason, err := ParseDesk(in)
	if err != nil {
		return DeskAdmitResult{}, err
	}
	code, err := NewTicketCode(a.svc.rand)
	if err != nil {
		return DeskAdmitResult{}, err
	}
	var out DeskAdmitResult
	err = a.tx.InTx(ctx, func(ctx context.Context) error {
		if err := admin.SetTxLimits(ctx); err != nil {
			return err
		}
		now := a.clk.Now()
		tariffID, err := a.svc.tariffAt(ctx, lotID, now)
		if err != nil {
			return err
		}
		lot, err := a.svc.repo.LockLotOccupancy(ctx, lotID)
		if err != nil {
			return err
		}
		refusal, err := a.svc.refusal(ctx, lotID, lot, now)
		if err != nil {
			return err
		}
		if refusal != "" {
			return apperr.Conflict(refusal)
		}
		stayID, err := a.svc.repo.InsertStay(ctx, NewStay{
			LotID: lotID, TicketCodeHash: HashTicketCode(code), TariffVersionID: tariffID, AcceptedAt: now,
			Status: StatusActive, EnteredAt: now, IssuedChannel: ChannelDesk, IssuedBy: p.UserID, PlateDisplay: plate,
		})
		if err != nil {
			return err
		}
		version, err := a.svc.repo.BumpOccupancy(ctx, lotID, 1, now)
		if err != nil {
			return err
		}
		if err := a.svc.repo.NotifyLotChanged(ctx, lotID, version); err != nil {
			return err
		}
		if err := a.record(ctx, p, audit.StayDeskAdmitted, stayID, reason, nil,
			map[string]any{"channel": ChannelDesk, "delivery": in.Delivery}); err != nil {
			return err
		}
		if in.Delivery == DeliveryEmail {
			if err := a.notify.Enqueue(ctx, notifications.Email{
				Template: notifications.TplDeskTicket, Locale: locale, To: email,
				Data: map[string]string{
					"code": GroupCode(code), "plate_display": plate, "entered_at": now.In(lotZone).Format("2006-01-02 15:04"),
				},
				DedupeKey: string(notifications.TplDeskTicket) + ":" + stayID.String(),
			}); err != nil {
				return err
			}
		}
		detail, err := a.detail(ctx, lotID, stayID, now)
		out = DeskAdmitResult{Stay: detail, TicketCode: code}
		return err
	})
	return out, err
}

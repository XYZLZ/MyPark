package notifications

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/url"
	"regexp"
	"strings"
	"time"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/clock"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/database/dbgen"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/email"
)

// Dispatch tuning (spec 11.3).
const (
	// batchSize is how many messages one Tick delivers at most. Each is
	// claimed on its own, right before its send, so its lease starts when the
	// send starts.
	batchSize = 10
	// leaseTTL must stay above the SMTP exchange timeout (30 s) with margin.
	leaseTTL    = time.Minute
	maxAttempts = 8

	backoffBase = 5 * time.Second
	backoffMax  = 15 * time.Minute
	// maxErrorLen caps outbox_messages.last_error.
	maxErrorLen = 500
)

// Backoff returns the delay before retrying a message that has failed
// attempts times: min(5s * 2^attempts, 15m).
func Backoff(attempts int) time.Duration {
	if attempts >= 20 { // 5s * 2^20 is far past the cap; avoids shift overflow
		return backoffMax
	}
	return min(backoffBase<<max(attempts, 0), backoffMax)
}

// Dispatcher delivers outbox messages: claim a batch in a short transaction,
// send outside any transaction, then record the outcome. Delivery is
// at-least-once (OC-24): a worker that crashes after the SMTP acknowledgement
// but before the update leaves a lease that expires and the message is sent
// again, with the same Message-ID.
type Dispatcher struct {
	pool  *pgxpool.Pool
	send  email.Sender
	clock clock.Clock
	from  string
	log   *slog.Logger
	// qrAttached is set when the sender cannot embed inline images (Brevo):
	// the confirmed email then names the qr.png attachment instead of a
	// cid: image.
	qrAttached bool
	// webPublicURL is the web origin of the map links; empty means no link.
	webPublicURL string
}

// NewDispatcher returns a Dispatcher that sends from the address from.
// webPublicURL is the origin of the web app (WEB_PUBLIC_URL) for the "view on
// the map" link; empty renders no link.
func NewDispatcher(pool *pgxpool.Pool, s email.Sender, c clock.Clock, from string, log *slog.Logger, webPublicURL string) *Dispatcher {
	a, ok := s.(email.InlineAsAttachments)
	return &Dispatcher{pool: pool, send: s, clock: c, from: from, log: log, qrAttached: ok && a.InlineAsAttachments(), webPublicURL: webPublicURL}
}

// Tick claims up to one batch of due messages and delivers them. It returns
// how many were sent. A message that fails is rescheduled with backoff, or
// marked dead after the 8th attempt; that is not an error of Tick. When ctx
// is canceled the in-flight message keeps its lease and is retried later.
func (d *Dispatcher) Tick(ctx context.Context) (sent int, err error) {
	for range batchSize {
		now := d.clock.Now()
		rows, err := dbgen.New(d.pool).ClaimOutboxBatch(ctx, dbgen.ClaimOutboxBatchParams{
			Now:        pgtype.Timestamptz{Time: now, Valid: true},
			LeaseUntil: pgtype.Timestamptz{Time: now.Add(leaseTTL), Valid: true},
			Batch:      1,
		})
		if err != nil {
			return sent, fmt.Errorf("notifications: claim outbox: %w", err)
		}
		if len(rows) == 0 {
			return sent, nil
		}
		ok, err := d.deliver(ctx, rows[0])
		if err != nil {
			return sent, err
		}
		if ok {
			sent++
		}
	}
	return sent, nil
}

// deliver sends one claimed message and records the outcome. It returns
// (false, nil) when the send failed and was rescheduled or buried.
func (d *Dispatcher) deliver(ctx context.Context, row dbgen.ClaimOutboxBatchRow) (bool, error) {
	q := dbgen.New(d.pool)
	sendErr := d.sendRow(ctx, row)
	if ctx.Err() != nil {
		// Shutting down: leave the lease in place instead of burning an attempt.
		return false, nil
	}
	if sendErr == nil {
		n, err := q.MarkOutboxSent(ctx, dbgen.MarkOutboxSentParams{
			ID: row.ID, Attempts: row.Attempts, Now: pgtype.Timestamptz{Time: d.clock.Now(), Valid: true},
		})
		if err != nil {
			return false, fmt.Errorf("notifications: mark sent: %w", err)
		}
		if n == 0 {
			d.lostLease(row)
			return false, nil
		}
		d.log.Info("outbox message sent", "id", row.ID, "template", row.Template, "attempts", row.Attempts)
		return true, nil
	}

	reason := truncate(redact(sendErr.Error()), maxErrorLen)
	attrs := []any{"id", row.ID, "template", row.Template, "attempts", row.Attempts, "error", reason}
	last := pgtype.Text{String: reason, Valid: true}
	if row.Attempts >= maxAttempts {
		d.log.Error("outbox message dead", attrs...)
		n, err := q.MarkOutboxDead(ctx, dbgen.MarkOutboxDeadParams{ID: row.ID, Attempts: row.Attempts, LastError: last})
		if err != nil {
			return false, fmt.Errorf("notifications: mark dead: %w", err)
		}
		if n == 0 {
			d.lostLease(row)
		}
		return false, nil
	}
	d.log.Warn("outbox message failed, will retry", attrs...)
	n, err := q.MarkOutboxRetry(ctx, dbgen.MarkOutboxRetryParams{
		ID:          row.ID,
		Attempts:    row.Attempts,
		LastError:   last,
		AvailableAt: pgtype.Timestamptz{Time: d.clock.Now().Add(Backoff(int(row.Attempts))), Valid: true},
	})
	if err != nil {
		return false, fmt.Errorf("notifications: mark retry: %w", err)
	}
	if n == 0 {
		d.lostLease(row)
	}
	return false, nil
}

// lostLease logs a finish that matched no row: the lease expired and another
// claim owns the message now, so this outcome is dropped untouched.
func (d *Dispatcher) lostLease(row dbgen.ClaimOutboxBatchRow) {
	d.log.Warn("outbox lease lost, outcome discarded", "id", row.ID, "template", row.Template, "attempts", row.Attempts)
}

func (d *Dispatcher) sendRow(ctx context.Context, row dbgen.ClaimOutboxBatchRow) error {
	var data map[string]string
	if err := json.Unmarshal(row.Payload, &data); err != nil {
		return errors.New("outbox payload is not a string map")
	}
	// qr_attached is set here only; a payload never chooses the wording.
	delete(data, "qr_attached")
	if d.qrAttached && carriesQR(Template(row.Template)) && data != nil {
		data["qr_attached"] = "true"
	}
	// place_map_url is stored, admin-validated data; drop anything that is not
	// an https URL so the text part can never print another scheme.
	if v, ok := data["place_map_url"]; ok && !isHTTPSURL(v) {
		delete(data, "place_map_url")
	}
	// map_url is built here only (preflight F4): a payload never supplies a link.
	delete(data, "map_url")
	if link := mapURL(d.webPublicURL, row.Locale, data); link != "" {
		data["map_url"] = link
	}
	subject, text, html, err := Render(Template(row.Template), row.Locale, data)
	if err != nil {
		return err
	}
	msg := email.Message{
		From: d.from, To: row.ToAddress, Subject: subject, Text: text, HTML: html,
		MessageID: email.MessageID(row.DedupeKey),
	}
	if carriesQR(Template(row.Template)) {
		// The QR is generated at send time from the token, which the outbox
		// drops once the message is sent. Its errors are fixed strings: the
		// token is a credential and last_error is stored and logged.
		png, err := QRImage(data["qr_token"])
		if err != nil {
			return errors.New("outbox qr image unavailable")
		}
		msg.Inline = []email.Inline{{ContentID: "qr", ContentType: "image/png", Data: png}}
	}
	return d.send.Send(ctx, msg)
}

// addressLike matches email addresses so SMTP replies that echo the
// recipient never reach the database or the logs.
var addressLike = regexp.MustCompile(`[^\s<>"']+@[^\s<>"']+`)

func redact(s string) string { return addressLike.ReplaceAllString(s, "[address]") }

// truncate cuts s to at most n bytes on a rune boundary.
func truncate(s string, n int) string {
	if len(s) <= n {
		return s
	}
	for n > 0 && !isRuneStart(s[n]) {
		n--
	}
	return s[:n]
}

func isRuneStart(b byte) bool { return b&0xC0 != 0x80 }

// mapURL builds the "view on the map" link of an email that names a space:
// <origin>/<locale>?level=<level_code>&space=<space_code>#lot-map. It returns
// "" when the origin (from configuration, never from a payload) is empty or
// the data lacks space_code or level_code. The locale is the validated users
// locale; the codes are query-encoded.
func mapURL(origin, locale string, data map[string]string) string {
	space, level := data["space_code"], data["level_code"]
	if origin == "" || space == "" || level == "" {
		return ""
	}
	q := url.Values{"level": {level}, "space": {space}}
	return strings.TrimRight(origin, "/") + "/" + url.PathEscape(locale) + "?" + q.Encode() + "#lot-map"
}

// carriesQR reports whether the template embeds the QR image built from
// qr_token (the reservation confirmation and the overflow pass).
func carriesQR(t Template) bool { return t == TplReservationConfirmed || t == TplOverflowPass }

// isHTTPSURL reports whether s parses as an absolute https URL with a host.
func isHTTPSURL(s string) bool {
	u, err := url.Parse(s)
	return err == nil && u.Scheme == "https" && u.Host != "" && !strings.ContainsAny(s, " \t\r\n<>\"'")
}

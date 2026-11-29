package notifications_test

import (
	"strings"
	"testing"
	"time"

	"github.com/XYZLZ/MyPark/apps/server/internal/features/notifications"
)

var allTemplates = []notifications.Template{
	notifications.TplVerifyEmail, notifications.TplPasswordReset, notifications.TplPasswordChanged,
	notifications.TplAccountExists, notifications.TplAdminInvite,
	notifications.TplReservationReopened, notifications.TplDeskTicket, notifications.TplOverflowPass, notifications.TplAttendantInvite,
}

const brandLine = "MyPark · Banreservas Zona Colonial"

func TestTemplates_ParityAndRender(t *testing.T) {
	for _, tpl := range allTemplates {
		for _, locale := range []string{"es-DO", "en"} {
			t.Run(string(tpl)+"/"+locale, func(t *testing.T) {
				subject, text, html, err := notifications.Render(tpl, locale,
					map[string]string{"first_name": "Ana", "last_name": "Pérez", "code": "123456"})
				if err != nil {
					t.Fatalf("Render: %v", err)
				}
				if strings.TrimSpace(subject) == "" || strings.ContainsAny(subject, "\r\n") {
					t.Errorf("subject = %q, want one non-empty line", subject)
				}
				if !strings.Contains(text, brandLine) || !strings.Contains(html, brandLine) {
					t.Errorf("brand line missing (text %t, html %t)", strings.Contains(text, brandLine), strings.Contains(html, brandLine))
				}
				if !strings.Contains(html, "<html") {
					t.Errorf("html is not a document: %.60q", html)
				}
				if hasCode := tpl == notifications.TplVerifyEmail || tpl == notifications.TplPasswordReset || tpl == notifications.TplAdminInvite || tpl == notifications.TplDeskTicket || tpl == notifications.TplOverflowPass || tpl == notifications.TplAttendantInvite; hasCode {
					if !strings.Contains(text, "123456") || !strings.Contains(html, "123456") {
						t.Errorf("code missing from text or html")
					}
				}
				_, _, evil, err := notifications.Render(tpl, locale, map[string]string{"first_name": "<b>Ana</b>", "code": "123456"})
				if err != nil {
					t.Fatalf("Render evil: %v", err)
				}
				if strings.Contains(evil, "<b>Ana") {
					t.Errorf("html did not escape first_name")
				}
			})
		}
	}
}

func TestTemplates_LocalesDiffer(t *testing.T) {
	es, _, _, _ := notifications.Render(notifications.TplVerifyEmail, "es-DO", nil)
	en, _, _, _ := notifications.Render(notifications.TplVerifyEmail, "en", nil)
	if es == "" || en == "" || es == en {
		t.Errorf("subjects es=%q en=%q, want two different non-empty subjects", es, en)
	}
}

func TestTemplates_UnknownLocaleErrors(t *testing.T) {
	if _, _, _, err := notifications.Render(notifications.TplVerifyEmail, "fr", nil); err == nil {
		t.Error("unknown locale: want error")
	}
	if _, _, _, err := notifications.Render("nope", "en", nil); err == nil {
		t.Error("unknown template: want error")
	}
	if _, _, _, err := notifications.Render(notifications.TplVerifyEmail, "../en", nil); err == nil {
		t.Error("path-like locale: want error")
	}
}

func TestBackoff_Schedule(t *testing.T) {
	cases := map[int]time.Duration{
		1: 10 * time.Second, 2: 20 * time.Second, 7: 10*time.Minute + 40*time.Second,
		8: 15 * time.Minute, 100: 15 * time.Minute,
	}
	for attempts, want := range cases {
		if got := notifications.Backoff(attempts); got != want {
			t.Errorf("Backoff(%d) = %v, want %v", attempts, got, want)
		}
	}
}

func TestTemplates_ReservationConfirmedRenders(t *testing.T) {
	const token = "SECRET-QR-TOKEN-0123456789"
	data := map[string]string{
		"reservation_id": "0198f5a0-0000-7000-8000-000000000001", "arrival_at": "2026-12-01 11:02",
		"window": "2026-12-01 10:50 - 2026-12-01 11:25", "plate_display": "A123456", "fee_cents": "15000",
		"qr_token": token,
	}
	for _, locale := range []string{"es-DO", "en"} {
		t.Run(locale, func(t *testing.T) {
			subject, text, html, err := notifications.Render(notifications.TplReservationConfirmed, locale, data)
			if err != nil {
				t.Fatalf("Render: %v", err)
			}
			if strings.TrimSpace(subject) == "" || strings.ContainsAny(subject, "\r\n") {
				t.Errorf("subject = %q, want one non-empty line", subject)
			}
			for _, want := range []string{"2026-12-01 11:02", "2026-12-01 10:50 - 2026-12-01 11:25", "A123456", brandLine} {
				if !strings.Contains(text, want) || !strings.Contains(html, want) {
					t.Errorf("%q missing (text %t, html %t)", want, strings.Contains(text, want), strings.Contains(html, want))
				}
			}
			if !strings.Contains(html, `src="cid:qr"`) {
				t.Errorf("html lacks the inline image reference: %s", html)
			}
			for name, body := range map[string]string{"subject": subject, "text": text, "html": html} {
				if strings.Contains(body, token) {
					t.Errorf("%s contains the QR token", name)
				}
			}
		})
	}
	es, _, _, _ := notifications.Render(notifications.TplReservationConfirmed, "es-DO", data)
	en, _, _, _ := notifications.Render(notifications.TplReservationConfirmed, "en", data)
	if es == en {
		t.Error("the two locales must have different subjects")
	}
}

func TestTemplates_ReservationCancelled(t *testing.T) {
	for _, locale := range []string{"es-DO", "en"} {
		pending := map[string]string{"refund_status": "pending", "refund_reason": "cancelled_before_arrival", "fee_cents": "15000"}
		none := map[string]string{"refund_status": "none", "refund_reason": "none_after_arrival", "fee_cents": "15000"}
		sp, tp, hp, err := notifications.Render(notifications.TplReservationCancelled, locale, pending)
		if err != nil {
			t.Fatalf("%s pending: %v", locale, err)
		}
		sn, tn, hn, err := notifications.Render(notifications.TplReservationCancelled, locale, none)
		if err != nil {
			t.Fatalf("%s none: %v", locale, err)
		}
		if sp == "" || sn == "" || tp == tn || hp == hn {
			t.Errorf("%s: the refund wording must differ by refund_status (subject %q/%q)", locale, sp, sn)
		}
		for _, s := range []string{tp, hp, tn, hn} {
			if !strings.Contains(s, brandLine) {
				t.Errorf("%s: brand line missing", locale)
			}
		}
	}
}

// P17, preflight F6: the cancel email names who cancelled. A physically-full
// system cancel (facility_unavailable) and a driver cancel keep today's copy.
func TestTemplate_ReservationCancelledBranches(t *testing.T) {
	cases := []struct {
		name          string
		data          map[string]string
		want, wantNot map[string]string // locale → substring
	}{
		{
			name:    "admin, no refund",
			data:    map[string]string{"cancelled_by": "admin", "refund_status": "none", "refund_reason": "", "fee_cents": "15000"},
			want:    map[string]string{"es-DO": "El parqueo canceló tu reserva", "en": "The parking lot cancelled your reservation"},
			wantNot: map[string]string{"es-DO": "una vez pasada la hora de llegada", "en": "once the arrival time has passed"},
		},
		{
			name:    "admin, paid, no refund",
			data:    map[string]string{"cancelled_by": "admin", "refund_status": "none", "refund_reason": "admin_override", "fee_cents": "15000"},
			want:    map[string]string{"es-DO": "No se reembolsará el costo de la reserva", "en": "The reservation fee will not be refunded"},
			wantNot: map[string]string{"es-DO": "una vez pasada la hora de llegada", "en": "once the arrival time has passed"},
		},
		{
			name:    "system, facility closed",
			data:    map[string]string{"cancelled_by": "system", "refund_status": "pending", "refund_reason": "facility_closed", "fee_cents": "15000"},
			want:    map[string]string{"es-DO": "El parqueo estará cerrado", "en": "The parking lot will be closed"},
			wantNot: map[string]string{"es-DO": "No pudimos mantener tu espacio", "en": "We could not keep your space"},
		},
		{
			name:    "system, facility unavailable",
			data:    map[string]string{"cancelled_by": "system", "refund_status": "pending", "refund_reason": "facility_unavailable", "fee_cents": "15000"},
			want:    map[string]string{"es-DO": "No pudimos mantener tu espacio", "en": "We could not keep your space"},
			wantNot: map[string]string{"es-DO": "cerrado", "en": "closed"},
		},
		{
			name:    "driver, no refund",
			data:    map[string]string{"cancelled_by": "driver", "refund_status": "none", "refund_reason": "none_after_arrival", "fee_cents": "15000"},
			want:    map[string]string{"es-DO": "una vez pasada la hora de llegada", "en": "once the arrival time has passed"},
			wantNot: map[string]string{"es-DO": "El parqueo", "en": "The parking lot"},
		},
	}
	for _, tc := range cases {
		for _, locale := range []string{"es-DO", "en"} {
			t.Run(tc.name+"/"+locale, func(t *testing.T) {
				_, text, html, err := notifications.Render(notifications.TplReservationCancelled, locale, tc.data)
				if err != nil {
					t.Fatalf("Render: %v", err)
				}
				for kind, body := range map[string]string{"text": text, "html": html} {
					if !strings.Contains(body, tc.want[locale]) {
						t.Errorf("%s lacks %q:\n%s", kind, tc.want[locale], body)
					}
					if strings.Contains(body, tc.wantNot[locale]) {
						t.Errorf("%s must not say %q:\n%s", kind, tc.wantNot[locale], body)
					}
				}
			})
		}
	}
}

func TestTemplates_RefundSucceeded(t *testing.T) {
	data := map[string]string{"reservation_id": "r", "amount_cents": "15000", "amount_display": "RD$150.00"}
	subjects := map[string]string{}
	for _, locale := range []string{"es-DO", "en"} {
		subject, text, html, err := notifications.Render(notifications.TplRefundSucceeded, locale, data)
		if err != nil {
			t.Fatalf("%s: %v", locale, err)
		}
		subjects[locale] = subject
		for _, body := range []string{text, html} {
			if !strings.Contains(body, "RD$150.00") || !strings.Contains(body, brandLine) {
				t.Errorf("%s: amount or brand line missing: %s", locale, body)
			}
		}
	}
	if subjects["es-DO"] == subjects["en"] || subjects["en"] == "" {
		t.Errorf("subjects = %v, want one per locale", subjects)
	}
}

func TestTemplates_ReservationNoShow(t *testing.T) {
	for _, locale := range []string{"es-DO", "en"} {
		subject, plain, html, err := notifications.Render(notifications.TplReservationNoShow, locale, map[string]string{"blocked_until": "2026-12-08 11:00"})
		if err != nil || subject == "" {
			t.Fatalf("%s: %q, %v", locale, subject, err)
		}
		_, plainNoBlock, htmlNoBlock, err := notifications.Render(notifications.TplReservationNoShow, locale, map[string]string{})
		if err != nil {
			t.Fatal(err)
		}
		for name, c := range map[string][2]string{"text": {plain, plainNoBlock}, "html": {html, htmlNoBlock}} {
			if !strings.Contains(c[0], "2026-12-08 11:00") || strings.Contains(c[1], "2026-12-08") || c[0] == c[1] {
				t.Errorf("%s %s: blocked_until must show only when set", locale, name)
			}
			if !strings.Contains(c[0], brandLine) {
				t.Errorf("%s %s: brand line missing", locale, name)
			}
		}
	}
}

func TestTemplates_ReservationReminder(t *testing.T) {
	data := map[string]string{"arrival_at": "2026-12-01 13:00", "window": "2026-12-01 12:45 - 2026-12-01 13:20"}
	subjects := map[string]string{}
	for _, locale := range []string{"es-DO", "en"} {
		subject, plain, html, err := notifications.Render(notifications.TplReservationReminder, locale, data)
		if err != nil || subject == "" {
			t.Fatalf("%s: %q, %v", locale, subject, err)
		}
		subjects[locale] = subject
		for name, body := range map[string]string{"text": plain, "html": html} {
			if !strings.Contains(body, "2026-12-01 13:00") || !strings.Contains(body, "12:45") || !strings.Contains(body, brandLine) {
				t.Errorf("%s %s: arrival, window or brand line missing: %s", locale, name, body)
			}
		}
	}
	if subjects["es-DO"] == subjects["en"] {
		t.Errorf("subjects = %v, want one per locale", subjects)
	}
}

func TestTemplates_ReservationConfirmedQRAttached(t *testing.T) {
	data := map[string]string{
		"arrival_at": "2026-12-01 11:02", "window": "2026-12-01 10:50 - 2026-12-01 11:25",
		"plate_display": "A123456", "qr_attached": "true",
	}
	for locale, app := range map[string]string{"es-DO": "Mis reservas", "en": "My reservations"} {
		_, text, html, err := notifications.Render(notifications.TplReservationConfirmed, locale, data)
		if err != nil {
			t.Fatalf("%s: Render: %v", locale, err)
		}
		if strings.Contains(html, "cid:") || strings.Contains(html, "<img") {
			t.Errorf("%s: html still embeds the cid image: %s", locale, html)
		}
		for name, body := range map[string]string{"text": text, "html": html} {
			if !strings.Contains(body, "qr.png") || !strings.Contains(body, app) || strings.Contains(body, "A123456A") {
				t.Errorf("%s %s: want the qr.png attachment and %q named: %s", locale, name, app, body)
			}
			if strings.Contains(body, "this email, or") || strings.Contains(body, "de este correo, o") {
				t.Errorf("%s %s: still says the QR is in the email body", locale, name)
			}
		}
	}
}

func spaceData(extra map[string]string) map[string]string {
	d := map[string]string{
		"first_name": "Ana", "arrival_at": "2026-12-01 13:00", "window": "2026-12-01 12:45 - 2026-12-01 13:20",
		"to_code": "E121", "space_code": "E121", "level_code": "N2", "level_name": "Nivel 2", "block_name": "Bloque A",
	}
	for k, v := range extra {
		d[k] = v
	}
	return d
}

func TestTemplates_SpaceChanged(t *testing.T) {
	cases := []struct {
		locale, withFrom, withoutFrom string
		bodyFrom                      string
	}{
		{"es-DO", "Tu espacio cambió: E121", "Ya tienes espacio: E121", "Tu espacio E087 ya no está disponible"},
		{"en", "Your space changed: E121", "You have a space: E121", "Your space E087 is no longer available"},
	}
	for _, c := range cases {
		t.Run(c.locale, func(t *testing.T) {
			subject, text, html, err := notifications.Render(notifications.TplReservationSpaceChanged, c.locale,
				spaceData(map[string]string{"from_code": "E087"}))
			if err != nil {
				t.Fatalf("Render: %v", err)
			}
			if subject != c.withFrom {
				t.Errorf("subject = %q, want %q", subject, c.withFrom)
			}
			for name, body := range map[string]string{"text": text, "html": html} {
				for _, want := range []string{c.bodyFrom, "E121", "Nivel 2", "Bloque A", brandLine} {
					if !strings.Contains(body, want) {
						t.Errorf("%s lacks %q: %s", name, want, body)
					}
				}
			}
			subject, text, _, err = notifications.Render(notifications.TplReservationSpaceChanged, c.locale, spaceData(nil))
			if err != nil || subject != c.withoutFrom {
				t.Fatalf("without from_code: subject %q, %v; want %q", subject, err, c.withoutFrom)
			}
			if strings.Contains(text, "E087") {
				t.Errorf("text names a from_code that was not given: %s", text)
			}
			_, _, evil, err := notifications.Render(notifications.TplReservationSpaceChanged, c.locale,
				spaceData(map[string]string{"from_code": "E087", "level_name": "<script>x</script>"}))
			if err != nil || strings.Contains(evil, "<script>x") {
				t.Errorf("html did not escape level_name (err %v)", err)
			}
		})
	}
	// The wording differs once there is no previous space.
	_, a, _, _ := notifications.Render(notifications.TplReservationSpaceChanged, "es-DO", spaceData(nil))
	if !strings.Contains(a, "Se liberó un espacio para ti.") {
		t.Errorf("es-DO without from_code lacks the freed-space sentence: %s", a)
	}
}

func TestTemplates_SpacePending(t *testing.T) {
	want := map[string]string{
		"es-DO": "Tu reserva sigue confirmada y tu código QR sigue siendo válido.",
		"en":    "Your reservation is still confirmed and your QR code is still valid.",
	}
	subjects := map[string]string{}
	for locale, sentence := range want {
		subject, text, html, err := notifications.Render(notifications.TplReservationSpacePending, locale, map[string]string{"first_name": "Ana"})
		if err != nil || subject == "" {
			t.Fatalf("%s: %q, %v", locale, subject, err)
		}
		subjects[locale] = subject
		for name, body := range map[string]string{"text": text, "html": html} {
			if !strings.Contains(body, sentence) || !strings.Contains(body, brandLine) {
				t.Errorf("%s %s lacks %q or the brand line: %s", locale, name, sentence, body)
			}
		}
	}
	if subjects["es-DO"] != "Tu espacio se asignará al liberarse uno" || subjects["es-DO"] == subjects["en"] {
		t.Errorf("subjects = %v", subjects)
	}
}

func TestTemplates_SpacePendingNamesAccessibleWait(t *testing.T) {
	cases := []struct{ locale, standard, accessible string }{
		{"es-DO", "No hay un espacio libre en este momento", "No hay un espacio accesible libre en este momento"},
		{"en", "No space is free right now", "No accessible space is free right now"},
	}
	for _, c := range cases {
		for name, data := range map[string]map[string]string{"standard": {}, "accessible": {"accessible": "1"}} {
			_, text, html, err := notifications.Render(notifications.TplReservationSpacePending, c.locale, data)
			if err != nil {
				t.Fatal(err)
			}
			want, other := c.standard, c.accessible
			if name == "accessible" {
				want, other = c.accessible, c.standard
			}
			for kind, body := range map[string]string{"text": text, "html": html} {
				if !strings.Contains(body, want) || (name == "standard" && strings.Contains(body, "accesible")) || (name == "accessible" && strings.Contains(body, other)) {
					t.Errorf("%s %s %s: want %q: %s", c.locale, name, kind, want, body)
				}
			}
		}
	}
}

func TestTemplates_ConfirmedShowsSpaceOrPending(t *testing.T) {
	base := map[string]string{"arrival_at": "2026-12-01 11:02", "window": "w", "plate_display": "A123456"}
	for _, tpl := range []notifications.Template{notifications.TplReservationConfirmed, notifications.TplReservationReminder} {
		for locale, c := range map[string]struct{ space, pending string }{
			"es-DO": {"Tu espacio: E121 · Nivel 2 · Bloque A", "Tu espacio se asignará al liberarse uno"},
			"en":    {"Your space: E121 · Level 2 · Block A", "Your space will be assigned when one frees up"},
		} {
			t.Run(string(tpl)+"/"+locale, func(t *testing.T) {
				data := map[string]string{"space_code": "E121", "level_code": "N2", "level_name": "Nivel 2", "block_name": "Bloque A"}
				if locale == "en" {
					data["level_name"], data["block_name"] = "Level 2", "Block A"
				}
				for k, v := range base {
					data[k] = v
				}
				_, text, html, err := notifications.Render(tpl, locale, data)
				if err != nil {
					t.Fatal(err)
				}
				html = strings.NewReplacer("<strong>", "", "</strong>", "").Replace(html)
				for name, body := range map[string]string{"text": text, "html": html} {
					if !strings.Contains(body, c.space) || strings.Contains(body, c.pending) {
						t.Errorf("%s: want %q and no waiting copy: %s", name, c.space, body)
					}
				}
				delete(data, "space_code")
				data["space_pending"] = "1"
				_, text, html, err = notifications.Render(tpl, locale, data)
				if err != nil {
					t.Fatal(err)
				}
				for name, body := range map[string]string{"text": text, "html": html} {
					if !strings.Contains(body, c.pending) || strings.Contains(body, "E121") {
						t.Errorf("%s: want the waiting copy and no space: %s", name, body)
					}
				}
				// No space data at all (an old row): neither line.
				_, text, _, _ = notifications.Render(tpl, locale, base)
				if strings.Contains(text, c.pending) || strings.Contains(text, c.space[:10]) {
					t.Errorf("text shows a space line without space data: %s", text)
				}
				// The map line shows only when the dispatcher set map_url.
				data["map_url"] = "https://web.example/es-DO?level=N2&space=E121#lot-map"
				_, text, html, _ = notifications.Render(tpl, locale, data)
				if !strings.Contains(text, data["map_url"]) || !strings.Contains(html, "level=N2&amp;space=E121") {
					t.Errorf("map link missing (text %q)", text)
				}
			})
		}
	}
}

func TestTemplates_Reopened(t *testing.T) {
	base := map[string]string{"window_end": "10:45"}
	subject, text, _, err := notifications.Render(notifications.TplReservationReopened, "es-DO", base)
	if err != nil {
		t.Fatal(err)
	}
	if subject != "Tu reserva fue reabierta hasta las 10:45" {
		t.Errorf("subject = %q", subject)
	}
	if !strings.Contains(text, "Registramos una excepción de llegada para tu reserva. Tu código QR vuelve a funcionar en la entrada hasta las 10:45.") {
		t.Errorf("body: %s", text)
	}
	if strings.Contains(text, "Tu espacio") {
		t.Errorf("no space line expected: %s", text)
	}
	space := map[string]string{"window_end": "10:45", "space_code": "E121", "level_name": "Nivel 2", "block_name": "Bloque A"}
	for _, locale := range []string{"es-DO", "en"} {
		_, text, html, err := notifications.Render(notifications.TplReservationReopened, locale, space)
		if err != nil {
			t.Fatal(err)
		}
		if !strings.Contains(text, "E121 · Nivel 2 · Bloque A") || !strings.Contains(html, "E121 · Nivel 2 · Bloque A") {
			t.Errorf("%s: space line missing: %s", locale, text)
		}
	}
	_, text, html, _ := notifications.Render(notifications.TplReservationReopened, "es-DO", map[string]string{"window_end": "10:45", "space_pending": "true"})
	if !strings.Contains(text, "Tu espacio se asignará al liberarse uno.") || !strings.Contains(html, "Tu espacio se asignará al liberarse uno.") {
		t.Errorf("pending line missing: %s", text)
	}
	subject, _, _, _ = notifications.Render(notifications.TplReservationReopened, "en", base)
	if subject != "Your reservation was reopened until 10:45" {
		t.Errorf("en subject = %q", subject)
	}
}

func TestTemplates_DeskTicket(t *testing.T) {
	data := map[string]string{"code": "ABCD-EFGH-JKMN-PQRS", "plate_display": "A123456", "entered_at": "2026-12-01 11:02"}
	subject, text, html, err := notifications.Render(notifications.TplDeskTicket, "es-DO", data)
	if err != nil {
		t.Fatal(err)
	}
	if subject != "Tu ticket de MyPark" {
		t.Errorf("subject = %q", subject)
	}
	if !strings.Contains(text, "Tu ticket: ABCD-EFGH-JKMN-PQRS — paga en la estación de pago antes de salir") ||
		!strings.Contains(text, "Placa: A123456 · Entrada: 2026-12-01 11:02") {
		t.Errorf("text: %s", text)
	}
	if !strings.Contains(html, "ABCD-EFGH-JKMN-PQRS") || !strings.Contains(html, "A123456") {
		t.Errorf("html: %s", html)
	}
	subject, _, _, _ = notifications.Render(notifications.TplDeskTicket, "en", data)
	if subject != "Your MyPark ticket" {
		t.Errorf("en subject = %q", subject)
	}
}

func TestTemplates_OverflowPass(t *testing.T) {
	data := map[string]string{"place_name": "Lote <i>Norte</i>", "place_address": "Calle El Conde 1", "code": "ABCD-EFGH-JKMN-PQRS"}
	subject, text, html, err := notifications.Render(notifications.TplOverflowPass, "es-DO", data)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(subject, "Tu pase para Lote") {
		t.Errorf("subject = %q", subject)
	}
	if !strings.Contains(text, "Te enviamos a Lote <i>Norte</i>, Calle El Conde 1. Muestra este código QR al llegar y al salir. Código: ABCD-EFGH-JKMN-PQRS. Válido hasta las 23:59 de hoy.") {
		t.Errorf("text: %s", text)
	}
	if strings.Contains(html, "<i>Norte") || !strings.Contains(html, "&lt;i&gt;Norte") {
		t.Errorf("html did not escape place_name: %s", html)
	}
	if !strings.Contains(html, "cid:qr") || strings.Contains(text+html, "Abrir en mapas") {
		t.Errorf("want the inline qr and no map line without place_map_url: %s", html)
	}
	data["place_map_url"] = "https://maps.example/p?q=1&r=2"
	_, text, html, _ = notifications.Render(notifications.TplOverflowPass, "es-DO", data)
	if !strings.Contains(text, "Abrir en mapas: https://maps.example/p?q=1&r=2") || !strings.Contains(html, "Abrir en mapas") {
		t.Errorf("map line missing: %s", text)
	}
	data["place_map_url"] = "javascript:alert(1)"
	_, _, html, _ = notifications.Render(notifications.TplOverflowPass, "en", data)
	if strings.Contains(html, "javascript:") {
		t.Errorf("html kept an unsafe scheme: %s", html)
	}
	data["qr_attached"] = "true"
	for _, locale := range []string{"es-DO", "en"} {
		_, text, html, _ := notifications.Render(notifications.TplOverflowPass, locale, data)
		if strings.Contains(html, "cid:") || strings.Contains(html, "<img") || !strings.Contains(html, "qr.png") || !strings.Contains(text, "qr.png") {
			t.Errorf("%s: attached wording wrong: %s", locale, html)
		}
	}
}

func TestTemplates_AttendantInvite(t *testing.T) {
	data := map[string]string{"place_name": "Lote Norte", "code": "123456"}
	subject, text, html, err := notifications.Render(notifications.TplAttendantInvite, "es-DO", data)
	if err != nil {
		t.Fatal(err)
	}
	if subject != "Te invitaron como encargado de Lote Norte" {
		t.Errorf("subject = %q", subject)
	}
	if !strings.Contains(text, "Te invitaron como encargado de Lote Norte en MyPark. Usa este código para activar tu cuenta y definir tu contraseña. Vence en 48 horas.\n\nTu código es:\n123456") {
		t.Errorf("text: %s", text)
	}
	if !strings.Contains(html, "123456") || !strings.Contains(html, "Lote Norte") {
		t.Errorf("html: %s", html)
	}
	subject, _, _, _ = notifications.Render(notifications.TplAttendantInvite, "en", data)
	if subject != "You were invited as the attendant of Lote Norte" {
		t.Errorf("en subject = %q", subject)
	}
}

// A line break in place_name survives rendering: the header split is stopped
// by the email layer (SMTP rejects CR/LF in the Subject, see smtp_test.go
// "subject"; Brevo carries it as a JSON string), so the outbox never sends it.
func TestTemplates_OverflowPassSubjectKeepsLineBreakForTheEmailLayer(t *testing.T) {
	subject, _, _, err := notifications.Render(notifications.TplOverflowPass, "en", map[string]string{"place_name": "Lote\r\nBcc: evil@x.do"})
	if err != nil {
		t.Fatal(err)
	}
	if !strings.ContainsAny(subject, "\r\n") {
		t.Errorf("subject = %q; the email layer test assumes the break reaches it", subject)
	}
}

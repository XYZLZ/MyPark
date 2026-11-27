package email_test

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/email"
)

const brevoKey = "xkeysib-topsecret"

func brevoMessage() email.Message {
	return email.Message{
		From: "MyPark <no-reply@mypark.example>", To: "Ana <ana@x.do>", Subject: "Tu reserva",
		Text: "plain body", HTML: `<p>html body</p><img src="cid:qr">`, MessageID: "<abc@mypark.local>",
		Inline: []email.Inline{{ContentID: "qr", ContentType: "image/png", Data: []byte{0x89, 'P', 'N', 'G'}}},
	}
}

func newBrevo(url string) *email.Brevo {
	return email.NewBrevo(email.BrevoConfig{URL: url, APIKey: brevoKey, Timeout: 2 * time.Second})
}

func TestBrevo_SendsJSONRequest(t *testing.T) {
	var got struct {
		method, path, key, accept, contentType string
		body                                   map[string]any
	}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		got.method, got.path = r.Method, r.URL.Path
		got.key, got.accept, got.contentType = r.Header.Get("api-key"), r.Header.Get("accept"), r.Header.Get("content-type")
		if err := json.NewDecoder(r.Body).Decode(&got.body); err != nil {
			t.Errorf("decode body: %v", err)
		}
		w.WriteHeader(http.StatusCreated)
		_, _ = io.WriteString(w, `{"messageId":"<201798300811.5787683@relay.domain.com>"}`)
	}))
	defer srv.Close()

	if err := newBrevo(srv.URL+"/v3/smtp/email").Send(context.Background(), brevoMessage()); err != nil {
		t.Fatalf("Send: %v", err)
	}
	if got.method != http.MethodPost || got.path != "/v3/smtp/email" || got.key != brevoKey ||
		got.accept != "application/json" || !strings.HasPrefix(got.contentType, "application/json") {
		t.Errorf("request = %s %s api-key=%q accept=%q content-type=%q", got.method, got.path, got.key, got.accept, got.contentType)
	}
	want := map[string]any{
		"sender":      map[string]any{"name": "MyPark", "email": "no-reply@mypark.example"},
		"to":          []any{map[string]any{"name": "Ana", "email": "ana@x.do"}},
		"subject":     "Tu reserva",
		"textContent": "plain body",
		"htmlContent": `<p>html body</p><img src="cid:qr">`,
		"headers":     map[string]any{"X-Mailin-custom": "<abc@mypark.local>", "IdempotencyKey": "abc@mypark.local"},
		"attachment": []any{map[string]any{
			"name": "qr.png", "content": base64.StdEncoding.EncodeToString([]byte{0x89, 'P', 'N', 'G'}),
		}},
	}
	wantJSON, _ := json.Marshal(want)
	gotJSON, _ := json.Marshal(got.body)
	if string(gotJSON) != string(wantJSON) {
		t.Errorf("body\n got %s\nwant %s", gotJSON, wantJSON)
	}
}

func TestBrevo_ErrorStatuses(t *testing.T) {
	for _, tc := range []struct {
		status int
		body   string
		want   string
	}{
		{http.StatusBadRequest, `{"code":"invalid_parameter","message":"email ana@x.do is not valid"}`, "invalid_parameter"},
		{http.StatusUnauthorized, `{"code":"unauthorized","message":"Key not found"}`, "401"},
		{http.StatusTooManyRequests, `{"code":"too_many_requests","message":"slow down"}`, "429"},
		{http.StatusInternalServerError, `oops`, "500"},
		{http.StatusFound, ``, "302"},
	} {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			if tc.status == http.StatusFound {
				w.Header().Set("Location", "http://127.0.0.1:1/elsewhere")
			}
			w.WriteHeader(tc.status)
			_, _ = io.WriteString(w, tc.body)
		}))
		err := newBrevo(srv.URL).Send(context.Background(), brevoMessage())
		srv.Close()
		if err == nil {
			t.Errorf("status %d: want an error", tc.status)
			continue
		}
		if msg := err.Error(); !strings.Contains(msg, tc.want) || strings.Contains(msg, "topsecret") ||
			strings.Contains(msg, "ana@x.do") || strings.Contains(msg, "not valid") {
			t.Errorf("status %d: error %q, want it to name %q without the key, address or message", tc.status, msg, tc.want)
		}
	}
}

func TestBrevo_DoesNotFollowRedirects(t *testing.T) {
	var leaked atomic.Bool
	other := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		leaked.Store(r.Header.Get("api-key") != "")
		w.WriteHeader(http.StatusCreated)
	}))
	defer other.Close()
	srv := httptest.NewServer(http.RedirectHandler(other.URL, http.StatusTemporaryRedirect))
	defer srv.Close()

	if err := newBrevo(srv.URL).Send(context.Background(), brevoMessage()); err == nil {
		t.Error("a redirect must be an error")
	}
	if leaked.Load() {
		t.Error("the api key was forwarded to the redirect target")
	}
}

func TestBrevo_Timeout(t *testing.T) {
	release := make(chan struct{})
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		select {
		case <-release:
		case <-r.Context().Done():
		}
	}))
	defer srv.Close()
	defer close(release)

	b := email.NewBrevo(email.BrevoConfig{URL: srv.URL, APIKey: brevoKey, Timeout: 50 * time.Millisecond})
	start := time.Now()
	err := b.Send(context.Background(), brevoMessage())
	if err == nil || time.Since(start) > time.Second {
		t.Fatalf("Send = %v after %s, want a timeout error", err, time.Since(start))
	}
	if strings.Contains(err.Error(), "topsecret") {
		t.Errorf("timeout error leaks the key: %v", err)
	}
}

func TestBrevo_RejectsInvalidAddresses(t *testing.T) {
	var hits atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		hits.Add(1)
		w.WriteHeader(http.StatusCreated)
	}))
	defer srv.Close()

	for name, mod := range map[string]func(*email.Message){
		"to":   func(m *email.Message) { m.To = "not an address" },
		"from": func(m *email.Message) { m.From = "" },
	} {
		m := brevoMessage()
		mod(&m)
		if err := newBrevo(srv.URL).Send(context.Background(), m); err == nil {
			t.Errorf("%s: want a rejection", name)
		}
	}
	if hits.Load() != 0 {
		t.Errorf("invalid messages reached the API %d times", hits.Load())
	}
}

func TestBrevo_Accepted202IsSent(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusAccepted)
		_, _ = io.WriteString(w, `{"messageId":"<x@relay>"}`)
	}))
	defer srv.Close()
	if err := newBrevo(srv.URL).Send(context.Background(), brevoMessage()); err != nil {
		t.Errorf("202: Send = %v, want nil", err)
	}
}

func TestBrevo_AuthRejectionIsNamed(t *testing.T) {
	for _, status := range []int{http.StatusUnauthorized, http.StatusForbidden, http.StatusTooManyRequests} {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			w.WriteHeader(status)
			_, _ = io.WriteString(w, `{"code":"unauthorized","message":"Key not found"}`)
		}))
		err := newBrevo(srv.URL).Send(context.Background(), brevoMessage())
		srv.Close()
		named := err != nil && strings.Contains(err.Error(), "brevo rejected the api key or sender")
		if wantNamed := status != http.StatusTooManyRequests; err == nil || named != wantNamed {
			t.Errorf("status %d: error %v, want an error that names the api key or sender: %v", status, err, wantNamed)
		}
	}
}

func TestBrevo_InlineAttachmentExtensions(t *testing.T) {
	for ct, want := range map[string]string{"image/png": "qr.png", "image/jpeg": "qr.jpg", "application/pdf": "qr.pdf"} {
		var name string
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			var body struct {
				Attachment []struct{ Name string } `json:"attachment"`
			}
			_ = json.NewDecoder(r.Body).Decode(&body)
			if len(body.Attachment) == 1 {
				name = body.Attachment[0].Name
			}
			w.WriteHeader(http.StatusCreated)
		}))
		m := brevoMessage()
		m.Inline[0].ContentType = ct
		err := newBrevo(srv.URL).Send(context.Background(), m)
		srv.Close()
		if err != nil || name != want {
			t.Errorf("%s: attachment %q (%v), want %q", ct, name, err, want)
		}
	}
	m := brevoMessage()
	m.Inline[0].ContentType = "image/webp"
	if err := newBrevo("http://127.0.0.1:1").Send(context.Background(), m); err == nil || !strings.Contains(err.Error(), "unsupported inline image") {
		t.Errorf("image/webp: err = %v, want an unsupported inline image error", err)
	}
}

func TestBrevo_SignalsInlineAsAttachments(t *testing.T) {
	var s email.Sender = newBrevo("http://127.0.0.1:1")
	a, ok := s.(email.InlineAsAttachments)
	if !ok || !a.InlineAsAttachments() {
		t.Error("Brevo must report that inline images become attachments")
	}
	if _, ok := email.Sender(email.NewSMTP(email.SMTPConfig{})).(email.InlineAsAttachments); ok {
		t.Error("SMTP embeds inline images and must not report attachments")
	}
}

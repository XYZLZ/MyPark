package email

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/mail"
	"regexp"
	"strings"
	"time"

	"github.com/XYZLZ/MyPark/apps/server/internal/domain/secret"
)

// brevoTimeout bounds one Brevo API call when BrevoConfig.Timeout is zero.
// It stays far below the outbox lease (1 min).
const brevoTimeout = 10 * time.Second

// maxBrevoReply caps how much of a reply body is read.
const maxBrevoReply = 4 << 10

// BrevoConfig configures the Brevo sender. URL is the full send endpoint,
// e.g. https://api.brevo.com/v3/smtp/email. Timeout defaults to 10 s.
type BrevoConfig struct {
	URL     string
	APIKey  secret.String
	Timeout time.Duration
}

// Brevo sends mail through the Brevo transactional email HTTPS API, for hosts
// that block outbound SMTP.
//
// The API takes no MIME message, so two things differ from SMTP: the
// Message-ID travels as the X-Mailin-custom header and as the IdempotencyKey
// header (Brevo does not accept standard headers), and inline images become
// regular attachments named <ContentID>.<ext>.
//
// Known limit: the API has no inline (cid:) images, so an HTML <img
// src="cid:..."> would render broken. Brevo reports InlineAsAttachments, and
// the outbox then renders the reservation QR email without the image, saying
// the QR is attached as qr.png and is in the app.
type Brevo struct {
	cfg    BrevoConfig
	client *http.Client
}

var _ Sender = (*Brevo)(nil)

// NewBrevo returns a Brevo sender. It never follows redirects, so the api-key
// header cannot reach another host.
func NewBrevo(cfg BrevoConfig) *Brevo {
	timeout := cfg.Timeout
	if timeout <= 0 {
		timeout = brevoTimeout
	}
	return &Brevo{cfg: cfg, client: &http.Client{
		Timeout: timeout,
		CheckRedirect: func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}}
}

type brevoAddress struct {
	Name  string `json:"name,omitempty"`
	Email string `json:"email"`
}

type brevoAttachment struct {
	Name    string `json:"name"`
	Content string `json:"content"`
}

type brevoRequest struct {
	Sender      brevoAddress      `json:"sender"`
	To          []brevoAddress    `json:"to"`
	Subject     string            `json:"subject"`
	HTMLContent string            `json:"htmlContent,omitempty"`
	TextContent string            `json:"textContent,omitempty"`
	Headers     map[string]string `json:"headers,omitempty"`
	Attachment  []brevoAttachment `json:"attachment,omitempty"`
}

// Send implements Sender. Any 2xx reply means sent; every other outcome is an
// error, which the outbox retries with backoff. Errors carry the HTTP status
// and Brevo's error code, never the key, the message or Brevo's error text
// (which can echo the recipient).
func (b *Brevo) Send(ctx context.Context, m Message) error {
	body, err := brevoBody(m)
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, b.cfg.URL, bytes.NewReader(body))
	if err != nil {
		return errors.New("email: brevo: invalid request")
	}
	req.Header.Set("api-key", b.cfg.APIKey.Reveal())
	req.Header.Set("accept", "application/json")
	req.Header.Set("content-type", "application/json")

	resp, err := b.client.Do(req)
	if err != nil {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		return fmt.Errorf("email: brevo: request: %w", err)
	}
	defer resp.Body.Close()
	reply, _ := io.ReadAll(io.LimitReader(resp.Body, maxBrevoReply))
	if resp.StatusCode >= 200 && resp.StatusCode < 300 {
		return nil
	}
	if resp.StatusCode == http.StatusUnauthorized || resp.StatusCode == http.StatusForbidden {
		// Retried like any failure, but named so an operator spots a bad
		// BREVO_API_KEY or an unverified SMTP_FROM sender in the log.
		return fmt.Errorf("email: brevo: status %d: brevo rejected the api key or sender", resp.StatusCode)
	}
	if code := brevoErrorCode(reply); code != "" {
		return fmt.Errorf("email: brevo: status %d (%s)", resp.StatusCode, code)
	}
	return fmt.Errorf("email: brevo: status %d", resp.StatusCode)
}

// attachmentExt names attachments by content type. It is an allowlist: the
// platform MIME table varies by OS (image/jpeg can map to .jfif) and Brevo
// rejects extensions outside its own list.
var attachmentExt = map[string]string{
	"image/png":       ".png",
	"image/jpeg":      ".jpg",
	"application/pdf": ".pdf",
}

// brevoBody validates m and renders the API request body.
func brevoBody(m Message) ([]byte, error) {
	f, err := mail.ParseAddress(m.From)
	if err != nil {
		return nil, errors.New("email: invalid From address")
	}
	t, err := mail.ParseAddress(m.To)
	if err != nil {
		return nil, errors.New("email: invalid To address")
	}
	r := brevoRequest{
		Sender:      brevoAddress{Name: f.Name, Email: f.Address},
		To:          []brevoAddress{{Name: t.Name, Email: t.Address}},
		Subject:     m.Subject,
		HTMLContent: m.HTML,
		TextContent: m.Text,
	}
	if m.MessageID != "" {
		r.Headers = map[string]string{
			"X-Mailin-custom": m.MessageID,
			"IdempotencyKey":  strings.Trim(m.MessageID, "<>"),
		}
	}
	for _, in := range m.Inline {
		ext, ok := attachmentExt[in.ContentType]
		if !ok || in.ContentID == "" || strings.ContainsAny(in.ContentID, `/\`) {
			return nil, errors.New("email: unsupported inline image")
		}
		r.Attachment = append(r.Attachment, brevoAttachment{
			Name: in.ContentID + ext, Content: base64.StdEncoding.EncodeToString(in.Data),
		})
	}
	body, err := json.Marshal(r)
	if err != nil {
		return nil, fmt.Errorf("email: brevo: encode: %w", err)
	}
	return body, nil
}

// safeCode matches the short machine codes Brevo returns, such as
// invalid_parameter; anything else is dropped rather than logged.
var safeCode = regexp.MustCompile(`^[A-Za-z0-9_ -]{1,64}$`)

// brevoErrorCode extracts the "code" of a Brevo error reply, or "".
func brevoErrorCode(reply []byte) string {
	var e struct {
		Code string `json:"code"`
	}
	if json.Unmarshal(reply, &e) != nil || !safeCode.MatchString(e.Code) {
		return ""
	}
	return e.Code
}

// InlineAsAttachments implements InlineAsAttachments.
func (*Brevo) InlineAsAttachments() bool { return true }

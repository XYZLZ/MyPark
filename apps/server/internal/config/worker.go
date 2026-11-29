package config

import (
	"errors"
	"fmt"
	"log/slog"
	"net/mail"
	"net/url"
	"strconv"
	"strings"

	"github.com/XYZLZ/MyPark/apps/server/internal/domain/secret"
)

// Environment variable names read by LoadWorker, besides DATABASE_URL.
const (
	EnvWorkerHealthAddr = "WORKER_HEALTH_ADDR"
	EnvSMTPHost         = "SMTP_HOST"
	EnvSMTPPort         = "SMTP_PORT"
	EnvSMTPFrom         = "SMTP_FROM"
	EnvSMTPUsername     = "SMTP_USERNAME"
	EnvSMTPPassword     = "SMTP_PASSWORD"
	EnvSMTPStartTLS     = "SMTP_STARTTLS"
	EnvEmailTransport   = "EMAIL_TRANSPORT"
	EnvBrevoAPIKey      = "BREVO_API_KEY"
	EnvBrevoAPIURL      = "BREVO_API_URL"
	EnvWebPublicURL     = "WEB_PUBLIC_URL"

	// DefaultWorkerHealthAddr is used when WORKER_HEALTH_ADDR is unset.
	DefaultWorkerHealthAddr = ":8091"
	// DefaultBrevoAPIURL is the Brevo transactional email endpoint, used when
	// BREVO_API_URL is unset or empty.
	DefaultBrevoAPIURL = "https://api.brevo.com/v3/smtp/email"
)

// Email transports accepted by EMAIL_TRANSPORT.
const (
	// EmailTransportSMTP sends through SMTP_HOST:SMTP_PORT. It is the default.
	EmailTransportSMTP = "smtp"
	// EmailTransportBrevo sends through the Brevo HTTPS API, for hosts that
	// block outbound SMTP.
	EmailTransportBrevo = "brevo"
)

// WorkerConfig is the validated configuration of cmd/worker. Build it with
// LoadWorker; the zero value is not valid.
type WorkerConfig struct {
	databaseURL  string
	healthAddr   string
	smtpHost     string
	smtpPort     int
	smtpFrom     string
	smtpUsername secret.String
	smtpPassword secret.String
	smtpStartTLS bool

	emailTransport string
	brevoAPIKey    secret.String
	brevoAPIURL    string

	webPublicURL string

	paymentSettings
}

// DatabaseURL returns the Postgres URL. It holds credentials: never log it.
func (c WorkerConfig) DatabaseURL() string { return c.databaseURL }

// HealthAddr returns the listen address of the health endpoints.
func (c WorkerConfig) HealthAddr() string { return c.healthAddr }

// SMTPHost returns the SMTP server host.
func (c WorkerConfig) SMTPHost() string { return c.smtpHost }

// SMTPPort returns the SMTP server port.
func (c WorkerConfig) SMTPPort() int { return c.smtpPort }

// SMTPFrom returns the From address, e.g. "MyPark <no-reply@mypark.local>".
func (c WorkerConfig) SMTPFrom() string { return c.smtpFrom }

// SMTPUsername returns the SMTP login, empty for none.
func (c WorkerConfig) SMTPUsername() secret.String { return c.smtpUsername }

// SMTPPassword returns the SMTP password, empty for none.
func (c WorkerConfig) SMTPPassword() secret.String { return c.smtpPassword }

// SMTPStartTLS reports whether the connection is upgraded with STARTTLS.
func (c WorkerConfig) SMTPStartTLS() bool { return c.smtpStartTLS }

// EmailTransport returns EmailTransportSMTP or EmailTransportBrevo.
func (c WorkerConfig) EmailTransport() string { return c.emailTransport }

// BrevoAPIKey returns the Brevo API key, set only for the brevo transport.
// It is a credential: never log it.
func (c WorkerConfig) BrevoAPIKey() secret.String { return c.brevoAPIKey }

// BrevoAPIURL returns the Brevo send endpoint, set only for the brevo
// transport.
func (c WorkerConfig) BrevoAPIURL() string { return c.brevoAPIURL }

// String renders the redacted LogValue group, so %v and %s never print
// credentials.
func (c WorkerConfig) String() string { return c.LogValue().String() }

// GoString renders the same redacted group for %#v.
func (c WorkerConfig) GoString() string { return c.String() }

// LogValue implements slog.LogValuer without credentials.
func (c WorkerConfig) LogValue() slog.Value {
	return slog.GroupValue(
		slog.String("database_url", redactURL(c.databaseURL)),
		slog.String("health_addr", c.healthAddr),
		slog.String("smtp_host", c.smtpHost),
		slog.Int("smtp_port", c.smtpPort),
		slog.Bool("smtp_auth", c.smtpUsername != ""),
		slog.Bool("smtp_starttls", c.smtpStartTLS),
		slog.String("email_transport", c.emailTransport),
		slog.String("brevo_api_url", c.brevoAPIURL),
		slog.String("web_public_url", c.webPublicURL),
		slog.Group("payments", c.logAttrs()...),
	)
}

// LoadWorker builds a WorkerConfig using getenv. APP_ENV only decides the
// production rules of the payment settings and BREVO_API_URL. DATABASE_URL
// and SMTP_FROM are always required. EMAIL_TRANSPORT selects smtp (the
// default), which requires SMTP_HOST and SMTP_PORT (compose supplies mailpit,
// 1025 and "MyPark <no-reply@mypark.local>"), or brevo, which requires
// BREVO_API_KEY instead. Every problem is reported at once, naming the
// variable and never echoing a value.
func LoadWorker(getenv func(string) string) (WorkerConfig, error) {
	var errs []error
	c := WorkerConfig{}

	url, err := DatabaseURLFrom(getenv, EnvDatabaseURL)
	errs = append(errs, err)
	c.databaseURL = url

	addr, err := ListenAddrFrom(getenv, EnvWorkerHealthAddr, DefaultWorkerHealthAddr)
	errs = append(errs, err)
	c.healthAddr = addr

	production := strings.TrimSpace(getenv(EnvAppEnv)) == "production"

	switch c.emailTransport = strings.TrimSpace(getenv(EnvEmailTransport)); c.emailTransport {
	case "", EmailTransportSMTP:
		c.emailTransport = EmailTransportSMTP
		errs = append(errs, c.loadSMTPServer(getenv)...)
	case EmailTransportBrevo:
		errs = append(errs, c.loadBrevo(getenv, production)...)
	default:
		errs = append(errs, fmt.Errorf("%s must be %s or %s", EnvEmailTransport, EmailTransportSMTP, EmailTransportBrevo))
	}

	c.smtpFrom = strings.TrimSpace(getenv(EnvSMTPFrom))
	if c.smtpFrom == "" {
		errs = append(errs, fmt.Errorf("%s is required", EnvSMTPFrom))
	} else if _, err := mail.ParseAddress(c.smtpFrom); err != nil {
		errs = append(errs, fmt.Errorf("%s must be an email address, e.g. MyPark <no-reply@mypark.local>", EnvSMTPFrom))
	}

	user, pass := getenv(EnvSMTPUsername), getenv(EnvSMTPPassword)
	if (user == "") != (pass == "") {
		errs = append(errs, fmt.Errorf("%s and %s must be set together", EnvSMTPUsername, EnvSMTPPassword))
	}
	c.smtpUsername, c.smtpPassword = secret.String(user), secret.String(pass)

	if raw := strings.TrimSpace(getenv(EnvSMTPStartTLS)); raw != "" {
		b, err := strconv.ParseBool(raw)
		if err != nil {
			errs = append(errs, fmt.Errorf("%s must be true or false", EnvSMTPStartTLS))
		}
		c.smtpStartTLS = b
	}

	errs = append(errs, c.loadWebPublicURL(getenv))

	pay, payErrs := loadPaymentSettings(getenv, production)
	errs = append(errs, payErrs...)
	c.paymentSettings = pay

	if err := errors.Join(errs...); err != nil {
		return WorkerConfig{}, fmt.Errorf("invalid configuration: %w", err)
	}
	return c, nil
}

// loadSMTPServer reads SMTP_HOST and SMTP_PORT, both required by the smtp
// transport.
func (c *WorkerConfig) loadSMTPServer(getenv func(string) string) []error {
	var errs []error
	c.smtpHost = strings.TrimSpace(getenv(EnvSMTPHost))
	if c.smtpHost == "" || strings.ContainsAny(c.smtpHost, " \t/") {
		errs = append(errs, fmt.Errorf("%s is required and must be a host name", EnvSMTPHost))
	}

	switch raw := strings.TrimSpace(getenv(EnvSMTPPort)); raw {
	case "":
		errs = append(errs, fmt.Errorf("%s is required", EnvSMTPPort))
	default:
		n, err := strconv.Atoi(raw)
		if err != nil || n < 1 || n > 65535 {
			errs = append(errs, fmt.Errorf("%s must be an integer between 1 and 65535", EnvSMTPPort))
		}
		c.smtpPort = n
	}
	return errs
}

// loadBrevo reads BREVO_API_KEY (required) and BREVO_API_URL (empty means
// DefaultBrevoAPIURL; https only in production). No error echoes the key.
func (c *WorkerConfig) loadBrevo(getenv func(string) string, production bool) []error {
	var errs []error
	c.brevoAPIKey = secret.String(strings.TrimSpace(getenv(EnvBrevoAPIKey)))
	if c.brevoAPIKey == "" {
		errs = append(errs, fmt.Errorf("%s is required when %s is %s", EnvBrevoAPIKey, EnvEmailTransport, EmailTransportBrevo))
	}

	c.brevoAPIURL = strings.TrimSpace(getenv(EnvBrevoAPIURL))
	if c.brevoAPIURL == "" {
		c.brevoAPIURL = DefaultBrevoAPIURL
	}
	u, err := url.Parse(c.brevoAPIURL)
	switch {
	case err != nil || u.Host == "" || u.User != nil || (u.Scheme != "https" && u.Scheme != "http"):
		errs = append(errs, fmt.Errorf("%s must be an http(s) URL without credentials", EnvBrevoAPIURL))
	case production && u.Scheme != "https":
		errs = append(errs, fmt.Errorf("%s must use https in production", EnvBrevoAPIURL))
	}
	return errs
}

// WebPublicURL returns the origin of the web app for the map links in emails
// (WEB_PUBLIC_URL, no trailing slash), or "" when unset: emails then carry no
// link.
func (c WorkerConfig) WebPublicURL() string { return c.webPublicURL }

// loadWebPublicURL reads the optional WEB_PUBLIC_URL: an https origin with no
// path, query, fragment or credentials. http is accepted for localhost and
// 127.0.0.1 when APP_ENV is development. No error echoes the value.
func (c *WorkerConfig) loadWebPublicURL(getenv func(string) string) error {
	raw := strings.TrimSpace(getenv(EnvWebPublicURL))
	if raw == "" {
		return nil
	}
	u, err := url.Parse(raw)
	dev := strings.TrimSpace(getenv(EnvAppEnv)) == "development"
	local := u != nil && (u.Hostname() == "localhost" || u.Hostname() == "127.0.0.1")
	schemeOK := u != nil && (u.Scheme == "https" || (u.Scheme == "http" && dev && local))
	if err != nil || !schemeOK || u.Host == "" || u.User != nil || (u.Path != "" && u.Path != "/") ||
		u.RawQuery != "" || u.Fragment != "" || strings.Contains(raw, "?") || strings.Contains(raw, "#") {
		return fmt.Errorf("%s must be an https origin without a path, e.g. https://mypark.example (http://localhost is allowed when %s=development)", EnvWebPublicURL, EnvAppEnv)
	}
	c.webPublicURL = u.Scheme + "://" + u.Host
	return nil
}

package config_test

import (
	"fmt"
	"strings"
	"testing"

	"github.com/XYZLZ/MyPark/apps/server/internal/config"
)

func workerEnv(extra map[string]string) func(string) string {
	env := map[string]string{
		"DATABASE_URL": "postgres://u:pw@db:5432/mypark",
		"SMTP_HOST":    "mailpit",
		"SMTP_PORT":    "1025",
		"SMTP_FROM":    "MyPark <no-reply@mypark.local>",
	}
	for k, v := range extra {
		env[k] = v
	}
	return func(k string) string { return env[k] }
}

func TestLoadWorker_DefaultsAndRequired(t *testing.T) {
	c, err := config.LoadWorker(workerEnv(nil))
	if err != nil {
		t.Fatalf("LoadWorker: %v", err)
	}
	if c.HealthAddr() != ":8091" || c.SMTPHost() != "mailpit" || c.SMTPPort() != 1025 ||
		c.SMTPFrom() != "MyPark <no-reply@mypark.local>" || c.SMTPStartTLS() ||
		c.SMTPUsername().Reveal() != "" || c.SMTPPassword().Reveal() != "" ||
		c.DatabaseURL() != "postgres://u:pw@db:5432/mypark" {
		t.Errorf("defaults wrong: %v", c)
	}

	c, err = config.LoadWorker(workerEnv(map[string]string{
		"WORKER_HEALTH_ADDR": "127.0.0.1:0", "SMTP_USERNAME": "u", "SMTP_PASSWORD": "sm-secret", "SMTP_STARTTLS": "true",
	}))
	if err != nil || c.HealthAddr() != "127.0.0.1:0" || !c.SMTPStartTLS() || c.SMTPUsername().Reveal() != "u" || c.SMTPPassword().Reveal() != "sm-secret" {
		t.Fatalf("overrides: %v, %v", c, err)
	}
	if p := fmt.Sprintf("%v %+v %#v", c, c, c); strings.Contains(p, ":pw@") || strings.Contains(p, "sm-secret") {
		t.Errorf("config printing leaks credentials: %s", p)
	}

	_, err = config.LoadWorker(func(string) string { return "" })
	if err == nil {
		t.Fatal("empty env: want error")
	}
	for _, name := range []string{"DATABASE_URL", "SMTP_HOST", "SMTP_PORT", "SMTP_FROM"} {
		if !strings.Contains(err.Error(), name) {
			t.Errorf("error %q does not name %s", err, name)
		}
	}
}

func TestLoadWorker_RejectsInvalid(t *testing.T) {
	cases := map[string]map[string]string{
		"SMTP_PORT":          {"SMTP_PORT": "0"},
		"SMTP_PORT nan":      {"SMTP_PORT": "abc"},
		"SMTP_FROM":          {"SMTP_FROM": "not an address"},
		"SMTP_STARTTLS":      {"SMTP_STARTTLS": "maybe"},
		"SMTP_PASSWORD":      {"SMTP_USERNAME": "u"},
		"WORKER_HEALTH_ADDR": {"WORKER_HEALTH_ADDR": "nope"},
	}
	for name, extra := range cases {
		if _, err := config.LoadWorker(workerEnv(extra)); err == nil {
			t.Errorf("%s: want error", name)
		}
	}
	if _, err := config.LoadWorker(workerEnv(map[string]string{"SMTP_USERNAME": "u", "SMTP_PASSWORD": "topsecret", "SMTP_PORT": "x"})); err != nil && strings.Contains(err.Error(), "topsecret") {
		t.Errorf("error echoes the password: %v", err)
	}
}

func TestLoadWorker_EmailTransportDefaultsToSMTP(t *testing.T) {
	for _, raw := range []string{"", "smtp", " smtp "} {
		c, err := config.LoadWorker(workerEnv(map[string]string{"EMAIL_TRANSPORT": raw}))
		if err != nil {
			t.Fatalf("EMAIL_TRANSPORT=%q: %v", raw, err)
		}
		if c.EmailTransport() != config.EmailTransportSMTP || c.BrevoAPIKey().Reveal() != "" || c.BrevoAPIURL() != "" {
			t.Errorf("EMAIL_TRANSPORT=%q: transport %q, brevo url %q", raw, c.EmailTransport(), c.BrevoAPIURL())
		}
	}
	_, err := config.LoadWorker(workerEnv(map[string]string{"EMAIL_TRANSPORT": "sendgrid"}))
	if err == nil || !strings.Contains(err.Error(), "EMAIL_TRANSPORT") {
		t.Errorf("unknown transport: err = %v, want one naming EMAIL_TRANSPORT", err)
	}
}

// brevoEnv is a worker environment for the brevo transport without any SMTP
// server settings.
func brevoEnv(extra map[string]string) func(string) string {
	env := map[string]string{
		"DATABASE_URL":    "postgres://u:pw@db:5432/mypark",
		"SMTP_FROM":       "MyPark <no-reply@mypark.example>",
		"EMAIL_TRANSPORT": "brevo",
		"BREVO_API_KEY":   "xkeysib-topsecret",
	}
	for k, v := range extra {
		env[k] = v
	}
	return func(k string) string { return env[k] }
}

func TestLoadWorker_Brevo(t *testing.T) {
	c, err := config.LoadWorker(brevoEnv(nil))
	if err != nil {
		t.Fatalf("brevo without SMTP_HOST/SMTP_PORT: %v", err)
	}
	if c.EmailTransport() != config.EmailTransportBrevo || c.BrevoAPIKey().Reveal() != "xkeysib-topsecret" ||
		c.BrevoAPIURL() != config.DefaultBrevoAPIURL || c.SMTPFrom() != "MyPark <no-reply@mypark.example>" {
		t.Errorf("brevo config wrong: transport %q url %q from %q", c.EmailTransport(), c.BrevoAPIURL(), c.SMTPFrom())
	}
	if p := fmt.Sprintf("%v %+v %#v", c, c, c); strings.Contains(p, "topsecret") || !strings.Contains(p, "brevo") {
		t.Errorf("config printing leaks the key or hides the transport: %s", p)
	}

	// Compose passes unset optional variables as "", which means the default.
	c, err = config.LoadWorker(brevoEnv(map[string]string{"BREVO_API_URL": ""}))
	if err != nil || c.BrevoAPIURL() != config.DefaultBrevoAPIURL {
		t.Errorf("empty BREVO_API_URL: url %q, err %v", c.BrevoAPIURL(), err)
	}
	c, err = config.LoadWorker(brevoEnv(map[string]string{"BREVO_API_URL": "http://127.0.0.1:9999/v3/smtp/email"}))
	if err != nil || c.BrevoAPIURL() != "http://127.0.0.1:9999/v3/smtp/email" {
		t.Errorf("BREVO_API_URL override: url %q, err %v", c.BrevoAPIURL(), err)
	}
}

func TestLoadWorker_BrevoRejectsInvalid(t *testing.T) {
	cases := map[string]map[string]string{
		"BREVO_API_KEY":        {"BREVO_API_KEY": ""},
		"BREVO_API_URL":        {"BREVO_API_URL": "not a url"},
		"BREVO_API_URL scheme": {"BREVO_API_URL": "ftp://api.brevo.com/v3/smtp/email"},
		"BREVO_API_URL https":  {"APP_ENV": "production", "QR_HMAC_KEY": "", "BREVO_API_URL": "http://api.brevo.com/v3/smtp/email"},
		"SMTP_FROM":            {"SMTP_FROM": ""},
	}
	for name, extra := range cases {
		want := strings.Fields(name)[0]
		_, err := config.LoadWorker(brevoEnv(extra))
		if err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("%s: err = %v, want one naming %s", name, err, want)
			continue
		}
		if strings.Contains(err.Error(), "topsecret") {
			t.Errorf("%s: error echoes the key: %v", name, err)
		}
	}
}

func TestWorkerConfig_WebPublicURL(t *testing.T) {
	ok := map[string]struct {
		env  map[string]string
		want string
	}{
		"unset":             {nil, ""},
		"https origin":      {map[string]string{"WEB_PUBLIC_URL": "https://x.example"}, "https://x.example"},
		"trailing slash":    {map[string]string{"WEB_PUBLIC_URL": "https://x.example/"}, "https://x.example"},
		"https with port":   {map[string]string{"WEB_PUBLIC_URL": "https://x.example:8443"}, "https://x.example:8443"},
		"localhost in dev":  {map[string]string{"WEB_PUBLIC_URL": "http://localhost:3000", "APP_ENV": "development"}, "http://localhost:3000"},
		"blank means unset": {map[string]string{"WEB_PUBLIC_URL": "  "}, ""},
		"trimmed":           {map[string]string{"WEB_PUBLIC_URL": " https://x.example "}, "https://x.example"},
	}
	for name, c := range ok {
		t.Run(name, func(t *testing.T) {
			cfg, err := config.LoadWorker(workerEnv(c.env))
			if err != nil || cfg.WebPublicURL() != c.want {
				t.Fatalf("WebPublicURL = %q, %v; want %q", cfg.WebPublicURL(), err, c.want)
			}
		})
	}
	bad := map[string]map[string]string{
		"path":                {"WEB_PUBLIC_URL": "https://x.example/path"},
		"ftp":                 {"WEB_PUBLIC_URL": "ftp://x.example"},
		"http outside dev":    {"WEB_PUBLIC_URL": "http://x.example", "APP_ENV": "production"},
		"http localhost prod": {"WEB_PUBLIC_URL": "http://localhost:3000", "APP_ENV": "production"},
		"credentials":         {"WEB_PUBLIC_URL": "https://u:pw@x.example"},
		"query":               {"WEB_PUBLIC_URL": "https://x.example?a=b"},
		"fragment":            {"WEB_PUBLIC_URL": "https://x.example#f"},
		"no host":             {"WEB_PUBLIC_URL": "https://"},
		"no scheme":           {"WEB_PUBLIC_URL": "x.example"},
	}
	for name, env := range bad {
		t.Run("rejects "+name, func(t *testing.T) {
			_, err := config.LoadWorker(workerEnv(env))
			if err == nil || !strings.Contains(err.Error(), "WEB_PUBLIC_URL") {
				t.Fatalf("err = %v, want one naming WEB_PUBLIC_URL", err)
			}
			if strings.Contains(err.Error(), "pw") {
				t.Errorf("error echoes the value: %v", err)
			}
		})
	}
}

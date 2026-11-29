package ratelimit

import "time"

// Rules from spec §10.1. Auth rules fail closed; the vehicle write rule fails open.
var (
	LoginIPEmail     = Rule{Name: "login_ip_email", Limit: 5, Window: time.Minute, Key: KeyCustom, Prefix: "login:"}
	LoginEmail       = Rule{Name: "login_email", Limit: 20, Window: time.Hour, Key: KeyCustom, Prefix: "login_e:"}
	RegisterIP       = Rule{Name: "register_ip", Limit: 3, Window: time.Minute, Key: KeyIP, Prefix: "reg:"}
	CodeRequestIP    = Rule{Name: "code_request_ip", Limit: 3, Window: time.Minute, Key: KeyIP, Prefix: "code:"}
	CodeRequestEmail = Rule{Name: "code_request_email", Limit: 5, Window: time.Hour, Key: KeyCustom, Prefix: "code_e:"}
	CodeSubmitIP     = Rule{Name: "code_submit_ip", Limit: 10, Window: time.Minute, Key: KeyIP, Prefix: "codesub:"}
	RefreshIP        = Rule{Name: "refresh_ip", Limit: 60, Window: time.Minute, Key: KeyIP, Prefix: "refresh:"}
	VehicleWriteUser = Rule{Name: "vehicle_write_user", Limit: 20, Window: time.Minute, Key: KeyUser, Prefix: "veh:", FailOpen: true}
	// ReservationWriteUser throttles reservation creation (design 7.3). It fails open like the vehicle write rule.
	ReservationWriteUser = Rule{Name: "reservation_write_user", Limit: 30, Window: time.Minute, Key: KeyUser, Prefix: "rsv_w:", FailOpen: true}
	// ReservationPayUser throttles card attempts (design 7.6). It fails closed: a card must not be probed while the limiter is down.
	ReservationPayUser = Rule{Name: "reservation_pay_user", Limit: 10, Window: 10 * time.Minute, Key: KeyUser, Prefix: "rsv_pay:"}
)

// DeleteAccountUser throttles DELETE /v1/me. The endpoint verifies the
// password, so a stolen access token must not be able to brute-force it. It
// fails closed. Not in spec 10.1: recorded as a spec update (A20 ruling).
var DeleteAccountUser = Rule{Name: "delete_account_user", Limit: 5, Window: 15 * time.Minute, Key: KeyUser, Prefix: "delme:"}

// M2 rules (design §7.6, M2C-5/M2C-22). They guard capacity on hot paths and
// run in the per-instance Memory limiter (ScopeLocal), so with N instances the
// effective limit is up to N times the value here.
var (
	DeviceIP     = Rule{Name: "device_ip", Limit: 1000, Window: time.Second, Key: KeyIP, Prefix: "dev_ip:", Scope: ScopeLocal}
	PublicReadIP = Rule{Name: "public_read_ip", Limit: 120, Window: time.Minute, Key: KeyIP, Prefix: "pub:", Scope: ScopeLocal}
	SSEConnectIP = Rule{Name: "sse_connect_ip", Limit: 30, Window: time.Minute, Key: KeyIP, Prefix: "sse:", Scope: ScopeLocal}
)

// DeviceRule is the per-device limit (design §7.6, DEVICE_RATE_LIMIT_PER_S),
// keyed by the device public id after DeviceAuth. It fails closed.
func DeviceRule(perSecond int) Rule {
	return Rule{Name: "device", Limit: perSecond, Window: time.Second, Key: KeyDevice, Prefix: "dev:", Scope: ScopeLocal}
}

// AdminWriteUser throttles admin mutations per admin (design 13). It fails
// open like the other write rules: the audit trail, not the limiter, is the control.
var AdminWriteUser = Rule{Name: "admin_write_user", Limit: 60, Window: time.Minute, Key: KeyUser, Prefix: "adm_w:", FailOpen: true}

// AdminStreamUser throttles admin stream connects per admin, not per IP:
// every admin reaches the API through the BFF, so they share one IP (P19).
var AdminStreamUser = Rule{Name: "admin_stream_user", Limit: 10, Window: time.Minute, Key: KeyUser, Prefix: "adm_sse:", Scope: ScopeLocal}

// AnalyticsReadUser throttles the five analytics views and their CSV twins per
// admin, as one shared budget (design 13, A13, U4). Keyed by user because every
// admin reaches the API through the BFF IP (P19). It fails open: the audit row
// of a CSV, not the limiter, is the control.
var AnalyticsReadUser = Rule{Name: "analytics_read_user", Limit: 30, Window: time.Minute, Key: KeyUser, Prefix: "anl:", FailOpen: true}

// AttendantScanUser throttles pass scans per attendant (design §10, D15). The
// code is 80 random bits, so the limit makes guessing pointless. It fails closed.
var AttendantScanUser = Rule{Name: "attendant_scan_user", Limit: 30, Window: time.Minute, Key: KeyUser, Prefix: "att_scan:"}

// AttendantWriteUser throttles the other attendant writes per attendant. It
// fails closed.
var AttendantWriteUser = Rule{Name: "attendant_write_user", Limit: 60, Window: time.Minute, Key: KeyUser, Prefix: "att_w:"}

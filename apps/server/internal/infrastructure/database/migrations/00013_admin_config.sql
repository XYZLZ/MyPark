-- Admin configuration (M4 slice 2, plan C7): suspending a driver revokes every
-- session of the account with its own reason. Widens the auth_sessions
-- revoked_reason check; no table is added. Forward-only: no Down section.
--
-- Runs as mypark_migrator.

-- +goose Up
alter table auth_sessions drop constraint auth_sessions_revoked_reason_check;
alter table auth_sessions add constraint auth_sessions_revoked_reason_check check (revoked_reason in
    ('logout', 'logout_all', 'password_reset', 'reuse_detected', 'account_deleted', 'account_suspended'));

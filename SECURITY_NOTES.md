# Security notes

Implemented: server-side login and route permission middleware, scrypt password hashing, login rate limiting, session regeneration on login/setup, a random persisted session signing secret unless explicitly configured, a JSON-backed eight-hour session store, HttpOnly/SameSite cookies, synchronizer-token CSRF checks on authenticated state-changing API routes, Helmet headers/CSP, JSON request size limits, parameterized collection access, and static serving from `public` only. Password hashes are not included in the user list API.

Remaining gaps: TLS server/reverse-proxy setup and Windows firewall configuration are not included; `COOKIE_SECURE=true` must be set when TLS is correctly configured. JSON sessions are protected by local file permissions but do not have a cross-process file lock. User permission management is incomplete. Backup/restore routes are Admin-only and checksum validate backups, but no physical Windows restore test has been performed. Do not expose the app to an untrusted network or the public internet.

Do not add real customer data, credentials, backups, logs, or JSON runtime data to Git. The `data/` directory is ignored. Do not expose the host server directly to the internet. This application is not certified or production-ready for financial recordkeeping.

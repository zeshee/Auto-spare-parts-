# Development checklist

Status definitions: NOT STARTED, IN PROGRESS, IMPLEMENTED, VERIFIED, BLOCKED. VERIFIED means directly supported by executed test evidence; writing code alone does not qualify. This checklist describes the repository as it exists, not the full requested acceptance target.

| Requirement | Status | Relevant files | Test evidence / remaining limitations |
|---|---|---|---|
| Node/Express project and responsive vanilla UI | IMPLEMENTED | `package.json`, `src/server.js`, `public/*` | Startup/browser checks still required; no visual acceptance test. |
| JSON collections and atomic temporary-file replacement | VERIFIED | `src/config.js`, `src/storage/json-store.js` | `npm run check`: persistence/reopen tests passed; Windows replacement behavior still needs testing. |
| WAL recovery for coordinated collection writes | VERIFIED | `src/storage/json-store.js` | `npm run check`: prepared WAL recovery test passed; no process-kill/power-loss test or cross-process lock. |
| Authentication, first Admin, password hashing, sessions | VERIFIED | `src/server.js`, `src/config.js`, `src/storage/session-store.js` | `npm run check`: first Admin/login/logout, generated secret storage, session JSON persistence/expiry tests pass. Production TLS/LAN tests remain. |
| Server-side permission checks and CSRF/security headers | IN PROGRESS | `src/server.js` | Implemented middleware; not independently security-tested. |
| Admin/Employee management and permission assignment | IN PROGRESS | `src/server.js`, `public/app.js` | Create/edit/status/role/reset/permission UI and server checks added; full permission matrix and session revocation after reset not tested. |
| Sales, multiple manual items, invoice IDs, payment status | VERIFIED | `src/services/accounting.js`, `src/server.js`, `public/app.js` | `npm run check`: invoice totals, duplicate and concurrent submissions passed. Editing/void/reversal are absent. |
| Digital Journal and temporary customers | IN PROGRESS | `src/services/accounting.js`, `src/server.js`, `public/app.js` | Server scheduler and configurable delay used for dueAt; automation disable and restart behavior lack tests; timer display/search incomplete. |
| Purchases with manually entered items | VERIFIED | `src/services/accounting.js`, `src/server.js`, `public/app.js` | `npm run check`: purchase invoice and over-allocation validation passed; edit/void absent. |
| Parties and opening balances | IN PROGRESS | `src/services/accounting.js`, `src/server.js`, `public/app.js` | Explicit direction and running party statement implemented; both-type netting and full date/report matrix not tested. |
| Centralized invoice-allocated payments and cash/bank movement | IN PROGRESS | `src/services/accounting.js`, `src/server.js`, `public/app.js` | `npm run check`: multi-invoice allocation, reversal and cash movement covered; bank accounts/openings/transfers absent. |
| Dashboard and reports | IN PROGRESS | `src/server.js`, `public/app.js` | Date-filtered revenue and as-of party balances; reports lack Excel and complete report set. |
| Returns and exchanges | IN PROGRESS | `src/services/accounting.js`, `src/server.js`, `public/app.js` | Sales/purchase credits, sales refunds, quantity limit and reversals implemented/tested; exchanges absent; supplier cash refunds deliberately rejected. |
| Notifications management | IN PROGRESS | `src/server.js`, `public/app.js` | Temporary overdue notices and mark-read route/UI implemented; broader event notifications absent. |
| Settings | IN PROGRESS | `src/server.js`, `public/app.js` | Journal delay/auto, company contact/currency, Admin-only backup actions; invoice printer/logo and scheduled backups absent. |
| Transaction history | IMPLEMENTED | `src/server.js`, `public/app.js` | Create events recorded by implemented workflows; test and full filter UI pending. |
| Company profile and logo upload | IN PROGRESS | `src/server.js`, `public/app.js` | Name/address/phone/currency settings; validated logo upload not implemented. |
| Backup, verification, restore, retention | IN PROGRESS | `src/services/backup.js`, `src/server.js`, `public/app.js` | Checksum, path validation and WAL restore tested; auto scheduling/retention and Windows restore tests absent. |
| Host USB printer adapter | NOT STARTED | `PRINTER_SETUP.md` | No adapter; browser print only. Physical printer tests pending. |
| LAN deployment, Windows Firewall, HTTPS | BLOCKED | `LAN_SETUP.md`, `INSTALLATION.md`, `src/server.js` | TLS/firewall configuration and physical LAN test absent; `COOKIE_SECURE` is opt-in. |
| JSON-only persistence, no database | IMPLEMENTED | `src/storage/json-store.js`, `src/config.js` | Runtime persistent collections are JSON; no SQL/NoSQL dependency. |
| Automated accounting reconciliation and diagnostics | IN PROGRESS | `src/services/accounting.js`, `ACCOUNTING_RULES.md` | Party running balances and cash/bank totals exist; multiple bank accounts and full reconciliation diagnostics absent. |
| Full automated test acceptance matrix | IN PROGRESS | `test/*.test.js`, `TEST_REPORT.md` | Latest `npm run check`: 13 passed, 0 failed; exchange, complete permission matrix and Windows acceptance remain. |
| Windows host startup, multi-device and physical integration tests | NOT STARTED | `INSTALLATION.md`, `LAN_SETUP.md`, `PRINTER_SETUP.md` | Not performed in this environment. |

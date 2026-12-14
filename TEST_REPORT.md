# Test report

Latest executed commands:

- `npm test` — **34 passed, 0 failed, 0 skipped**.
- `npm run check` — **34 passed, 0 failed, 0 skipped**; the script includes `node --check src/server.js`.
- `node --check public/app.js`, `public/excel-export.js`, `src/services/accounting.js`, `src/services/printer.js`, `src/services/backup.js`, and `src/services/operations.js` — passed.
- `git diff --check` — passed.

Automated coverage includes JSON coordinated writes/WAL recovery, account openings and transfers, reconciliation, date-filtered party ledger running balances, Cash Book/Bank Book and sales-report date filtering, dashboard date-window KPI totals and strict date validation, configurable invoice prefixes, PKR/USD company currency validation and profile access permissions, party and invoice create/edit/void notifications, payment/journal/return/exchange/expense/payroll and reversal notifications, account creation/transfer/reconciliation notifications, expense-category and employee create/update notifications, settings and user create/update notifications without credential disclosure, manual/scheduled backup and restore notifications, Admin-only backup preview metadata, notification type/read filters and invalid input, audit-history search/action filters, balanced journal entries and financial statements, sales/purchases, duplicate and concurrent submission, payment allocations/advances/reversals, returns and supplier refunds, exchange posting/credit classification/reversal, temporary-customer journal linking and automated/manual posting, expense/payroll reversals, backup checksum/restore/scheduling/retention, logo validation, session persistence/expiry/revocation, permission-scoped search, full permission-group route coverage with Admin-only operation checks and CSRF enforcement, host-printer API ID/name validation and access boundaries, Excel XML escaping/type/formula-safe serialization, and mocked Windows printer enumeration/data handling/test print. CSV and Excel XML generation have no dedicated automated browser-download coverage yet.

Tests use synthetic records in isolated temporary directories. A Playwright browser check at 390, 768, and 1366 px verified that the document no longer overflows the viewport. The PowerShell print adapter is tested through a mock only. No physical Windows 10/11 startup, USB printer, Windows spooler, Windows file replacement/power loss, LAN multi-device setup, firewall, TLS, or production restore was tested. Full visual/responsive acceptance and real-device testing remain outstanding; every permission group now has representative route checks, but exhaustive route-by-role coverage and a production threat review remain.

A local Playwright smoke check created a synthetic first Admin and sale, rendered Dashboard, Reports, Add Sale, and Settings, downloaded the Sales CSV and Excel XML, and invoked the Print/Save PDF action with the print dialog stubbed. The CSV contained the synthetic sale and the downloaded XML parsed as well-formed. The check exposed inline-style CSP violations on operational screens; these were replaced with stylesheet classes, and affected screens then loaded without new console errors. These browser actions are manual smoke coverage, not an automated browser test suite; actual PDF output remains untested.

Run:

```powershell
npm test
npm run check
```

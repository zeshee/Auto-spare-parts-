# MASHALLAH AUTO SPARE PARTS

A Node.js/Express LAN business-management application with a responsive vanilla-JavaScript interface and local JSON-file storage. Business records are held on the host computer in `DATA_DIR`; connected browsers use the server API and do not keep a separate business-data copy. There is deliberately no inventory/stock module.

## Current implementation state

The application includes first-run administrator creation, persisted local sessions, server-side permission checks, sales and purchases, parties/opening entries, allocated and advance payments, return credits/refunds and reversals, linked exchanges, temporary-customer journal transfers, account-linked cash/bank subledgers, transfers and statement reconciliation, balanced accounting journals, Trial Balance, Profit & Loss and Balance Sheet reports, expense/payroll posting, company logo/profile settings, audit events, WAL JSON transactions, checksum-verified backups with scheduling/retention, and a mocked Windows host-printer adapter. It remains an **incomplete, non-production accounting application**: a fully configurable general ledger, physical Windows printer verification, and Windows/LAN acceptance remain open. No stock deductions or valuation are implemented. See [DEVELOPMENT_CHECKLIST.md](DEVELOPMENT_CHECKLIST.md).

## Run locally

Requirements: Node.js 20 or newer and npm.

```powershell
npm install
$env:HOST = "127.0.0.1"
$env:PORT = "3000"
npm start
```

Open `http://127.0.0.1:3000`. On first run, create the initial Admin with a unique username and a password of at least 12 characters. If `SESSION_SECRET` is not set, the server generates and persists a random signing secret under `DATA_DIR`. `Ctrl+C` stops the server. See [INSTALLATION.md](INSTALLATION.md).

Data defaults to `./data` and is excluded from Git. Set `DATA_DIR` to a protected location for production. This repository does not load `.env` files; set environment variables in the process/Windows service environment.

## Documentation

- [Installation and start/stop](INSTALLATION.md)
- [User guide](USER_GUIDE.md)
- [Admin guide](ADMIN_GUIDE.md)
- [Accounting definitions and known gaps](ACCOUNTING_RULES.md)
- [Backup/restore status](BACKUP_RESTORE.md)
- [LAN setup and security limitations](LAN_SETUP.md)
- [Host printer status](PRINTER_SETUP.md)
- [Security notes](SECURITY_NOTES.md)
- [Test results](TEST_REPORT.md)
- [Development checklist](DEVELOPMENT_CHECKLIST.md)

Do not enter live business/customer data until the open production-critical checklist items are resolved and independently verified. The Windows host printer adapter has only safe mock coverage here; physical hardware and LAN deployment have not been tested.
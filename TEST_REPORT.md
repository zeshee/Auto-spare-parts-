# Test report

## Automated tests

Latest executed command: `npm run check` — **13 passed, 0 failed, 0 skipped**. Coverage includes WAL replay, invoices/payments, multi-invoice allocation, temporary customers, concurrent idempotency, sales/purchase credit returns, sales return reversal, refund/payment reversal, backup checksum/restore, JSON session persistence/expiry, configurable as-of ledger balances, Journal auto-post setting/due processing/notification idempotency, and isolated HTTP Admin setup/login/logout with generated-secret/session-file creation and Employee permission/CSRF enforcement plus Admin permission updates.

Also executed: `node --check public/app.js` and `git diff --check`, both successful. The tests do not establish complete accounting reconciliation, Windows compatibility, browser visual quality, cross-process concurrency, physical LAN security, printer operation, scheduler restart behavior, or power-loss durability.

Run:

```powershell
npm test
npm run check
```

Tests use isolated temporary directories and clean them up. No real business data is read or changed.

## Not performed

No physical Windows 10/11 startup, LAN multi-device, firewall, USB-printer, Windows printer selection, power-loss, or production restore test has been performed. Automated coverage does not yet meet the complete acceptance matrix; see `DEVELOPMENT_CHECKLIST.md`.

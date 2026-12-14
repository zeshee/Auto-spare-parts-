# Administrator guide

The first-run setup creates the only initial Admin. Its credentials are stored as a scrypt password hash. Log out when leaving a shared device. Admins can update a user's username, role, active state, permissions, and password in User Management. Password, permission, role, and activation changes revoke the affected user's existing sessions.

The User Management screen supports creating Admin/Employee users, assigning grouped Employee permissions, editing usernames/roles/status, and resetting passwords. The server prevents demoting or deactivating the last active Admin. Admin accounts always receive full permission through the server role check.

Configure `SESSION_SECRET`, `HOST`, `PORT`, and `DATA_DIR` in the server process environment. Keep the session secret and JSON data directory private. `HOST=0.0.0.0` permits LAN binding but must not be used until HTTPS, host firewall rules, session storage, and other open security items are addressed.

Admins can create and restore checksum-verified JSON backups from Settings. Restore replaces business collections and must be confirmed. Backups are stored under `DATA_DIR/backups`, outside static frontend files. Settings control the automatic backup interval and retained copy count; keep a second protected offline backup and test restoration on an isolated installation.

Cash and bank accounts are managed under Accounts / Ledgers. Default Cash and Bank accounts are created on startup; administrators can add accounts with opening balances. Transfers require sufficient balance in the source account. Admins can reconcile selected account movements to a statement balance. Trial Balance, Profit & Loss, and Balance Sheet reports are generated from balanced accounting entries and include supported expenses and payroll. Tax and inventory accounting are not implemented.

Reports provides date-filtered Cash Book and Bank Book statements with per-account debit/credit and running balances, party-ledger statements, receivables/payables, and supported transaction and financial statements. Statement date ranges preserve balances from transactions before the selected start date. CSV, Excel-compatible XML Spreadsheet, and browser print/PDF exports are available; modern XLSX files are not implemented.

On the Windows host, use Settings to select an installed printer and print a synthetic test page. Admins can send sales and purchase invoices to that configured host printer. The adapter passes invoice data as JSON to a fixed PowerShell print routine and does not execute user-supplied commands. Invoice list PDF/local-print views are available as a fallback. Physical printer operation has not been tested in this environment.

Settings also allow admins to choose distinct 2–8 character sales and purchase invoice prefixes. Prefix changes apply to new invoices only; existing invoice numbers are preserved.

Company Profile supports PKR or USD currency selection. The chosen currency is reflected throughout application money displays and invoice print/PDF views; it changes labels only and does not convert existing balances, so set it before recording transactions. Invoice views include the saved company name, address, phone, and logo when provided, plus paid and balance-due amounts.

Do not expose the server to LAN until HTTPS, firewall restrictions, and Windows deployment have been reviewed and tested. The server is not a substitute for Windows account security or protected offline backups.

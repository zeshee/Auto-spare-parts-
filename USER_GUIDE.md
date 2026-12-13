# User guide

After an administrator creates the first account, sign in with that account. The application provides navigation to Dashboard, Add Sale, Sale Invoices, Add Purchase, Purchase Invoices, Accounts/Ledgers, Payments, Returns, Digital Journal, Reports, Notifications, Settings, Company Profile, User Management, and Transaction History. No Inventory/Stock navigation is provided.

## Invoices

Create the required customer/supplier account first under Accounts. Sales also support a temporary customer name and phone without creating a permanent account. Add one or more manually described items with positive quantity and non-negative rate. Discount and initial paid amount cannot exceed the invoice total. Each submission receives an idempotency key and a generated internal invoice number.

## Payments

The Payments page records a customer receipt or supplier payment against an invoice. Select a party, an outstanding invoice, amount, and cash/bank method. Allocation cannot exceed the invoice balance. The current payment screen allocates one invoice per submission.

## Journal and reports

The Journal page lists eligible follow-up entries and permits manual posting of permanent-party workflow entries to authorized users. Posting is a workflow-only event, not a second receivable. Temporary customer invoices remain follow-up entries; overdue temporary invoices can trigger a system notification. Reports support selected implemented collections, date filtering, CSV download, and browser print/PDF. Those print controls use the viewing device's browser; host-PC USB printing is not implemented.

Returns support linked quantity-checked sales and purchase credits and sales refunds; supplier refunds and exchanges are not implemented. Admin users can create, verify, and restore local JSON backups in Settings. Restore replaces stored business collections, so review/confirm carefully. Host-PC printer routing is not implemented; browser printing uses the signed-in device.

Invoice edit/void, full multi-invoice allocation UI, bank opening/transfer management, company logo upload, and complete ledger reconciliation remain incomplete. Do not manually edit JSON records.

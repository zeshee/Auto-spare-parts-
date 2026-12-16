# Windows host printer

On Windows, Admins can enumerate installed printers in Settings, select/save one, print a synthetic test page, and print sales or purchase invoices through the host-side API. The adapter uses a fixed PowerShell routine and passes printer name and invoice data as JSON on standard input; it does not build commands from user input. Printer selection is checked against the host's installed printer list. The print API is Admin-only, validates the invoice ID, and prints only a stored non-cancelled invoice.

Invoice lists also provide a browser PDF/local-print view as a fallback. That fallback runs on the browser device and must not be used to claim USB host printing.

Automated tests use a safe mock for printer enumeration, payload handling, synthetic test documents, invalid printer rejection, and the non-Windows limitation. This environment is Linux; Windows 10/11 startup, PowerShell `System.Drawing.Printing`, spooler behavior, USB device operation, and real printer output are **NOT TESTED**. Windows setup requires an installed Windows printer driver and a server process running under a Windows user account allowed to access the printer.

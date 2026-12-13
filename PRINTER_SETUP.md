# Host USB printer

Host-side USB printing is not implemented. The current “Print / Save PDF” browser action invokes the browser on the device making the request; it does not route a job to the host PC printer. There is no printer enumeration, safe host print adapter, test-print route, or PDF service endpoint.

Do not use arbitrary shell/PowerShell commands from an HTTP route as a workaround. A future adapter must validate invoice identifiers, select from enumerated configured host printers, require authenticated permission, and return a safe error when unavailable. The browser's Save as PDF function is only a local-device fallback and does not satisfy the host USB printing requirement.

Physical Windows printer tests have not been performed.

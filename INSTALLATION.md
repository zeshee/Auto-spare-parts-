# Installation

## Windows 10/11 prerequisites

1. Install the current Node.js LTS release (20+), including npm, from the official Node.js distribution.
2. Open PowerShell in the project directory.
3. Install dependencies:

```powershell
npm install
```

## Start and stop

The server generates a random session secret under `DATA_DIR` on first startup and reuses it on later starts. Alternatively, set `SESSION_SECRET` to a persistent random value of at least 32 characters in the service environment. Do not rotate it casually because that invalidates active sessions.

```powershell
$env:HOST = "127.0.0.1"
$env:PORT = "3000"
$env:DATA_DIR = "C:\MashallahAuto\Data"
npm start
```

Keep the environment variables and the same session secret in the startup process each time. Browse to `http://127.0.0.1:3000`. Press `Ctrl+C` in the server window to stop. `npm run dev` uses Node's watch mode for development; do not use it as a Windows service.

For initial setup, use the first-run form to create an Admin account. Passwords must contain at least 12 characters. There is no built-in default account.

## Data and deployment caveats

Data files, local sessions, the generated session key and backup files are stored under `DATA_DIR`; restrict Windows access to that folder. Sessions are persisted to JSON and expire after eight hours. For a trusted private LAN over HTTP, the cookie is HttpOnly and SameSite strict; when deploying behind a configured HTTPS endpoint, set `$env:COOKIE_SECURE = "true"` so the browser sends cookies only over TLS. No TLS server/reverse proxy configuration is included or tested.

The application still lacks full accounting reconciliation, exchange support, multi-bank accounting, host-PC printing, and Windows/LAN acceptance testing. Do not use this version as a substitute for verified financial software.

The checked-in `.env.example` is a reference only; dotenv loading is not installed. Environment values must be set in PowerShell or the service process environment.

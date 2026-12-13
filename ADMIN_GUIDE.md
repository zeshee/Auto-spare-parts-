# Administrator guide

The first-run setup creates the only initial Admin. Its credentials are stored as a scrypt password hash. Log out when leaving a shared device. There is no password-reset workflow or user deactivation/edit screen in this implementation.

The User Management screen supports creating Admin/Employee users, assigning grouped Employee permissions, editing usernames/roles/status, and resetting passwords. The server prevents demoting or deactivating the last active Admin. Admin accounts always receive full permission through the server role check.

Configure `SESSION_SECRET`, `HOST`, `PORT`, and `DATA_DIR` in the server process environment. Keep the session secret and JSON data directory private. `HOST=0.0.0.0` permits LAN binding but must not be used until HTTPS, host firewall rules, session storage, and other open security items are addressed.

Admins can create and restore checksum-verified JSON backups from Settings. Restore replaces business collections and must be confirmed. Backups are stored under `DATA_DIR/backups`, outside static frontend files. Automatic backup schedules and retention are not implemented. Keep a second protected offline backup copy and test restoration on an isolated installation.

There is no printer setup page or integrity repair tool. Do not expose the server to LAN until TLS/firewall setup and Windows testing are complete.

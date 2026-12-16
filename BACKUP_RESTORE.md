# Backup and restore

Admin users can create backups from Settings. The service snapshots configured JSON business collections into a timestamped file under `DATA_DIR/backups`, records a SHA-256 checksum, lists only matching backup filenames, verifies format/checksum before restore, and restores through the JSON transaction coordinator. Backup endpoints are authenticated and Admin-only; backup files are not inside static public assets. Restore first shows the verified timestamp, collection count, and checksum, then requires a separate explicit confirmation and writes an audit event.

Settings control automatic backup interval (1–720 hours, default 24) and retention (1–365 copies, default 30). The scheduler creates a backup after first Admin setup and on the configured interval; pruning removes only older files matching the application's strict backup filename format. Manual backup creation also applies the retention limit. Sessions and the session signing key are not included in backups.

Automated tests cover checksum validation, restore, and retention pruning in isolated temporary directories. They do not represent Windows power-loss, filesystem replacement, or recovery behavior. Keep the host backup directory access-restricted and make separately protected offline copies. Never commit backup files or live data.

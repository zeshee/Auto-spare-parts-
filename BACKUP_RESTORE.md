# Backup and restore

Admin users can create backups from Settings. The service snapshots configured JSON business collections into a timestamped file under `DATA_DIR/backups`, records a SHA-256 checksum, lists only matching backup filenames, verifies format/checksum before restore, and restores through the JSON transaction coordinator. Backup endpoints are authenticated and Admin-only; backup files are not inside static public assets. Restore requires explicit confirmation and writes an audit event.

Sessions and the session signing key are not included in backups. There is no automated retention policy or scheduled automatic backup, and the isolated tests do not represent Windows power-loss or filesystem behavior. Keep the host backup directory access-restricted and make separately protected offline copies. Never commit backup files or live data.

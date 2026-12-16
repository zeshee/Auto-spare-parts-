const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { collections } = require('../config');
const { event, id, notification } = require('./accounting');

const digest = value => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
const safeName = name => /^backup-[0-9T-Z-]+-[a-f0-9-]+\.json$/.test(name);

async function pruneBackups(directory, retentionCount) {
  const count = Number(retentionCount);
  if (!Number.isInteger(count) || count < 1 || count > 365) {
    throw Object.assign(new Error('Backup retention must be a whole number between 1 and 365'), { status: 400 });
  }
  const backups = await listBackups(directory);
  const validBackups = [];
  for (const backup of backups) {
    try {
      await inspectBackup(directory, backup.filename);
      validBackups.push(backup);
    } catch (error) {
      if (error.status !== 400) throw error;
    }
  }
  const expired = validBackups.slice(count);
  for (const backup of expired) {
    if (!safeName(backup.filename)) throw new Error('Refusing to remove an invalid backup filename');
    await fs.unlink(path.join(directory, backup.filename));
  }
  return expired.map(backup => backup.filename);
}

async function createBackup(store, directory, user, retentionCount = 30) {
  if (!Number.isInteger(Number(retentionCount)) || Number(retentionCount) < 1 || Number(retentionCount) > 365) {
    throw Object.assign(new Error('Backup retention must be a whole number between 1 and 365'), { status: 400 });
  }
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  const data = Object.fromEntries(collections.map(name => [name, store.read(name)]));
  const createdAt = new Date().toISOString();
  const payload = { format: 'mashallah-json-backup-v1', createdAt, collections: data, checksum: digest(data) };
  const filename = `backup-${createdAt.replace(/[:.]/g, '-')}-${crypto.randomUUID()}.json`;
  const target = path.join(directory, filename);
  const temporary = `${target}.${process.pid}.tmp`;
  const handle = await fs.open(temporary, 'wx', 0o600);
  try { await handle.writeFile(`${JSON.stringify(payload)}\n`); await handle.sync(); }
  finally { await handle.close(); }
  await fs.rename(temporary, target);
  const audit = [...store.read('audit'), event(user, 'backup.created', 'backup', filename)];
  const notifications = [...store.read('notifications'), notification(
    user.id === 'system:backup' ? 'backup-scheduled' : 'backup-created',
    filename,
    `${user.id === 'system:backup' ? 'Scheduled backup' : 'Backup'} created: ${filename}`,
    createdAt
  )];
  await store.transaction({ audit, notifications });
  const removed = await pruneBackups(directory, retentionCount);
  return { filename, createdAt, checksum: payload.checksum, removed };
}

async function runScheduledBackup(store, directory, now = Date.now()) {
  return store.exclusive(async () => {
    if (store.read('users').length === 0) return null;
    const settings = store.read('settings')[0] || { id: 'general' };
    const intervalHours = Number(settings.backupIntervalHours) || 24;
    const lastBackup = Date.parse(settings.lastAutomaticBackupAt || '');
    if (Number.isFinite(lastBackup) && now - lastBackup < intervalHours * 60 * 60 * 1000) return null;
    const backup = await createBackup(
      store, directory, { id: 'system:backup', username: 'scheduler' },
      Number(settings.backupRetentionCount) || 30
    );
    await store.transaction({
      settings: [{ ...settings, lastAutomaticBackupAt: backup.createdAt }]
    });
    return backup;
  });
}

async function inspectBackup(directory, filename) {
  if (!safeName(filename)) throw Object.assign(new Error('Invalid backup identifier'), { status: 400 });
  const target = path.resolve(directory, filename);
  if (path.dirname(target) !== path.resolve(directory)) throw Object.assign(new Error('Invalid backup path'), { status: 400 });
  let payload;
  try { payload = JSON.parse(await fs.readFile(target, 'utf8')); }
  catch (error) {
    if (error.code === 'ENOENT') throw Object.assign(new Error('Backup not found'), { status: 404 });
    throw Object.assign(new Error('Backup file is invalid'), { status: 400 });
  }
  if (payload.format !== 'mashallah-json-backup-v1' || !payload.collections || payload.checksum !== digest(payload.collections)) {
    throw Object.assign(new Error('Backup checksum or format is invalid'), { status: 400 });
  }
  for (const name of collections) {
    if (!Array.isArray(payload.collections[name])) throw Object.assign(new Error(`Backup is missing valid ${name} data`), { status: 400 });
  }
  return payload;
}

async function restoreBackup(store, directory, filename, user) {
  const payload = await inspectBackup(directory, filename);
  const changes = Object.fromEntries(collections.map(name => [name, payload.collections[name]]));
  const restoredAt = new Date().toISOString();
  changes.notifications = [...changes.notifications, notification(
    'backup-restored', filename, `Backup restored: ${filename}`, restoredAt
  )];
  changes.audit = [...changes.audit, event(user, 'backup.restored', 'backup', filename, { previousValues: { checksum: payload.checksum } })];
  await store.transaction(changes);
  return { filename, createdAt: payload.createdAt, collections: collections.length };
}

async function listBackups(directory) {
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  const entries = await fs.readdir(directory, { withFileTypes: true });
  const backups = [];
  for (const entry of entries) {
    if (!entry.isFile() || !safeName(entry.name)) continue;
    const stat = await fs.stat(path.join(directory, entry.name));
    backups.push({ filename: entry.name, size: stat.size, modifiedAt: stat.mtime.toISOString() });
  }
  return backups.sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt) || b.filename.localeCompare(a.filename));
}

module.exports = { createBackup, runScheduledBackup, inspectBackup, restoreBackup, listBackups, pruneBackups };

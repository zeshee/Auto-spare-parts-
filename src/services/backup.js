const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { collections } = require('../config');
const { event, id } = require('./accounting');

const digest = value => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
const safeName = name => /^backup-[0-9T-Z-]+-[a-f0-9-]+\.json$/.test(name);

async function createBackup(store, directory, user) {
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
  await store.transaction({ audit });
  return { filename, createdAt, checksum: payload.checksum };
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
  return backups.sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt));
}

module.exports = { createBackup, inspectBackup, restoreBackup, listBackups };

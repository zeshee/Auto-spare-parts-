const path = require('node:path');
const fs = require('node:fs/promises');
const crypto = require('node:crypto');

const dataDirectory = path.resolve(process.env.DATA_DIR || path.join(process.cwd(), 'data'));
const secretPath = path.join(dataDirectory, '.session-secret');
async function loadSessionSecret() {
  if (process.env.SESSION_SECRET) {
    if (process.env.SESSION_SECRET.length < 32) throw new Error('SESSION_SECRET must contain at least 32 characters');
    return process.env.SESSION_SECRET;
  }
  await fs.mkdir(dataDirectory, { recursive: true, mode: 0o700 });
  try {
    const stored = (await fs.readFile(secretPath, 'utf8')).trim();
    if (stored.length < 32) throw new Error('Stored session secret is invalid');
    return stored;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    const generated = crypto.randomBytes(48).toString('hex');
    try { await fs.writeFile(secretPath, generated, { flag: 'wx', mode: 0o600 }); }
    catch (writeError) {
      if (writeError.code !== 'EEXIST') throw writeError;
      return (await fs.readFile(secretPath, 'utf8')).trim();
    }
    return generated;
  }
}

module.exports = {
  host: process.env.HOST || '0.0.0.0',
  port: Number(process.env.PORT || 3000),
  dataDirectory,
  backupDirectory: path.join(dataDirectory, 'backups'),
  loadSessionSecret,
  cookieSecure: process.env.COOKIE_SECURE === 'true',
  collections: [
    'users', 'parties', 'sales', 'purchases', 'payments', 'journal',
    'ledger', 'cashbook', 'financialAccounts', 'reconciliations', 'accountingEntries',
    'returns', 'exchanges', 'expenses', 'expenseCategories', 'employees', 'payroll',
    'notifications', 'audit', 'settings'
  ]
};

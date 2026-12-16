const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const session = require('express-session');

class JsonSessionStore extends session.Store {
  constructor(directory) {
    super();
    this.file = path.join(directory, 'sessions.json');
    this.sessions = new Map();
    this.lock = Promise.resolve();
  }

  async initialize() {
    try {
      const entries = JSON.parse(await fs.readFile(this.file, 'utf8'));
      for (const [sid, value] of entries) {
        if (value && value.expiresAt > Date.now()) this.sessions.set(sid, value.data);
      }
      await this.persist();
    } catch (error) {
      if (error.code !== 'ENOENT') throw new Error(`Session store is invalid: ${error.message}`);
      await this.persist();
    }
  }

  persist() {
    const operation = async () => {
      const temp = `${this.file}.${process.pid}.${crypto.randomUUID()}.tmp`;
      const entries = [...this.sessions.entries()].map(([sid, data]) => [
        sid, { data, expiresAt: data.cookie?.expires ? Date.parse(data.cookie.expires) : Date.now() + 8 * 60 * 60 * 1000 }
      ]);
      const file = await fs.open(temp, 'wx', 0o600);
      try { await file.writeFile(JSON.stringify(entries)); await file.sync(); }
      finally { await file.close(); }
      await fs.rename(temp, this.file);
    };
    const result = this.lock.then(operation);
    this.lock = result.catch(() => {});
    return result;
  }

  get(sid, callback) {
    const data = this.sessions.get(sid);
    if (!data) return callback(null, null);
    if (data.cookie?.expires && Date.parse(data.cookie.expires) <= Date.now()) {
      this.sessions.delete(sid);
      this.persist().then(() => callback(null, null), callback);
      return;
    }
    callback(null, structuredClone(data));
  }

  set(sid, data, callback = () => {}) {
    this.sessions.set(sid, structuredClone(data));
    this.persist().then(() => callback(null), callback);
  }

  touch(sid, data, callback = () => {}) {
    if (this.sessions.has(sid)) this.sessions.set(sid, structuredClone(data));
    this.persist().then(() => callback(null), callback);
  }

  destroy(sid, callback = () => {}) {
    this.sessions.delete(sid);
    this.persist().then(() => callback(null), callback);
  }

  clear(callback = () => {}) {
    this.sessions.clear();
    this.persist().then(() => callback(null), callback);
  }

  async revokeUserSessions(userId) {
    let changed = false;
    for (const [sid, data] of this.sessions) {
      if (data.userId === userId) {
        this.sessions.delete(sid);
        changed = true;
      }
    }
    if (changed) await this.persist();
  }
}

module.exports = { JsonSessionStore };

const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { collections } = require('../config');

const emptyData = () => Object.fromEntries(collections.map(name => [name, []]));

class JsonStore {
  constructor(directory) {
    this.directory = directory;
    this.walPath = path.join(directory, 'transaction-wal.json');
    this.state = emptyData();
    this.lock = Promise.resolve();
    this.operationLock = Promise.resolve();
  }

  async initialize() {
    await fs.mkdir(this.directory, { recursive: true, mode: 0o700 });
    await this.recover();
    for (const name of collections) {
      const file = path.join(this.directory, `${name}.json`);
      try {
        const parsed = JSON.parse(await fs.readFile(file, 'utf8'));
        if (!Array.isArray(parsed)) throw new Error(`${name}.json must contain an array`);
        this.state[name] = parsed;
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
        await this.atomicWrite(file, []);
      }
    }
  }

  async atomicWrite(file, value) {
    const temporary = `${file}.${process.pid}.${crypto.randomUUID()}.tmp`;
    const handle = await fs.open(temporary, 'wx', 0o600);
    try {
      await handle.writeFile(`${JSON.stringify(value, null, 2)}\n`, 'utf8');
      await handle.sync();
    } finally {
      await handle.close();
    }
    await fs.rename(temporary, file);
  }

  async recover() {
    let transaction;
    try {
      transaction = JSON.parse(await fs.readFile(this.walPath, 'utf8'));
    } catch (error) {
      if (error.code === 'ENOENT') return;
      throw new Error(`Transaction journal is unreadable: ${error.message}`);
    }
    if (!transaction.id || !transaction.after || !transaction.collections) {
      throw new Error('Transaction journal is invalid; refusing to guess financial state');
    }
    for (const name of transaction.collections) {
      if (!collections.includes(name) || !Array.isArray(transaction.after[name])) {
        throw new Error('Transaction journal references invalid data');
      }
      await this.atomicWrite(path.join(this.directory, `${name}.json`), transaction.after[name]);
    }
    await fs.unlink(this.walPath);
  }

  read(name) {
    if (!collections.includes(name)) throw new Error(`Unknown collection: ${name}`);
    return structuredClone(this.state[name]);
  }

  exclusive(operation) {
    const result = this.operationLock.then(operation);
    this.operationLock = result.catch(() => {});
    return result;
  }

  async transaction(changes, operationId = crypto.randomUUID()) {
    const execute = async () => {
      const previous = this.state;
      const after = { ...previous };
      for (const [name, value] of Object.entries(changes)) {
        if (!collections.includes(name) || !Array.isArray(value)) {
          throw new Error(`Invalid transaction collection: ${name}`);
        }
        after[name] = structuredClone(value);
      }
      const names = Object.keys(changes);
      const wal = { id: operationId, createdAt: new Date().toISOString(), collections: names, after };
      await this.atomicWrite(this.walPath, wal);
      for (const name of names) {
        await this.atomicWrite(path.join(this.directory, `${name}.json`), after[name]);
      }
      await fs.unlink(this.walPath);
      this.state = after;
      return operationId;
    };
    const result = this.lock.then(execute);
    this.lock = result.catch(() => {});
    return result;
  }
}

module.exports = { JsonStore };

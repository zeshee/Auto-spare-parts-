const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const express = require('express');
const session = require('express-session');
const helmet = require('helmet');
const { rateLimit } = require('express-rate-limit');
const config = require('./config');
const { JsonStore } = require('./storage/json-store');
const { JsonSessionStore } = require('./storage/session-store');
const accounting = require('./services/accounting');
const backupService = require('./services/backup');

const app = express();
const store = new JsonStore(config.dataDirectory);
const sessionStore = new JsonSessionStore(config.dataDirectory);
let sessionMiddleware;
const allPermissions = [
  'dashboard', 'sales.add', 'sales.view', 'sales.edit', 'sales.void',
  'purchases.add', 'purchases.view', 'purchases.edit', 'purchases.void',
  'accounts', 'parties.add', 'payments', 'returns', 'reports', 'users',
  'notifications', 'settings', 'backup', 'history'
];

function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}
function verifyPassword(password, stored) {
  if (!stored || typeof stored !== 'string' || !stored.includes(':')) return false;
  const [salt, expected] = stored.split(':');
  const actual = crypto.scryptSync(password, salt, 64);
  const wanted = Buffer.from(expected, 'hex');
  return actual.length === wanted.length && crypto.timingSafeEqual(actual, wanted);
}
const userView = user => ({ id: user.id, username: user.username, role: user.role, permissions: user.permissions, active: user.active });
const userHas = (user, permission) => user && (user.role === 'Admin' || user.permissions.includes(permission));

app.disable('x-powered-by');
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"], scriptSrc: ["'self'"], styleSrc: ["'self'"],
      imgSrc: ["'self'", 'data:'], connectSrc: ["'self'"], objectSrc: ["'none'"],
      frameAncestors: ["'none'"], baseUri: ["'self'"], formAction: ["'self'"]
    }
  },
  crossOriginEmbedderPolicy: false
}));
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: false, limit: '1mb' }));
app.use((req, res, next) => sessionMiddleware
  ? sessionMiddleware(req, res, next)
  : res.status(503).json({ error: 'Session service is starting' }));
let mutationQueue = Promise.resolve();
app.use('/api', (req, res, next) => {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  const previous = mutationQueue;
  let release;
  mutationQueue = new Promise(resolve => { release = resolve; });
  previous.then(() => {
    let done = false;
    const finish = () => { if (!done) { done = true; release(); } };
    res.once('finish', finish);
    res.once('close', finish);
    next();
  });
});
app.use('/api/auth/login', rateLimit({ windowMs: 15 * 60 * 1000, limit: 10, standardHeaders: true, legacyHeaders: false }));
app.use(express.static(path.join(__dirname, '..', 'public'), { index: 'index.html', dotfiles: 'deny' }));

function auth(req, res, next) {
  const user = store.read('users').find(item => item.id === req.session.userId && item.active);
  if (!user) return res.status(401).json({ error: 'Authentication required' });
  req.user = user;
  next();
}
function permit(permission) {
  return (req, res, next) => userHas(req.user, permission) ? next() : res.status(403).json({ error: 'Permission denied' });
}
function adminOnly(req, res, next) {
  return req.user.role === 'Admin' ? next() : res.status(403).json({ error: 'Administrator access required' });
}
function csrf(req, res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  if (!req.session.csrfToken || req.get('x-csrf-token') !== req.session.csrfToken) {
    return res.status(403).json({ error: 'Security token missing or invalid; reload and try again' });
  }
  next();
}
function errorHandler(error, req, res, next) {
  if (res.headersSent) return next(error);
  const status = Number(error.status) || 500;
  if (status >= 500) console.error(`${new Date().toISOString()} request failed: ${error.message}`);
  res.status(status).json({ error: status >= 500 ? 'Request could not be completed safely' : error.message });
}
function transactionKey(req) {
  return String(req.get('idempotency-key') || '');
}

app.get('/api/setup/status', (_req, res) => res.json({ required: store.read('users').length === 0 }));
app.post('/api/setup', async (req, res, next) => {
  try {
    if (store.read('users').length) return res.status(409).json({ error: 'Initial setup has already been completed' });
    const username = String(req.body.username || '').trim();
    const password = String(req.body.password || '');
    if (!/^[a-zA-Z0-9._-]{3,40}$/.test(username) || password.length < 12 || password.length > 200) {
      return res.status(400).json({ error: 'Use a 3–40 character username and a password of at least 12 characters' });
    }
    const user = { id: crypto.randomUUID(), username, passwordHash: hashPassword(password), role: 'Admin', permissions: allPermissions, active: true, createdAt: new Date().toISOString() };
    await store.transaction({
      users: [user],
      settings: [{ id: 'general', companyName: 'MASHALLAH AUTO SPARE PARTS', autoLedgerPosting: true, postingDelayHours: 24 }],
      audit: [{ id: crypto.randomUUID(), timestamp: new Date().toISOString(), userId: user.id, username, action: 'system.initial-admin-created', entityType: 'user', entityId: user.id }]
    });
    req.session.regenerate(error => {
      if (error) return next(error);
      req.session.userId = user.id;
      req.session.csrfToken = crypto.randomBytes(32).toString('hex');
      req.session.save(saveError => saveError ? next(saveError) : res.status(201).json({ user: userView(user), csrfToken: req.session.csrfToken }));
    });
  } catch (error) { next(error); }
});
app.post('/api/auth/login', (req, res, next) => {
  const username = String(req.body.username || '').trim();
  const password = String(req.body.password || '');
  const user = store.read('users').find(item => item.username.toLowerCase() === username.toLowerCase());
  if (!user || !user.active || !verifyPassword(password, user.passwordHash)) {
    return res.status(401).json({ error: 'Invalid username or password' });
  }
  req.session.regenerate(error => {
    if (error) return next(error);
    req.session.userId = user.id;
    req.session.csrfToken = crypto.randomBytes(32).toString('hex');
    req.session.save(saveError => saveError ? next(saveError) : res.json({ user: userView(user), csrfToken: req.session.csrfToken }));
  });
});
app.post('/api/auth/logout', auth, csrf, (req, res, next) => req.session.destroy(error => error ? next(error) : res.clearCookie('mashallah.sid').json({ ok: true })));
app.get('/api/session', (req, res) => {
  const user = store.read('users').find(item => item.id === req.session.userId && item.active);
  res.json({ setupRequired: store.read('users').length === 0, user: user ? userView(user) : null, csrfToken: user ? req.session.csrfToken : null });
});

app.use('/api', auth, csrf);
app.get('/api/search', (req, res) => {
  const query = String(req.query.q || '').trim().toLowerCase();
  if (query.length < 2) return res.json([]);
  const results = [];
  const add = (permission, type, collection, match) => {
    if (!userHas(req.user, permission)) return;
    for (const record of store.read(collection)) {
      if (match(record).toLowerCase().includes(query)) {
        results.push({ type, id: record.id, label: record.invoiceNumber || record.name || record.partyName, detail: record.invoiceDate || record.mobile || record.status || '' });
      }
    }
  };
  add('sales.view', 'Sale invoice', 'sales', item => `${item.invoiceNumber} ${item.partyName}`);
  add('purchases.view', 'Purchase invoice', 'purchases', item => `${item.invoiceNumber} ${item.partyName}`);
  add('accounts', 'Party', 'parties', item => `${item.name} ${item.mobile || ''}`);
  res.json(results.slice(0, 50));
});
app.get('/api/dashboard', permit('dashboard'), (req, res) => {
  const from = req.query.from ? new Date(`${req.query.from}T00:00:00.000Z`) : new Date(new Date().toISOString().slice(0, 10));
  const to = req.query.to ? new Date(`${req.query.to}T23:59:59.999Z`) : new Date();
  const within = invoice => !invoice.voidedAt && new Date(invoice.invoiceDate) >= from && new Date(invoice.invoiceDate) <= to;
  const sales = store.read('sales'), purchases = store.read('purchases');
  const totals = accounting.calculateBalances(store, to.toISOString());
  res.json({
    salesTotal: accounting.sum(sales.filter(within).map(item => item.total)),
    purchasesTotal: accounting.sum(purchases.filter(within).map(item => item.total)),
    ...totals,
    todaySales: accounting.sum(sales.filter(i => i.invoiceDate === new Date().toISOString().slice(0, 10) && !i.voidedAt).map(i => i.total)),
    todayPurchases: accounting.sum(purchases.filter(i => i.invoiceDate === new Date().toISOString().slice(0, 10) && !i.voidedAt).map(i => i.total)),
    recentSales: sales.slice(-8).reverse(), recentPurchases: purchases.slice(-8).reverse(),
    journalPending: store.read('journal').filter(entry => entry.status === 'pending').length,
    notifications: store.read('notifications').filter(item => !item.read).length
  });
});

app.get('/api/parties', permit('accounts'), (_req, res) => res.json(store.read('parties')));
app.post('/api/parties', permit('parties.add'), async (req, res, next) => {
  try { res.status(201).json(await accounting.createParty(store, req.body, req.user)); } catch (e) { next(e); }
});
app.get('/api/sales', permit('sales.view'), (_req, res) => res.json(store.read('sales').slice().reverse()));
app.post('/api/sales', permit('sales.add'), async (req, res, next) => {
  try { res.status(201).json(await accounting.createInvoice(store, 'sales', req.body, req.user, transactionKey(req))); } catch (e) { next(e); }
});
app.get('/api/purchases', permit('purchases.view'), (_req, res) => res.json(store.read('purchases').slice().reverse()));
app.post('/api/purchases', permit('purchases.add'), async (req, res, next) => {
  try { res.status(201).json(await accounting.createInvoice(store, 'purchases', req.body, req.user, transactionKey(req))); } catch (e) { next(e); }
});
app.get('/api/payments', permit('payments'), (_req, res) => res.json(store.read('payments').slice().reverse()));
app.post('/api/payments', permit('payments'), async (req, res, next) => {
  try { res.status(201).json(await accounting.postPayment(store, req.body, req.user, transactionKey(req))); } catch (e) { next(e); }
});
app.post('/api/payments/:id/reverse', permit('payments'), adminOnly, async (req, res, next) => {
  try { res.json(await accounting.reversePayment(store, req.params.id, req.body.reason, req.user)); } catch (e) { next(e); }
});
app.get('/api/returns', permit('returns'), (_req, res) => res.json(store.read('returns').slice().reverse()));
app.post('/api/returns', permit('returns'), async (req, res, next) => {
  try { res.status(201).json(await accounting.createReturn(store, req.body, req.user, transactionKey(req))); } catch (e) { next(e); }
});
app.post('/api/returns/:id/reverse', permit('returns'), adminOnly, async (req, res, next) => {
  try { res.json(await accounting.reverseReturn(store, req.params.id, req.body.reason, req.user)); } catch (e) { next(e); }
});
app.get('/api/journal', permit('sales.view'), (_req, res) => res.json(store.read('journal').filter(entry => ['pending', 'overdue'].includes(entry.status)).map(entry => ({
  ...entry, invoice: store.read('sales').find(i => i.id === entry.invoiceId), party: store.read('parties').find(p => p.id === entry.partyId)
}))));
app.post('/api/journal/:id/post', permit('sales.edit'), adminOnly, async (req, res, next) => {
  try {
    const entries = store.read('journal'), entry = entries.find(item => item.id === req.params.id);
    if (!entry || entry.status !== 'pending') return res.status(409).json({ error: 'Journal entry is no longer eligible for posting' });
    const updated = { ...entry, status: 'posted', postedAt: new Date().toISOString(), postedBy: req.user.id };
    await store.transaction({
      journal: entries.map(item => item.id === entry.id ? updated : item),
      ledger: [...store.read('ledger'), { id: crypto.randomUUID(), partyId: entry.partyId, invoiceId: entry.invoiceId, type: 'sale-ledger-posted', amount: 0, date: updated.postedAt, workflowOnly: true }],
      audit: [...store.read('audit'), accounting.event(req.user, 'journal.ledger-posted', 'sale', entry.invoiceId, { reason: 'Idempotent workflow transition; receivable was recognized when sale was saved' })]
    });
    res.json(updated);
  } catch (e) { next(e); }
});
app.get('/api/ledger/:partyId', permit('accounts'), (req, res) => {
  const party = store.read('parties').find(item => item.id === req.params.partyId);
  if (!party) return res.status(404).json({ error: 'Party not found' });
  res.json(accounting.partyStatement(store, party));
});
app.get('/api/history', permit('history'), (_req, res) => res.json(store.read('audit').slice().reverse()));
app.get('/api/notifications', permit('notifications'), (_req, res) => res.json(store.read('notifications').slice().reverse()));
app.post('/api/notifications/:id/read', permit('notifications'), async (req, res, next) => {
  try {
    const notifications = store.read('notifications');
    const notification = notifications.find(item => item.id === req.params.id);
    if (!notification) return res.status(404).json({ error: 'Notification not found' });
    const updated = { ...notification, read: true, readAt: new Date().toISOString(), readBy: req.user.id };
    await store.transaction({
      notifications: notifications.map(item => item.id === notification.id ? updated : item),
      audit: [...store.read('audit'), accounting.event(req.user, 'notification.read', 'notification', notification.id)]
    });
    res.json(updated);
  } catch (e) { next(e); }
});
app.get('/api/backups', permit('backup'), adminOnly, async (_req, res, next) => {
  try { res.json(await backupService.listBackups(config.backupDirectory)); } catch (e) { next(e); }
});
app.post('/api/backups', permit('backup'), adminOnly, async (req, res, next) => {
  try { res.status(201).json(await backupService.createBackup(store, config.backupDirectory, req.user)); } catch (e) { next(e); }
});
app.get('/api/backups/:filename/verify', permit('backup'), adminOnly, async (req, res, next) => {
  try {
    const payload = await backupService.inspectBackup(config.backupDirectory, req.params.filename);
    res.json({ valid: true, createdAt: payload.createdAt, collections: Object.keys(payload.collections).length });
  } catch (e) { next(e); }
});
app.post('/api/backups/:filename/restore', permit('backup'), adminOnly, async (req, res, next) => {
  try {
    if (req.body.confirm !== true) return res.status(400).json({ error: 'Explicit restore confirmation is required' });
    res.json(await backupService.restoreBackup(store, config.backupDirectory, req.params.filename, req.user));
  } catch (e) { next(e); }
});
app.get('/api/settings', permit('settings'), (_req, res) => res.json(store.read('settings')[0] || {}));
app.put('/api/settings', permit('settings'), adminOnly, async (req, res, next) => {
  try {
    const current = store.read('settings')[0] || { id: 'general' };
    const updated = {
      ...current, autoLedgerPosting: Boolean(req.body.autoLedgerPosting),
      postingDelayHours: Math.max(1, Math.min(720, Number(req.body.postingDelayHours) || 24)),
      companyName: String(req.body.companyName || current.companyName || 'MASHALLAH AUTO SPARE PARTS').slice(0, 160),
      address: String(req.body.address || current.address || '').slice(0, 500),
      phone: String(req.body.phone || current.phone || '').slice(0, 40),
      currency: String(req.body.currency || current.currency || 'PKR').slice(0, 3).toUpperCase()
    };
    await store.transaction({ settings: [updated], audit: [...store.read('audit'), accounting.event(req.user, 'settings.updated', 'settings', 'general', { previousValues: current, newValues: updated })] });
    res.json(updated);
  } catch (e) { next(e); }
});
app.get('/api/reports/:type', permit('reports'), (req, res) => {
  const sources = { sales: 'sales', purchases: 'purchases', payments: 'payments', returns: 'returns', cashbook: 'cashbook', history: 'audit', journal: 'journal' };
  const collection = sources[req.params.type];
  if (req.params.type === 'receivables' || req.params.type === 'payables') {
    const field = req.params.type === 'receivables' ? 'receivable' : 'payable';
    const rows = store.read('parties').map(party => {
      const statement = accounting.partyStatement(store, party, req.query.to ? `${req.query.to}T23:59:59.999Z` : undefined);
      return { partyId: party.id, partyName: party.name, type: party.type, outstanding: statement[field] };
    }).filter(row => row.outstanding > 0);
    return res.json(rows);
  }
  if (!collection) return res.status(404).json({ error: 'Report is not available' });
  let rows = store.read(collection);
  if (req.query.from) rows = rows.filter(row => (row.invoiceDate || row.date || row.timestamp || '').slice(0, 10) >= req.query.from);
  if (req.query.to) rows = rows.filter(row => (row.invoiceDate || row.date || row.timestamp || '').slice(0, 10) <= req.query.to);
  res.json(rows);
});
app.get('/api/users', permit('users'), adminOnly, (_req, res) => res.json(store.read('users').map(userView)));
app.get('/api/permissions', permit('users'), adminOnly, (_req, res) => res.json(allPermissions));
app.post('/api/users', permit('users'), adminOnly, async (req, res, next) => {
  try {
    const username = String(req.body.username || '').trim(), password = String(req.body.password || '');
    if (!/^[a-zA-Z0-9._-]{3,40}$/.test(username) || password.length < 12 || store.read('users').some(u => u.username.toLowerCase() === username.toLowerCase())) {
      return res.status(400).json({ error: 'Provide a unique username and password of at least 12 characters' });
    }
    const role = req.body.role === 'Admin' ? 'Admin' : 'Employee';
    const permissions = role === 'Admin' ? allPermissions : Array.isArray(req.body.permissions) ? [...new Set(req.body.permissions.filter(p => allPermissions.includes(p)))] : [];
    const user = { id: crypto.randomUUID(), username, passwordHash: hashPassword(password), role, permissions, active: true, createdAt: new Date().toISOString() };
    await store.transaction({ users: [...store.read('users'), user], audit: [...store.read('audit'), accounting.event(req.user, 'user.created', 'user', user.id, { newValues: userView(user) })] });
    res.status(201).json(userView(user));
  } catch (e) { next(e); }
});
app.put('/api/users/:id', permit('users'), adminOnly, async (req, res, next) => {
  try {
    const users = store.read('users');
    const target = users.find(user => user.id === req.params.id);
    if (!target) return res.status(404).json({ error: 'User not found' });
    const username = req.body.username === undefined ? target.username : String(req.body.username).trim();
    if (!/^[a-zA-Z0-9._-]{3,40}$/.test(username) || users.some(user => user.id !== target.id && user.username.toLowerCase() === username.toLowerCase())) {
      return res.status(400).json({ error: 'Username must be unique and 3–40 characters' });
    }
    const role = req.body.role === undefined ? target.role : req.body.role;
    if (!['Admin', 'Employee'].includes(role)) return res.status(400).json({ error: 'Role must be Admin or Employee' });
    const active = req.body.active === undefined ? target.active : req.body.active;
    if (typeof active !== 'boolean') return res.status(400).json({ error: 'Active must be a boolean' });
    if ((!active || role !== 'Admin') && target.role === 'Admin' && users.filter(user => user.role === 'Admin' && user.active).length <= 1) {
      return res.status(409).json({ error: 'Cannot deactivate or demote the last active administrator' });
    }
    if (req.body.password !== undefined && String(req.body.password).length < 12) {
      return res.status(400).json({ error: 'Reset password must contain at least 12 characters' });
    }
    const permissions = req.body.permissions === undefined ? target.permissions : Array.isArray(req.body.permissions)
      ? [...new Set(req.body.permissions.filter(permission => allPermissions.includes(permission)))] : null;
    if (!permissions) return res.status(400).json({ error: 'Permissions must be an array' });
    const updated = {
      ...target, username, role, active, permissions,
      ...(req.body.password !== undefined ? { passwordHash: hashPassword(String(req.body.password)), passwordChangedAt: new Date().toISOString() } : {})
    };
    const auditPrevious = userView(target), auditNext = userView(updated);
    await store.transaction({
      users: users.map(user => user.id === target.id ? updated : user),
      audit: [...store.read('audit'), accounting.event(req.user, 'user.updated', 'user', target.id, { previousValues: auditPrevious, newValues: auditNext })]
    });
    res.json(userView(updated));
  } catch (e) { next(e); }
});

app.get('/api/health', (_req, res) => res.json({ status: 'ok', storage: 'local-json' }));
app.use('/api', (_req, res) => res.status(404).json({ error: 'Not found' }));
app.use(errorHandler);

async function runScheduler() {
  await accounting.processJournal(store);
}

async function start() {
  if (config.port < 1 || config.port > 65535) throw new Error('PORT must be between 1 and 65535');
  await store.initialize();
  const sessionSecret = await config.loadSessionSecret();
  await sessionStore.initialize();
  sessionMiddleware = session({
    name: 'mashallah.sid', secret: sessionSecret, store: sessionStore,
    resave: false, saveUninitialized: false,
    cookie: { httpOnly: true, sameSite: 'strict', secure: config.cookieSecure, maxAge: 8 * 60 * 60 * 1000 }
  });
  app.set('trust proxy', false);
  await runScheduler();
  setInterval(() => runScheduler().catch(error => console.error(`Scheduler failed: ${error.message}`)), 60_000).unref();
  const server = app.listen(config.port, config.host, () => {
    console.log(`MASHALLAH AUTO SPARE PARTS listening on http://${config.host}:${config.port}`);
    if (store.read('users').length === 0) console.log('Initial administrator setup is available at /');
  });
  return server;
}

if (require.main === module) {
  start().catch(error => { console.error(`Startup failed: ${error.message}`); process.exitCode = 1; });
}

module.exports = { app, store, start, hashPassword, verifyPassword, allPermissions };

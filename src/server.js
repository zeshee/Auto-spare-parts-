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
const operations = require('./services/operations');
const { createPrinterService } = require('./services/printer');

const app = express();
const store = new JsonStore(config.dataDirectory);
const sessionStore = new JsonSessionStore(config.dataDirectory);
const printerService = createPrinterService();
let sessionMiddleware;
const allPermissions = [
  'dashboard', 'sales.add', 'sales.view', 'sales.edit', 'sales.void',
  'purchases.add', 'purchases.view', 'purchases.edit', 'purchases.void',
  'accounts', 'parties.add', 'payments', 'returns', 'reports', 'users',
  'notifications', 'settings', 'backup', 'history', 'expenses', 'employees', 'payroll'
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
function validateCompanyLogo(value) {
  if (value === '') return '';
  if (typeof value !== 'string' || value.length > 700_000) {
    throw Object.assign(new Error('Company logo must be an image smaller than 500 KB'), { status: 400 });
  }
  const match = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
  if (!match) throw Object.assign(new Error('Company logo must be a PNG, JPEG, or WebP image'), { status: 400 });
  const bytes = Buffer.from(match[2], 'base64');
  if (bytes.toString('base64') !== match[2]) throw Object.assign(new Error('Company logo encoding is invalid'), { status: 400 });
  if (bytes.length > 512 * 1024) throw Object.assign(new Error('Company logo must be smaller than 500 KB'), { status: 400 });
  const valid = match[1] === 'png'
    ? bytes.length >= 24 && bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) &&
      bytes.toString('ascii', 12, 16) === 'IHDR' && bytes.readUInt32BE(16) > 0 && bytes.readUInt32BE(20) > 0 &&
      bytes.readUInt32BE(16) <= 2048 && bytes.readUInt32BE(20) <= 2048
    : match[1] === 'jpeg'
      ? bytes.length >= 4 && bytes[0] === 255 && bytes[1] === 216 && bytes.at(-2) === 255 && bytes.at(-1) === 217
      : bytes.length >= 12 && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP';
  if (!valid) throw Object.assign(new Error('Company logo file signature or dimensions are invalid'), { status: 400 });
  return value;
}
const userView = user => ({ id: user.id, username: user.username, role: user.role, permissions: user.permissions, active: user.active });
const userHas = (user, permission) => user && (user.role === 'Admin' || user.permissions.includes(permission));
const currencyCode = value => ['PKR', 'USD'].includes(value) ? value : 'PKR';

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
function isValidDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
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
      settings: [{
        id: 'general', companyName: 'MASHALLAH AUTO SPARE PARTS',
        salesInvoicePrefix: 'SAL', purchaseInvoicePrefix: 'PUR',
        autoLedgerPosting: true, postingDelayHours: 24, backupIntervalHours: 24, backupRetentionCount: 30
      }],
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
  const currency = currencyCode(store.read('settings')[0]?.currency);
  res.json({ setupRequired: store.read('users').length === 0, user: user ? userView(user) : null, csrfToken: user ? req.session.csrfToken : null, currency });
});

app.use('/api', auth, csrf);
app.get('/api/company-profile', (req, res) => {
  if (!userHas(req.user, 'sales.view') && !userHas(req.user, 'purchases.view') && !userHas(req.user, 'reports')) {
    return res.status(403).json({ error: 'Permission denied' });
  }
  const settings = store.read('settings')[0] || {};
  res.json({
    companyName: settings.companyName || 'MASHALLAH AUTO SPARE PARTS',
    phone: settings.phone || '',
    address: settings.address || '',
    currency: currencyCode(settings.currency),
    companyLogo: settings.companyLogo || ''
  });
});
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
  const fromDate = String(req.query.from || new Date().toISOString().slice(0, 10));
  const toDate = String(req.query.to || new Date().toISOString().slice(0, 10));
  if (!isValidDate(fromDate) || !isValidDate(toDate) || fromDate > toDate) {
    return res.status(400).json({ error: 'Dashboard dates must be valid and the start date must not follow the end date' });
  }
  const from = new Date(`${fromDate}T00:00:00.000Z`);
  const to = new Date(`${toDate}T23:59:59.999Z`);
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
    recentPayments: store.read('payments').slice(-8).reverse(),
    journalPending: store.read('journal').filter(entry => entry.status === 'pending').length,
    notifications: store.read('notifications').filter(item => !item.read).length
  });
});

app.get('/api/parties', permit('accounts'), (_req, res) => res.json(store.read('parties')));
app.post('/api/parties', permit('parties.add'), async (req, res, next) => {
  try { res.status(201).json(await accounting.createParty(store, req.body, req.user)); } catch (e) { next(e); }
});
app.get('/api/financial-accounts', permit('accounts'), (_req, res) => res.json(accounting.financialAccountStatements(store)));
app.post('/api/financial-accounts', permit('settings'), adminOnly, async (req, res, next) => {
  try { res.status(201).json(await accounting.createFinancialAccount(store, req.body, req.user)); } catch (e) { next(e); }
});
app.post('/api/financial-accounts/transfers', permit('payments'), async (req, res, next) => {
  try {
    const transferId = await accounting.transferFunds(store, req.body, req.user, transactionKey(req));
    res.status(201).json({ transferId });
  } catch (e) { next(e); }
});
app.post('/api/financial-accounts/:id/reconcile', permit('accounts'), adminOnly, async (req, res, next) => {
  try { res.status(201).json(await accounting.reconcileFinancialAccount(store, req.params.id, req.body, req.user)); } catch (e) { next(e); }
});
app.get('/api/expense-categories', permit('expenses'), (_req, res) => res.json(store.read('expenseCategories').filter(category => category.active)));
app.post('/api/expense-categories', permit('expenses'), adminOnly, async (req, res, next) => {
  try { res.status(201).json(await operations.createExpenseCategory(store, req.body, req.user)); } catch (e) { next(e); }
});
app.get('/api/expenses', permit('expenses'), (_req, res) => res.json(store.read('expenses').slice().reverse()));
app.post('/api/expenses', permit('expenses'), async (req, res, next) => {
  try { res.status(201).json(await operations.createExpense(store, req.body, req.user, transactionKey(req))); } catch (e) { next(e); }
});
app.post('/api/expenses/:id/reverse', permit('expenses'), adminOnly, async (req, res, next) => {
  try { res.json(await operations.reverseExpense(store, req.params.id, req.body.reason, req.user)); } catch (e) { next(e); }
});
app.get('/api/employees', permit('employees'), (_req, res) => res.json(store.read('employees')));
app.post('/api/employees', permit('employees'), adminOnly, async (req, res, next) => {
  try { res.status(201).json(await operations.createEmployee(store, req.body, req.user)); } catch (e) { next(e); }
});
app.put('/api/employees/:id', permit('employees'), adminOnly, async (req, res, next) => {
  try { res.json(await operations.updateEmployee(store, req.params.id, req.body, req.user)); } catch (e) { next(e); }
});
app.get('/api/payroll', permit('payroll'), (_req, res) => res.json(store.read('payroll').slice().reverse()));
app.post('/api/payroll', permit('payroll'), async (req, res, next) => {
  try { res.status(201).json(await operations.createPayrollRecord(store, req.body, req.user, transactionKey(req))); } catch (e) { next(e); }
});
app.post('/api/payroll/:id/reverse', permit('payroll'), adminOnly, async (req, res, next) => {
  try { res.json(await operations.reversePayrollRecord(store, req.params.id, req.body.reason, req.user)); } catch (e) { next(e); }
});
app.get('/api/sales', permit('sales.view'), (_req, res) => res.json(store.read('sales').slice().reverse()));
app.post('/api/sales', permit('sales.add'), async (req, res, next) => {
  try { res.status(201).json(await accounting.createInvoice(store, 'sales', req.body, req.user, transactionKey(req))); } catch (e) { next(e); }
});
app.put('/api/sales/:id', permit('sales.edit'), async (req, res, next) => {
  try { res.json(await accounting.editInvoice(store, 'sales', req.params.id, req.body, req.user)); } catch (e) { next(e); }
});
app.post('/api/sales/:id/void', permit('sales.void'), adminOnly, async (req, res, next) => {
  try { res.json(await accounting.voidInvoice(store, 'sales', req.params.id, req.body.reason, req.user)); } catch (e) { next(e); }
});
app.get('/api/purchases', permit('purchases.view'), (_req, res) => res.json(store.read('purchases').slice().reverse()));
app.post('/api/purchases', permit('purchases.add'), async (req, res, next) => {
  try { res.status(201).json(await accounting.createInvoice(store, 'purchases', req.body, req.user, transactionKey(req))); } catch (e) { next(e); }
});
app.put('/api/purchases/:id', permit('purchases.edit'), async (req, res, next) => {
  try { res.json(await accounting.editInvoice(store, 'purchases', req.params.id, req.body, req.user)); } catch (e) { next(e); }
});
app.post('/api/purchases/:id/void', permit('purchases.void'), adminOnly, async (req, res, next) => {
  try { res.json(await accounting.voidInvoice(store, 'purchases', req.params.id, req.body.reason, req.user)); } catch (e) { next(e); }
});
app.get('/api/printers', permit('settings'), adminOnly, async (_req, res, next) => {
  try { res.json({ available: process.platform === 'win32', printers: await printerService.listPrinters() }); } catch (e) { next(e); }
});
app.post('/api/printers/test', permit('settings'), adminOnly, async (req, res, next) => {
  try {
    const settings = store.read('settings')[0] || {};
    const printerName = req.body.printerName || settings.printerName;
    res.json(await printerService.testPrinter(printerName, settings));
  } catch (e) { next(e); }
});
for (const [collection, permission] of [['sales', 'sales.view'], ['purchases', 'purchases.view']]) {
  app.post(`/api/${collection}/:id/print`, permit(permission), adminOnly, async (req, res, next) => {
    try {
      const invoiceId = String(req.params.id || '');
      if (invoiceId.length > 64 || !/^[a-zA-Z0-9-]+$/.test(invoiceId)) {
        return res.status(400).json({ error: 'Invoice ID is invalid' });
      }
      const invoice = store.read(collection).find(item => item.id === invoiceId && !item.voidedAt);
      if (!invoice) return res.status(404).json({ error: 'Invoice not found' });
      const settings = store.read('settings')[0] || {};
      if (!settings.printerName) return res.status(409).json({ error: 'Select and save a host printer in Settings first' });
      const result = await printerService.printInvoice(invoice, settings, settings.printerName);
      await store.transaction({
        audit: [...store.read('audit'), accounting.event(req.user, 'invoice.host-printed', collection, invoice.id, {
          printerName: settings.printerName, invoiceNumber: invoice.invoiceNumber
        })]
      });
      res.json(result);
    } catch (e) { next(e); }
  });
}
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
app.get('/api/exchanges', permit('returns'), (_req, res) => res.json(store.read('exchanges').slice().reverse()));
app.post('/api/exchanges', permit('returns'), async (req, res, next) => {
  try { res.status(201).json(await accounting.createExchange(store, req.body, req.user, transactionKey(req))); } catch (e) { next(e); }
});
app.post('/api/exchanges/:id/reverse', permit('returns'), adminOnly, async (req, res, next) => {
  try { res.json(await accounting.reverseExchange(store, req.params.id, req.body.reason, req.user)); } catch (e) { next(e); }
});
app.get('/api/journal', permit('sales.view'), (_req, res) => res.json(store.read('journal').filter(entry => ['pending', 'overdue'].includes(entry.status)).map(entry => ({
  ...entry, invoice: store.read('sales').find(i => i.id === entry.invoiceId),
  party: store.read('parties').find(p => p.id === entry.partyId),
  linkedParty: entry.linkedPartyId ? store.read('parties').find(p => p.id === entry.linkedPartyId) : null
}))));
app.post('/api/journal/:id/link', permit('sales.edit'), adminOnly, async (req, res, next) => {
  try { res.json(await accounting.linkJournalEntry(store, req.params.id, req.body.partyId, req.user)); } catch (e) { next(e); }
});
app.post('/api/journal/:id/post', permit('sales.edit'), adminOnly, async (req, res, next) => {
  try { res.json(await accounting.postJournalEntry(store, req.params.id, req.user)); } catch (e) { next(e); }
});
app.get('/api/ledger/:partyId', permit('accounts'), (req, res) => {
  const party = store.read('parties').find(item => item.id === req.params.partyId);
  if (!party) return res.status(404).json({ error: 'Party not found' });
  const from = String(req.query.from || ''), to = String(req.query.to || '');
  if ((from && !isValidDate(from)) || (to && !isValidDate(to)) || (from && to && from > to)) {
    return res.status(400).json({ error: 'Ledger dates must be valid and the start date must not follow the end date' });
  }
  res.json(accounting.partyStatement(store, party, to ? `${to}T23:59:59.999Z` : undefined, from || undefined));
});
app.get('/api/history', permit('history'), (req, res) => {
  const from = String(req.query.from || ''), to = String(req.query.to || '');
  const query = String(req.query.q || '').trim().toLowerCase();
  const action = String(req.query.action || '').trim().toLowerCase();
  const entityType = String(req.query.entityType || '').trim().toLowerCase();
  if ((from && !isValidDate(from)) || (to && !isValidDate(to)) || (from && to && from > to)) {
    return res.status(400).json({ error: 'History dates must be valid and the start date must not follow the end date' });
  }
  if (query.length > 100 || action.length > 80 || entityType.length > 80) {
    return res.status(400).json({ error: 'History filters are too long' });
  }
  const rows = store.read('audit').slice().reverse()
    .filter(row => {
      const date = String(row.timestamp || '').slice(0, 10);
      return (!from || date >= from) && (!to || date <= to);
    })
    .filter(row => !action || String(row.action || '').toLowerCase() === action)
    .filter(row => !entityType || String(row.entityType || '').toLowerCase() === entityType)
    .filter(row => !query || [row.username, row.action, row.entityType, row.entityId]
      .some(value => String(value || '').toLowerCase().includes(query)));
  res.json(rows);
});
app.get('/api/notifications', permit('notifications'), (req, res) => {
  const from = String(req.query.from || ''), to = String(req.query.to || '');
  const query = String(req.query.q || '').trim().toLowerCase();
  const type = String(req.query.type || '').trim().toLowerCase();
  const unread = String(req.query.unread || '');
  if ((from && !isValidDate(from)) || (to && !isValidDate(to)) || (from && to && from > to)) {
    return res.status(400).json({ error: 'Notification dates must be valid and the start date must not follow the end date' });
  }
  if (query.length > 100 || type.length > 80 || (unread && !['true', 'false'].includes(unread))) {
    return res.status(400).json({ error: 'Notification filters are invalid or too long' });
  }
  const rows = store.read('notifications').slice().reverse()
    .filter(row => {
      const date = String(row.createdAt || '').slice(0, 10);
      return (!from || date >= from) && (!to || date <= to);
    })
    .filter(row => !type || String(row.type || '').toLowerCase() === type)
    .filter(row => !unread || row.read === (unread === 'false'))
    .filter(row => !query || [row.message, row.type, row.entityId]
      .some(value => String(value || '').toLowerCase().includes(query)));
  res.json(rows);
});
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
  try {
    const backup = await store.exclusive(async () => {
      const settings = store.read('settings')[0] || {};
      return backupService.createBackup(store, config.backupDirectory, req.user, settings.backupRetentionCount || 30);
    });
    res.status(201).json(backup);
  } catch (e) { next(e); }
});
app.get('/api/backups/:filename/verify', permit('backup'), adminOnly, async (req, res, next) => {
  try {
    const payload = await backupService.inspectBackup(config.backupDirectory, req.params.filename);
    res.json({
      valid: true, createdAt: payload.createdAt, collections: Object.keys(payload.collections).length,
      checksum: payload.checksum
    });
  } catch (e) { next(e); }
});
app.post('/api/backups/:filename/restore', permit('backup'), adminOnly, async (req, res, next) => {
  try {
    if (req.body.confirm !== true) return res.status(400).json({ error: 'Explicit restore confirmation is required' });
    res.json(await store.exclusive(() => backupService.restoreBackup(store, config.backupDirectory, req.params.filename, req.user)));
  } catch (e) { next(e); }
});
app.get('/api/settings', permit('settings'), (_req, res) => res.json(store.read('settings')[0] || {}));
app.put('/api/settings', permit('settings'), adminOnly, async (req, res, next) => {
  try {
    const updated = await store.exclusive(async () => {
      const current = store.read('settings')[0] || { id: 'general' };
      if (typeof req.body.autoLedgerPosting !== 'boolean') {
        throw Object.assign(new Error('Automatic ledger posting must be a boolean'), { status: 400 });
      }
      const postingDelayHours = Number(req.body.postingDelayHours);
      if (!Number.isInteger(postingDelayHours) || postingDelayHours < 1 || postingDelayHours > 720) {
        throw Object.assign(new Error('Posting delay must be a whole number between 1 and 720 hours'), { status: 400 });
      }
      const backupIntervalHours = Number(req.body.backupIntervalHours ?? current.backupIntervalHours ?? 24);
      const backupRetentionCount = Number(req.body.backupRetentionCount ?? current.backupRetentionCount ?? 30);
      if (!Number.isInteger(backupIntervalHours) || backupIntervalHours < 1 || backupIntervalHours > 720) {
        throw Object.assign(new Error('Automatic backup interval must be a whole number between 1 and 720 hours'), { status: 400 });
      }
      if (!Number.isInteger(backupRetentionCount) || backupRetentionCount < 1 || backupRetentionCount > 365) {
        throw Object.assign(new Error('Backup retention must be a whole number between 1 and 365 copies'), { status: 400 });
      }
      const salesInvoicePrefix = String(req.body.salesInvoicePrefix ?? current.salesInvoicePrefix ?? 'SAL').trim().toUpperCase();
      const purchaseInvoicePrefix = String(req.body.purchaseInvoicePrefix ?? current.purchaseInvoicePrefix ?? 'PUR').trim().toUpperCase();
      if (!/^[A-Z0-9]{2,8}$/.test(salesInvoicePrefix) || !/^[A-Z0-9]{2,8}$/.test(purchaseInvoicePrefix) ||
          salesInvoicePrefix === purchaseInvoicePrefix) {
        throw Object.assign(new Error('Sales and purchase invoice prefixes must be different 2–8 character letters/numbers'), { status: 400 });
      }
      let printerName = current.printerName || '';
      if (req.body.printerName !== undefined) {
        if (typeof req.body.printerName !== 'string' || req.body.printerName.length > 256) {
          throw Object.assign(new Error('Printer name is invalid'), { status: 400 });
        }
        printerName = req.body.printerName.trim();
        if (printerName && printerName !== current.printerName && !(await printerService.listPrinters()).includes(printerName)) {
          throw Object.assign(new Error('Select an installed printer from this Windows host'), { status: 400 });
        }
      }
      const companyLogo = req.body.companyLogo === undefined
        ? current.companyLogo || '' : validateCompanyLogo(req.body.companyLogo);
      const currency = String(req.body.currency || current.currency || 'PKR').trim().toUpperCase();
      if (!['PKR', 'USD'].includes(currency)) {
        throw Object.assign(new Error('Currency must be PKR or USD'), { status: 400 });
      }
      const next = {
        ...current, autoLedgerPosting: req.body.autoLedgerPosting,
        postingDelayHours, backupIntervalHours, backupRetentionCount, printerName,
        salesInvoicePrefix, purchaseInvoicePrefix,
        companyLogo,
        companyName: String(req.body.companyName || current.companyName || 'MASHALLAH AUTO SPARE PARTS').slice(0, 160),
        address: String(req.body.address || current.address || '').slice(0, 500),
        phone: String(req.body.phone || current.phone || '').slice(0, 40),
        currency
      };
      await store.transaction({
        settings: [next],
        notifications: [...store.read('notifications'), accounting.notification(
          'settings-updated', 'general', `Business settings were updated by ${req.user.username}`, new Date().toISOString()
        )],
        audit: [...store.read('audit'), accounting.event(req.user, 'settings.updated', 'settings', 'general', { previousValues: current, newValues: next })]
      });
      return next;
    });
    res.json(updated);
  } catch (e) { next(e); }
});
app.get('/api/reports/:type', permit('reports'), (req, res) => {
  if (req.params.type === 'expenses' && !userHas(req.user, 'expenses')) {
    return res.status(403).json({ error: 'Permission denied' });
  }
  if (req.params.type === 'payroll' && !userHas(req.user, 'payroll')) {
    return res.status(403).json({ error: 'Permission denied' });
  }
  const from = String(req.query.from || ''), to = String(req.query.to || '');
  if ((from && !isValidDate(from)) || (to && !isValidDate(to)) || (from && to && from > to)) {
    return res.status(400).json({ error: 'Report dates must be valid and the start date must not follow the end date' });
  }
  if (['trial-balance', 'profit-loss', 'balance-sheet'].includes(req.params.type)) {
    if (req.params.type === 'trial-balance') return res.json(accounting.trialBalance(store, to || undefined));
    if (req.params.type === 'profit-loss') return res.json(accounting.profitAndLoss(store, from || undefined, to || undefined));
    return res.json(accounting.balanceSheet(store, to || undefined));
  }
  if (req.params.type === 'cashbook' || req.params.type === 'bankbook') {
    const accountType = req.params.type === 'cashbook' ? 'cash' : 'bank';
    const accounts = accounting.financialAccountStatements(store, to ? `${to}T23:59:59.999Z` : undefined)
      .filter(account => account.type === accountType);
    const rows = accounts.flatMap(account => account.records
      .filter(row => !from || row.date.slice(0, 10) >= from)
      .map(row => ({ ...row, accountName: account.name })))
      .sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
    return res.json(rows);
  }
  const sources = { sales: 'sales', purchases: 'purchases', payments: 'payments', returns: 'returns', exchanges: 'exchanges', expenses: 'expenses', payroll: 'payroll', history: 'audit', journal: 'journal' };
  const collection = sources[req.params.type];
  if (req.params.type === 'receivables' || req.params.type === 'payables') {
    const field = req.params.type === 'receivables' ? 'receivable' : 'payable';
    const rows = store.read('parties').map(party => {
      const statement = accounting.partyStatement(store, party, to ? `${to}T23:59:59.999Z` : undefined);
      return { partyId: party.id, partyName: party.name, type: party.type, outstanding: statement[field] };
    }).filter(row => row.outstanding > 0);
    return res.json(rows);
  }
  if (!collection) return res.status(404).json({ error: 'Report is not available' });
  let rows = store.read(collection);
  if (from) rows = rows.filter(row => (row.invoiceDate || row.date || row.timestamp || '').slice(0, 10) >= from);
  if (to) rows = rows.filter(row => (row.invoiceDate || row.date || row.timestamp || '').slice(0, 10) <= to);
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
    await store.transaction({
      users: [...store.read('users'), user],
      notifications: [...store.read('notifications'), accounting.notification(
        'user-created', user.id, `${role} account ${username} was created`, user.createdAt
      )],
      audit: [...store.read('audit'), accounting.event(req.user, 'user.created', 'user', user.id, { newValues: userView(user) })]
    });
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
      notifications: [...store.read('notifications'), accounting.notification(
        'user-updated', target.id, `Account ${username} was updated`, new Date().toISOString()
      )],
      audit: [...store.read('audit'), accounting.event(req.user, 'user.updated', 'user', target.id, { previousValues: auditPrevious, newValues: auditNext })]
    });
    const securityChanged = !updated.active || updated.role !== target.role ||
      JSON.stringify(updated.permissions) !== JSON.stringify(target.permissions) ||
      updated.passwordHash !== target.passwordHash;
    if (securityChanged) await sessionStore.revokeUserSessions(target.id);
    res.json(userView(updated));
  } catch (e) { next(e); }
});

app.get('/api/health', (_req, res) => res.json({ status: 'ok', storage: 'local-json' }));
app.use('/api', (_req, res) => res.status(404).json({ error: 'Not found' }));
app.use(errorHandler);

let schedulerRunning = false;
async function runScheduler() {
  if (schedulerRunning) return false;
  schedulerRunning = true;
  try {
    await accounting.processJournal(store);
    await backupService.runScheduledBackup(store, config.backupDirectory);
    return true;
  } finally {
    schedulerRunning = false;
  }
}

async function start() {
  if (config.port < 1 || config.port > 65535) throw new Error('PORT must be between 1 and 65535');
  await store.initialize();
  await accounting.ensureDefaultFinancialAccounts(store);
  await accounting.ensureAccountingEntries(store);
  await operations.ensureDefaultExpenseCategories(store);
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

const crypto = require('node:crypto');

const id = () => crypto.randomUUID();
const money = value => Math.round((Number(value) + Number.EPSILON) * 100) / 100;
const sum = values => money(values.reduce((total, value) => total + Number(value || 0), 0));
const amount = (value, label = 'Amount') => {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) throw Object.assign(new Error(`${label} must be a non-negative number`), { status: 400 });
  return money(parsed);
};
const itemize = items => {
  if (!Array.isArray(items) || items.length === 0 || items.length > 100) throw Object.assign(new Error('Add between 1 and 100 items'), { status: 400 });
  return items.map(item => {
    const name = String(item.name || '').trim();
    const quantity = Number(item.quantity);
    const rate = amount(item.rate, 'Rate');
    if (!name || name.length > 200 || !Number.isFinite(quantity) || quantity <= 0) {
      throw Object.assign(new Error('Each item needs a name and a positive quantity'), { status: 400 });
    }
    const total = quantity * rate;
    if (!Number.isFinite(total)) throw Object.assign(new Error('Item total is outside the supported range'), { status: 400 });
    return { name, quantity, rate, total: money(total) };
  });
};
const event = (user, action, entityType, entityId, details = {}) => ({
  id: id(), timestamp: new Date().toISOString(), userId: user.id, username: user.username,
  action, entityType, entityId, ...details
});
const notification = (type, entityId, message, createdAt) => ({
  id: id(), type, entityId, message: String(message).slice(0, 300), createdAt, read: false
});
const invoiceNumber = (prefix, sequence) => `${prefix}-${new Date().toISOString().slice(0, 10).replaceAll('-', '')}-${String(sequence).padStart(4, '0')}`;
const configuredInvoicePrefix = (store, type) => {
  const fallback = type === 'sales' ? 'SAL' : 'PUR';
  const value = store.read('settings')[0]?.[type === 'sales' ? 'salesInvoicePrefix' : 'purchaseInvoicePrefix'];
  return typeof value === 'string' && /^[A-Z0-9]{2,8}$/.test(value) ? value : fallback;
};

async function ensureDefaultFinancialAccounts(store) {
  const accounts = store.read('financialAccounts');
  const cashId = 'default-cash';
  const bankId = 'default-bank';
  const nextAccounts = accounts.slice();
  if (!nextAccounts.some(account => account.id === cashId)) {
    nextAccounts.push({ id: cashId, name: 'Cash', type: 'cash', active: true, isDefault: true, createdAt: new Date().toISOString(), createdBy: 'system' });
  }
  if (!nextAccounts.some(account => account.id === bankId)) {
    nextAccounts.push({ id: bankId, name: 'Bank', type: 'bank', active: true, isDefault: true, createdAt: new Date().toISOString(), createdBy: 'system' });
  }
  const previousCashbook = store.read('cashbook');
  const hadLegacyEntries = previousCashbook.some(entry => !entry.accountId);
  const cashbook = previousCashbook.map(entry => entry.accountId ? entry : {
    ...entry, accountId: entry.type === 'bank' ? bankId : cashId
  });
  if (nextAccounts.length !== accounts.length || hadLegacyEntries) {
    await store.transaction({ financialAccounts: nextAccounts, cashbook });
  }
}

function resolveFinancialAccount(store, accountId, method = 'cash') {
  const type = method === 'bank' ? 'bank' : 'cash';
  const accounts = store.read('financialAccounts');
  const account = accountId
    ? accounts.find(item => item.id === accountId)
    : accounts.find(item => item.id === `default-${type}` && item.active) || accounts.find(item => item.type === type && item.active);
  if (!account || !account.active || account.type !== type) {
    throw Object.assign(new Error(`Select an active ${type} account`), { status: 400 });
  }
  return account;
}

function signedAmount(value, label) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) throw Object.assign(new Error(`${label} must be a finite number`), { status: 400 });
  return money(parsed);
}

function accountingLine(accountType, side, value, references = {}) {
  const lineAmount = amount(value, 'Journal line amount');
  if (lineAmount <= 0 || !['debit', 'credit'].includes(side)) {
    throw Object.assign(new Error('Accounting lines require a positive amount and debit or credit side'), { status: 400 });
  }
  return {
    accountType, ...references,
    debit: side === 'debit' ? lineAmount : 0,
    credit: side === 'credit' ? lineAmount : 0
  };
}

function accountingEntry(user, sourceType, sourceId, date, description, lines) {
  const debit = sum(lines.map(line => line.debit));
  const credit = sum(lines.map(line => line.credit));
  if (lines.length < 2 || debit <= 0 || debit !== credit) {
    throw new Error(`Unbalanced accounting entry for ${sourceType}:${sourceId}`);
  }
  return {
    id: id(), transactionId: id(), sourceType, sourceId, date: new Date(date).toISOString(),
    description: String(description || '').slice(0, 240), createdAt: new Date().toISOString(),
    createdBy: user.id, username: user.username, lines
  };
}

function validateAccountingEntries(entries) {
  for (const entry of entries) {
    if (!entry.id || !entry.sourceType || !entry.sourceId || !Array.isArray(entry.lines) || entry.lines.length < 2) {
      throw new Error('Accounting journal contains an invalid entry');
    }
    let debit = 0, credit = 0;
    for (const line of entry.lines) {
      if (!line.accountType || !Number.isFinite(line.debit) || !Number.isFinite(line.credit) ||
          line.debit < 0 || line.credit < 0 || (line.debit > 0) === (line.credit > 0)) {
        throw new Error(`Accounting journal entry ${entry.id} contains an invalid line`);
      }
      debit = money(debit + line.debit);
      credit = money(credit + line.credit);
    }
    if (debit <= 0 || debit !== credit) throw new Error(`Accounting journal entry ${entry.id} is unbalanced`);
  }
}

function reversedAccountingEntry(store, sourceType, sourceId, user, date, reason) {
  const original = store.read('accountingEntries').filter(entry => entry.sourceType === sourceType && entry.sourceId === sourceId).at(-1);
  if (!original) throw Object.assign(new Error('Original accounting entry is missing; reversal cannot be posted safely'), { status: 409 });
  return accountingEntry(user, `${sourceType}.reversal`, sourceId, date, reason,
    original.lines.map(line => ({ ...line, debit: line.credit, credit: line.debit })));
}

function partyOpeningPosting(party, opening, direction, sourceId, date, user) {
  const accountType = party.type === 'both'
    ? (direction === 'debit' ? 'accounts-receivable' : 'accounts-payable')
    : party.type === 'customer'
      ? (direction === 'debit' ? 'accounts-receivable' : 'customer-advances')
      : (direction === 'credit' ? 'accounts-payable' : 'supplier-advances');
  return accountingEntry(user, 'party.opening', sourceId, date, 'Party opening balance', [
    accountingLine(accountType, direction, opening, { partyId: party.id }),
    accountingLine('opening-equity', direction === 'debit' ? 'credit' : 'debit', opening)
  ]);
}

function invoicePosting(invoice, user) {
  return accountingEntry(user, `${invoice.type}.invoice`, invoice.id, invoice.invoiceDate, `${invoice.type} invoice ${invoice.invoiceNumber}`,
    invoice.type === 'sales'
      ? [accountingLine('accounts-receivable', 'debit', invoice.total, { partyId: invoice.partyId }), accountingLine('sales-revenue', 'credit', invoice.total)]
      : [accountingLine('purchases-expense', 'debit', invoice.total), accountingLine('accounts-payable', 'credit', invoice.total, { partyId: invoice.partyId })]);
}

function paymentPosting(payment, user, date = payment.date, isReversal = false) {
  const allocations = Array.isArray(payment.allocations) ? payment.allocations : [];
  const allocated = sum(allocations.map(allocation => allocation.amount));
  const unallocated = money(payment.amount - allocated);
  const method = payment.method === 'bank' ? 'bank' : 'cash';
  const accountId = payment.accountId || `default-${method}`;
  let lines;
  if (payment.direction === 'receipt') {
    lines = [
      accountingLine(method, 'debit', payment.amount, { accountId }),
      ...allocations.map(allocation => accountingLine('accounts-receivable', 'credit', allocation.amount, { partyId: payment.partyId }))
    ];
    if (unallocated > 0) lines.push(accountingLine('customer-advances', 'credit', unallocated, { partyId: payment.partyId }));
  } else {
    lines = [
      ...allocations.map(allocation => accountingLine('accounts-payable', 'debit', allocation.amount, { partyId: payment.partyId }))
    ];
    if (unallocated > 0) lines.push(accountingLine('supplier-advances', 'debit', unallocated, { partyId: payment.partyId }));
    lines.push(accountingLine(method, 'credit', payment.amount, { accountId }));
  }
  if (isReversal) lines = lines.map(line => ({ ...line, debit: line.credit, credit: line.debit }));
  return accountingEntry(user, isReversal ? 'payment.reversal' : 'payment', payment.id, date, isReversal ? 'Payment reversal' : payment.reference || payment.direction, lines);
}

function returnPosting(entry, user, date = entry.date, isReversal = false) {
  let lines;
  if (entry.kind === 'sales-return') {
    lines = entry.disposition === 'refund'
      ? [accountingLine('sales-returns', 'debit', entry.total), accountingLine(entry.method === 'bank' ? 'bank' : 'cash', 'credit', entry.total, { accountId: entry.accountId || `default-${entry.method || 'cash'}` })]
      : [accountingLine('sales-returns', 'debit', entry.total), accountingLine('accounts-receivable', 'credit', entry.total, { partyId: entry.partyId })];
  } else {
    lines = entry.disposition === 'refund'
      ? [accountingLine(entry.method === 'bank' ? 'bank' : 'cash', 'debit', entry.total, { accountId: entry.accountId || `default-${entry.method || 'cash'}` }), accountingLine('purchase-returns', 'credit', entry.total)]
      : [accountingLine('accounts-payable', 'debit', entry.total, { partyId: entry.partyId }), accountingLine('purchase-returns', 'credit', entry.total)];
  }
  if (isReversal) lines = lines.map(line => ({ ...line, debit: line.credit, credit: line.debit }));
  return accountingEntry(user, isReversal ? 'return.reversal' : 'return', entry.id, date, isReversal ? 'Return reversal' : entry.reason, lines);
}

async function ensureAccountingEntries(store) {
  const existingEntries = store.read('accountingEntries');
  if (existingEntries.length) {
    validateAccountingEntries(existingEntries);
    return false;
  }
  const migrationUser = { id: 'system:migration', username: 'migration' };
  const entries = [];
  for (const party of store.read('parties')) {
    const opening = store.read('ledger').find(row => row.partyId === party.id && row.type === 'opening-balance');
    if (opening && opening.amount > 0) entries.push(partyOpeningPosting(party, opening.amount, opening.direction, opening.id, opening.date, migrationUser));
  }
  for (const invoice of [...store.read('sales'), ...store.read('purchases')]) {
    if (!invoice.voidedAt) entries.push(invoicePosting(invoice, migrationUser));
  }
  for (const payment of store.read('payments')) {
    entries.push(paymentPosting(payment, migrationUser));
    if (payment.reversedAt) entries.push(paymentPosting(payment, migrationUser, payment.reversedAt, true));
  }
  for (const entry of store.read('returns')) {
    entries.push(returnPosting(entry, migrationUser));
    if (entry.reversedAt) entries.push(returnPosting(entry, migrationUser, entry.reversedAt, true));
  }
  const cashbook = store.read('cashbook');
  for (const opening of cashbook.filter(entry => entry.openingBalance)) {
    entries.push(accountingEntry(migrationUser, 'financial-account.opening', opening.accountId, opening.date, opening.description, [
      accountingLine(opening.type === 'bank' ? 'bank' : 'cash', 'debit', opening.amount, { accountId: opening.accountId }),
      accountingLine('opening-equity', 'credit', opening.amount)
    ]));
  }
  const transfers = new Map();
  for (const movement of cashbook.filter(entry => entry.transferId)) {
    const group = transfers.get(movement.transferId) || [];
    group.push(movement);
    transfers.set(movement.transferId, group);
  }
  for (const [transferId, movements] of transfers) {
    const outgoing = movements.find(entry => entry.direction === 'out');
    const incoming = movements.find(entry => entry.direction === 'in');
    if (movements.length !== 2 || !outgoing || !incoming || outgoing.amount !== incoming.amount) {
      throw new Error(`Cannot safely migrate incomplete account transfer ${transferId}`);
    }
    entries.push(accountingEntry(migrationUser, 'financial-account.transfer', transferId, outgoing.date, outgoing.description, [
      accountingLine(incoming.type === 'bank' ? 'bank' : 'cash', 'debit', incoming.amount, { accountId: incoming.accountId }),
      accountingLine(outgoing.type === 'bank' ? 'bank' : 'cash', 'credit', outgoing.amount, { accountId: outgoing.accountId })
    ]));
  }
  if (!entries.length) return false;
  validateAccountingEntries(entries);
  entries.sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
  await store.transaction({ accountingEntries: entries });
  return true;
}

async function createFinancialAccountLocked(store, body, user) {
  const name = String(body.name || '').trim();
  const type = body.type;
  const openingBalance = amount(body.openingBalance || 0, 'Opening balance');
  if (!name || name.length > 100 || !['cash', 'bank'].includes(type)) {
    throw Object.assign(new Error('Account name and type (cash or bank) are required'), { status: 400 });
  }
  const accounts = store.read('financialAccounts');
  if (accounts.some(account => account.name.toLowerCase() === name.toLowerCase())) {
    throw Object.assign(new Error('A financial account with this name already exists'), { status: 409 });
  }
  const createdAt = body.openingDate ? new Date(body.openingDate) : new Date();
  if (Number.isNaN(createdAt.getTime())) throw Object.assign(new Error('Opening date is invalid'), { status: 400 });
  const account = {
    id: id(), name, type, active: true, isDefault: false,
    accountNumber: String(body.accountNumber || '').trim().slice(0, 80),
    createdAt: new Date().toISOString(), createdBy: user.id
  };
  const cashbook = store.read('cashbook');
  const accountingEntries = store.read('accountingEntries');
  if (openingBalance > 0) cashbook.push({
    id: id(), accountId: account.id, type, direction: 'in', amount: openingBalance,
    date: createdAt.toISOString(), description: 'Opening balance', openingBalance: true, creatorId: user.id
  });
  if (openingBalance > 0) accountingEntries.push(accountingEntry(user, 'financial-account.opening', account.id, createdAt, 'Financial account opening balance', [
    accountingLine(type === 'cash' ? 'cash' : 'bank', 'debit', openingBalance, { accountId: account.id }),
    accountingLine('opening-equity', 'credit', openingBalance)
  ]));
  await store.transaction({
    financialAccounts: [...accounts, account], cashbook, accountingEntries,
    notifications: [...store.read('notifications'), notification(
      'financial-account-created', account.id,
      `${type === 'cash' ? 'Cash' : 'Bank'} account ${name} created${openingBalance ? ` with an opening balance of ${openingBalance.toFixed(2)}` : ''}`,
      account.createdAt
    )],
    audit: [...store.read('audit'), event(user, 'financial-account.created', 'financial-account', account.id, { newValues: account })]
  });
  return account;
}

function financialAccountStatements(store, asOf) {
  const cutoff = asOf ? new Date(asOf).getTime() : Infinity;
  return store.read('financialAccounts').map(account => {
    const records = store.read('cashbook')
      .filter(entry => entry.accountId === account.id && Date.parse(entry.date) <= cutoff)
      .sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id))
      .map(entry => ({
        ...entry,
        debit: entry.direction === 'in' ? entry.amount : 0,
        credit: entry.direction === 'out' ? entry.amount : 0,
        balance: 0
      }));
    let balance = 0;
    for (const record of records) {
      balance = money(balance + record.debit - record.credit);
      record.balance = balance;
    }
    return { ...account, balance, records };
  });
}

function accountingReportLines(store, from, to) {
  const start = from ? Date.parse(`${from}T00:00:00.000Z`) : -Infinity;
  const end = to ? Date.parse(`${to}T23:59:59.999Z`) : Infinity;
  const groups = new Map();
  for (const entry of store.read('accountingEntries')) {
    const time = Date.parse(entry.date);
    if (!Number.isFinite(time) || time < start || time > end) continue;
    for (const line of entry.lines) {
      const key = `${line.accountType}|${line.accountId || ''}|${line.partyId || ''}|${line.employeeId || ''}`;
      const group = groups.get(key) || {
        accountType: line.accountType, accountId: line.accountId || null, partyId: line.partyId || null,
        employeeId: line.employeeId || null,
        debit: 0, credit: 0
      };
      group.debit = money(group.debit + line.debit);
      group.credit = money(group.credit + line.credit);
      groups.set(key, group);
    }
  }
  const accounts = store.read('financialAccounts');
  const parties = store.read('parties');
  const employees = store.read('employees');
  const categories = store.read('expenseCategories');
  return [...groups.values()].map(group => {
    const account = accounts.find(item => item.id === group.accountId);
    const party = parties.find(item => item.id === group.partyId);
    const employee = employees.find(item => item.id === group.employeeId);
    const category = group.accountType.startsWith('expense:')
      ? categories.find(item => item.id === group.accountType.slice('expense:'.length))
      : null;
    const labels = {
      cash: 'Cash', bank: 'Bank', 'accounts-receivable': 'Accounts receivable',
      'accounts-payable': 'Accounts payable', 'sales-revenue': 'Sales revenue',
      'sales-returns': 'Sales returns', 'purchases-expense': 'Purchases expense',
      'purchase-returns': 'Purchase returns', 'opening-equity': 'Opening equity',
      'customer-advances': 'Customer advances', 'supplier-advances': 'Supplier advances',
      'employee-advances': 'Employee salary advances', 'payroll:salary': 'Salary expense'
    };
    const baseName = category?.name ? `Expense — ${category.name}` : labels[group.accountType] || group.accountType;
    const name = account?.name || (party ? `${baseName} — ${party.name}` : employee ? `${baseName} — ${employee.name}` : baseName);
    return { ...group, name, balance: money(group.debit - group.credit) };
  }).sort((a, b) => a.accountType.localeCompare(b.accountType) || a.name.localeCompare(b.name));
}

function trialBalance(store, to) {
  const rows = accountingReportLines(store, undefined, to).filter(row => row.debit !== 0 || row.credit !== 0);
  const debit = sum(rows.map(row => row.debit));
  const credit = sum(rows.map(row => row.credit));
  return { asOf: to || null, rows, debit, credit, balanced: debit === credit };
}

function profitAndLoss(store, from, to) {
  const rows = accountingReportLines(store, from, to);
  const balance = type => sum(rows.filter(row => row.accountType === type).map(row => row.credit - row.debit));
  const revenue = balance('sales-revenue');
  const salesReturns = -balance('sales-returns');
  const purchases = -balance('purchases-expense');
  const purchaseReturns = balance('purchase-returns');
  const expenses = sum(rows.filter(row => row.accountType.startsWith('expense:') || row.accountType.startsWith('payroll:'))
    .map(row => row.debit - row.credit));
  const netSales = money(revenue - salesReturns);
  const netPurchases = money(purchases - purchaseReturns);
  return {
    from: from || null, to: to || null, revenue, salesReturns, netSales,
    purchases, purchaseReturns, netPurchases, expenses,
    netProfit: money(netSales - netPurchases - expenses)
  };
}

function balanceSheet(store, to) {
  const trial = trialBalance(store, to);
  const assetTypes = new Set(['cash', 'bank', 'accounts-receivable', 'supplier-advances', 'employee-advances']);
  const liabilityTypes = new Set(['accounts-payable', 'customer-advances']);
  const assets = sum(trial.rows.filter(row => assetTypes.has(row.accountType)).map(row => row.debit - row.credit));
  const liabilities = sum(trial.rows.filter(row => liabilityTypes.has(row.accountType)).map(row => row.credit - row.debit));
  const openingEquity = sum(trial.rows.filter(row => row.accountType === 'opening-equity').map(row => row.credit - row.debit));
  const netIncome = profitAndLoss(store, undefined, to).netProfit;
  const equity = money(openingEquity + netIncome);
  return {
    asOf: to || null, assets, liabilities, openingEquity, netIncome, equity,
    liabilitiesAndEquity: money(liabilities + equity),
    balanced: assets === money(liabilities + equity)
  };
}

async function transferFundsLocked(store, body, user, idempotencyKey) {
  if (!idempotencyKey || idempotencyKey.length > 100) {
    throw Object.assign(new Error('Idempotency-Key is required'), { status: 400 });
  }
  const existing = store.read('cashbook').find(entry => entry.transferIdempotencyKey === idempotencyKey);
  if (existing) return existing.transferId;
  const accounts = store.read('financialAccounts');
  const source = accounts.find(item => item.id === body.sourceAccountId && item.active);
  const destination = accounts.find(item => item.id === body.destinationAccountId && item.active);
  if (!source || !destination) throw Object.assign(new Error('Select two active financial accounts'), { status: 400 });
  if (source.id === destination.id) throw Object.assign(new Error('Choose two different accounts'), { status: 400 });
  const value = amount(body.amount, 'Transfer amount');
  if (value <= 0) throw Object.assign(new Error('Transfer amount must be greater than zero'), { status: 400 });
  const sourceBalance = financialAccountStatements(store).find(account => account.id === source.id).balance;
  if (value > sourceBalance) throw Object.assign(new Error('Transfer exceeds the source account balance'), { status: 409 });
  const date = body.date ? new Date(body.date) : new Date();
  if (Number.isNaN(date.getTime())) throw Object.assign(new Error('Transfer date is invalid'), { status: 400 });
  const transferId = id();
  const common = {
    transferId, transferIdempotencyKey: idempotencyKey, amount: value, date: date.toISOString(),
    description: String(body.reference || 'Account transfer').slice(0, 120), creatorId: user.id
  };
  const cashbook = [...store.read('cashbook'),
    { ...common, id: id(), accountId: source.id, type: source.type, direction: 'out', relatedAccountId: destination.id },
    { ...common, id: id(), accountId: destination.id, type: destination.type, direction: 'in', relatedAccountId: source.id }
  ];
  const accountingEntries = [...store.read('accountingEntries'), accountingEntry(user, 'financial-account.transfer', transferId, date, common.description, [
    accountingLine(destination.type === 'cash' ? 'cash' : 'bank', 'debit', value, { accountId: destination.id }),
    accountingLine(source.type === 'cash' ? 'cash' : 'bank', 'credit', value, { accountId: source.id })
  ])];
  await store.transaction({
    cashbook, accountingEntries,
    notifications: [...store.read('notifications'), notification(
      'account-transfer-recorded', transferId,
      `${value.toFixed(2)} transferred from ${source.name} to ${destination.name}`,
      common.date
    )],
    audit: [...store.read('audit'), event(user, 'financial-account.transfer', 'transfer', transferId, { newValues: { sourceAccountId: source.id, destinationAccountId: destination.id, amount: value } })]
  });
  return transferId;
}

async function reconcileFinancialAccountLocked(store, accountId, body, user) {
  const account = store.read('financialAccounts').find(item => item.id === accountId && item.active);
  if (!account) throw Object.assign(new Error('Active financial account not found'), { status: 404 });
  if (!Array.isArray(body.entryIds) || body.entryIds.length === 0 || body.entryIds.length > 5000) {
    throw Object.assign(new Error('Select between 1 and 5000 account entries'), { status: 400 });
  }
  const statementDate = String(body.statementDate || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(statementDate) || Number.isNaN(Date.parse(`${statementDate}T00:00:00.000Z`))) {
    throw Object.assign(new Error('Statement date must be a valid YYYY-MM-DD date'), { status: 400 });
  }
  const statementBalance = signedAmount(body.statementBalance, 'Statement balance');
  const cashbook = store.read('cashbook');
  const selectedIds = new Set(body.entryIds);
  if (selectedIds.size !== body.entryIds.length) throw Object.assign(new Error('Duplicate account entry selected'), { status: 400 });
  const selected = cashbook.filter(entry => selectedIds.has(entry.id));
  if (selected.length !== selectedIds.size || selected.some(entry => entry.accountId !== account.id || entry.reconciliationId || entry.date.slice(0, 10) > statementDate)) {
    throw Object.assign(new Error('Selected entries must be unreconciled entries in this account on or before the statement date'), { status: 400 });
  }
  const previouslyCleared = cashbook.filter(entry => entry.accountId === account.id && entry.reconciliationId &&
    entry.date.slice(0, 10) <= statementDate);
  const clearedBalance = sum([...previouslyCleared, ...selected].map(entry => entry.direction === 'in' ? entry.amount : -entry.amount));
  if (clearedBalance !== statementBalance) {
    throw Object.assign(new Error(`Selected entries total ${clearedBalance.toFixed(2)} and do not match the statement balance`), { status: 409 });
  }
  const reconciliationId = id();
  const reconciledAt = new Date().toISOString();
  const reconciliation = {
    id: reconciliationId, accountId, statementDate, statementBalance,
    entryIds: [...selectedIds], reconciledAt, reconciledBy: user.id
  };
  await store.transaction({
    cashbook: cashbook.map(entry => selectedIds.has(entry.id) ? { ...entry, reconciliationId, reconciledAt, reconciledBy: user.id } : entry),
    reconciliations: [...store.read('reconciliations'), reconciliation],
    notifications: [...store.read('notifications'), notification(
      'account-reconciled', reconciliationId,
      `${account.name} reconciled through ${statementDate} at ${statementBalance.toFixed(2)}`,
      reconciledAt
    )],
    audit: [...store.read('audit'), event(user, 'financial-account.reconciled', 'financial-account', account.id, { newValues: reconciliation })]
  });
  return reconciliation;
}

function createInvoiceLocked(store, type, body, user, idempotencyKey) {
  if (!idempotencyKey || String(idempotencyKey).length > 100) {
    throw Object.assign(new Error('A valid Idempotency-Key header is required'), { status: 400 });
  }
  const existing = store.read(type).find(record => record.idempotencyKey === idempotencyKey);
  if (existing) return existing;
  const parties = store.read('parties');
  let party = parties.find(record => record.id === body.partyId);
  if (!party && type === 'sales' && body.customerType === 'temporary') {
    const name = String(body.customerName || '').trim();
    if (!name) throw Object.assign(new Error('Temporary customer name is required'), { status: 400 });
    party = {
      id: id(), name, type: 'customer', permanent: false, status: 'active',
      mobile: String(body.mobile || '').slice(0, 40), createdAt: new Date().toISOString(), createdBy: user.id
    };
    parties.push(party);
  }
  if (!party) throw Object.assign(new Error('Select a valid party account'), { status: 400 });
  const requiredType = type === 'sales' ? ['customer', 'both'] : ['supplier', 'both'];
  if (!requiredType.includes(party.type)) throw Object.assign(new Error('Party type is not valid for this invoice'), { status: 400 });
  const items = itemize(body.items);
  const subtotal = sum(items.map(item => item.total));
  const discount = amount(body.discount || 0, 'Discount');
  if (discount > subtotal) throw Object.assign(new Error('Discount cannot exceed subtotal'), { status: 400 });
  const total = money(subtotal - discount);
  if (total <= 0) throw Object.assign(new Error('Invoice total must be greater than zero'), { status: 400 });
  const paid = amount(body.paidAmount || 0, 'Paid amount');
  if (paid > total) throw Object.assign(new Error('Initial payment cannot exceed invoice total'), { status: 400 });
  const now = new Date().toISOString();
  const invoiceDate = String(body.invoiceDate || now.slice(0, 10));
  if (!/^\d{4}-\d{2}-\d{2}$/.test(invoiceDate) || Number.isNaN(Date.parse(`${invoiceDate}T00:00:00.000Z`))) {
    throw Object.assign(new Error('Invoice date must be a valid YYYY-MM-DD date'), { status: 400 });
  }
  const records = store.read(type);
  const invoice = {
    id: id(), transactionId: id(), invoiceNumber: invoiceNumber(configuredInvoicePrefix(store, type), records.length + 1),
    idempotencyKey, partyId: party.id, partyName: party.name, type, createdAt: now,
    invoiceDate, creatorId: user.id, creator: user.username,
    items, subtotal, discount, total, paid, remaining: money(total - paid),
    status: paid === total ? 'paid' : paid ? 'partial' : 'unpaid',
    paymentStatus: paid === total ? 'paid' : paid ? 'partial' : 'unpaid',
    notes: String(body.notes || '').slice(0, 2000), voidedAt: null
  };
  records.push(invoice);
  const changes = {
    [type]: records,
    accountingEntries: [...store.read('accountingEntries'), accountingEntry(
      user, `${type}.invoice`, invoice.id, invoice.invoiceDate, `${type} invoice ${invoice.invoiceNumber}`,
      type === 'sales'
        ? [accountingLine('accounts-receivable', 'debit', total, { partyId: party.id }), accountingLine('sales-revenue', 'credit', total)]
        : [accountingLine('purchases-expense', 'debit', total), accountingLine('accounts-payable', 'credit', total, { partyId: party.id })]
    )],
    audit: [...store.read('audit'), event(user, `${type.slice(0, -1)}.created`, type, invoice.id, { newValues: invoice })],
    notifications: [...store.read('notifications'), notification(
      `${type.slice(0, -1)}-created`, invoice.id,
      `${type === 'sales' ? 'Sales' : 'Purchase'} invoice ${invoice.invoiceNumber} recorded for ${party.name} (${total.toFixed(2)})${paid ? `; initial payment ${paid.toFixed(2)}` : ''}`,
      now
    )]
  };
  if (party.permanent === false) changes.parties = parties;
  if (type === 'sales') {
    const journal = [...store.read('journal')];
    if (party.type === 'customer' || party.type === 'both') {
      const delayHours = Number(store.read('settings')[0]?.postingDelayHours) || 24;
      journal.push({
        id: id(), invoiceId: invoice.id, partyId: party.id, customerType: party.permanent ? 'permanent' : 'temporary',
        createdAt: now, dueAt: new Date(Date.now() + delayHours * 60 * 60 * 1000).toISOString(),
        status: invoice.remaining === 0 ? 'settled' : 'pending'
      });
    }
    changes.journal = journal;
  }
  if (paid > 0) {
    const method = body.paymentMethod === 'bank' ? 'bank' : 'cash';
    const financialAccount = resolveFinancialAccount(store, body.accountId, method);
    const payment = {
      id: id(), transactionId: id(), idempotencyKey: `${idempotencyKey}:initial-payment`,
      direction: type === 'sales' ? 'receipt' : 'supplier-payment', partyId: party.id,
      partyName: party.name, invoiceIds: [invoice.id], allocations: [{ invoiceId: invoice.id, amount: paid }],
      amount: paid, date: now, method, accountId: financialAccount.id,
      reference: 'Initial invoice payment', creatorId: user.id, creator: user.username, reversedAt: null
    };
    changes.payments = [...store.read('payments'), payment];
    changes.cashbook = [...store.read('cashbook'), {
      id: id(), paymentId: payment.id, accountId: financialAccount.id, type: payment.method, direction: type === 'sales' ? 'in' : 'out',
      amount: paid, date: now, description: `${payment.direction} ${invoice.invoiceNumber}`, creatorId: user.id
    }];
    changes.accountingEntries.push(accountingEntry(user, 'payment', payment.id, now, payment.reference, type === 'sales'
      ? [accountingLine(payment.method, 'debit', paid, { accountId: financialAccount.id }), accountingLine('accounts-receivable', 'credit', paid, { partyId: party.id })]
      : [accountingLine('accounts-payable', 'debit', paid, { partyId: party.id }), accountingLine(payment.method, 'credit', paid, { accountId: financialAccount.id })]));
  }
  return store.transaction(changes).then(() => invoice);
}

async function editInvoiceLocked(store, type, invoiceId, body, user) {
  const invoices = store.read(type);
  const invoice = invoices.find(record => record.id === invoiceId);
  if (!invoice) throw Object.assign(new Error('Invoice not found'), { status: 404 });
  if (invoice.exchangeId) throw Object.assign(new Error('Exchange replacement invoices must be reversed through the exchange history'), { status: 409 });
  if (invoice.voidedAt || invoice.paid > 0 ||
      store.read('payments').some(payment => payment.invoiceIds.includes(invoice.id)) ||
      store.read('returns').some(entry => entry.invoiceId === invoice.id && !entry.reversedAt)) {
    throw Object.assign(new Error('Only unpaid invoices without payment or return history can be edited'), { status: 409 });
  }
  if (body.partyId !== undefined && body.partyId !== invoice.partyId) {
    throw Object.assign(new Error('The party on a saved invoice cannot be changed'), { status: 400 });
  }
  if (type === 'sales' && store.read('journal').some(entry => entry.invoiceId === invoice.id && entry.status !== 'pending')) {
    throw Object.assign(new Error('Only pending Digital Journal invoices can be edited'), { status: 409 });
  }
  const items = itemize(body.items);
  const subtotal = sum(items.map(item => item.total));
  const discount = amount(body.discount ?? invoice.discount, 'Discount');
  if (discount > subtotal) throw Object.assign(new Error('Discount cannot exceed subtotal'), { status: 400 });
  const total = money(subtotal - discount);
  if (total <= 0) throw Object.assign(new Error('Invoice total must be greater than zero'), { status: 400 });
  const invoiceDate = String(body.invoiceDate || invoice.invoiceDate);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(invoiceDate) || Number.isNaN(Date.parse(`${invoiceDate}T00:00:00.000Z`))) {
    throw Object.assign(new Error('Invoice date must be a valid YYYY-MM-DD date'), { status: 400 });
  }
  const updated = {
    ...invoice, items, subtotal, discount, total, remaining: total,
    status: 'unpaid', paymentStatus: 'unpaid', invoiceDate,
    notes: String(body.notes ?? invoice.notes ?? '').slice(0, 2000),
    updatedAt: new Date().toISOString(), updatedBy: user.id
  };
  const now = new Date();
  const changes = {
    [type]: invoices.map(record => record.id === invoice.id ? updated : record),
    accountingEntries: [
      ...store.read('accountingEntries'),
      reversedAccountingEntry(store, `${type}.invoice`, invoice.id, user, now, 'Invoice edit reversal'),
      invoicePosting(updated, user)
    ],
    notifications: [...store.read('notifications'), notification(
      `${type.slice(0, -1)}-updated`, invoice.id,
      `${type === 'sales' ? 'Sales' : 'Purchase'} invoice ${invoice.invoiceNumber} updated`,
      updated.updatedAt
    )],
    audit: [...store.read('audit'), event(user, `${type.slice(0, -1)}.updated`, type, invoice.id, { previousValues: invoice, newValues: updated })]
  };
  if (type === 'sales') {
    const delayHours = Number(store.read('settings')[0]?.postingDelayHours) || 24;
    changes.journal = store.read('journal').map(entry => entry.invoiceId === invoice.id
      ? { ...entry, status: 'pending', dueAt: new Date(now.getTime() + delayHours * 60 * 60 * 1000).toISOString(), updatedAt: now.toISOString() }
      : entry);
  }
  await store.transaction(changes);
  return updated;
}

async function voidInvoiceLocked(store, type, invoiceId, reason, user) {
  const reasonText = String(reason || '').trim();
  if (!reasonText || reasonText.length > 500) throw Object.assign(new Error('A cancellation reason of 1–500 characters is required'), { status: 400 });
  const invoices = store.read(type);
  const invoice = invoices.find(record => record.id === invoiceId);
  if (!invoice || invoice.voidedAt) throw Object.assign(new Error('Invoice not found or already cancelled'), { status: 404 });
  if (invoice.exchangeId) throw Object.assign(new Error('Exchange replacement invoices must be reversed through the exchange history'), { status: 409 });
  if (invoice.paid > 0 || store.read('payments').some(payment => payment.invoiceIds.includes(invoice.id)) ||
      store.read('returns').some(entry => entry.invoiceId === invoice.id)) {
    throw Object.assign(new Error('Invoices with payment or return history cannot be cancelled; reverse linked transactions first'), { status: 409 });
  }
  const now = new Date().toISOString();
  const updated = {
    ...invoice, voidedAt: now, voidedBy: user.id, voidReason: reasonText,
    remaining: 0, status: 'voided', paymentStatus: 'voided'
  };
  const changes = {
    [type]: invoices.map(record => record.id === invoice.id ? updated : record),
    accountingEntries: [...store.read('accountingEntries'), reversedAccountingEntry(store, `${type}.invoice`, invoice.id, user, now, `Invoice cancellation: ${reasonText}`)],
    notifications: [...store.read('notifications'), notification(
      `${type.slice(0, -1)}-voided`, invoice.id,
      `${type === 'sales' ? 'Sales' : 'Purchase'} invoice ${invoice.invoiceNumber} cancelled: ${reasonText}`,
      now
    )],
    audit: [...store.read('audit'), event(user, `${type.slice(0, -1)}.voided`, type, invoice.id, { reason: reasonText, previousValues: invoice, newValues: updated })]
  };
  if (type === 'sales') {
    const journal = store.read('journal');
    const journalEntry = journal.find(entry => entry.invoiceId === invoice.id);
    if (journalEntry?.status === 'posted' && journalEntry.customerType === 'temporary') {
      changes.accountingEntries.push(reversedAccountingEntry(store, 'journal.posting', journalEntry.id, user, now, `Journal posting cancellation: ${reasonText}`));
    }
    changes.journal = journal.map(entry => entry.invoiceId === invoice.id
      ? { ...entry, status: 'cancelled', cancelledAt: now, cancelledBy: user.id }
      : entry);
  }
  await store.transaction(changes);
  return updated;
}

function createPartyLocked(store, body, user) {
  const name = String(body.name || '').trim();
  const type = body.type;
  const direction = body.openingDirection || 'zero';
  const opening = amount(body.openingBalance || 0, 'Opening balance');
  if (!name || name.length > 160 || !['customer', 'supplier', 'both'].includes(type)) {
    throw Object.assign(new Error('Party name and valid account type are required'), { status: 400 });
  }
  if (!['debit', 'credit', 'zero'].includes(direction) || (opening && direction === 'zero')) {
    throw Object.assign(new Error('Choose a debit or credit direction for a non-zero opening balance'), { status: 400 });
  }
  const party = {
    id: id(), name, type, mobile: String(body.mobile || '').slice(0, 40),
    address: String(body.address || '').slice(0, 500), notes: String(body.notes || '').slice(0, 1000),
    permanent: true, status: 'active', openingBalance: opening, openingDirection: direction,
    createdAt: new Date().toISOString(), createdBy: user.id
  };
  const parties = store.read('parties');
  if (parties.some(item => item.name.toLowerCase() === name.toLowerCase())) {
    throw Object.assign(new Error('A party with this name already exists'), { status: 409 });
  }
  const changes = {
    parties: [...parties, party],
    notifications: [...store.read('notifications'), notification(
      'party-created', party.id, `${type} account ${name} created${opening ? ` with an opening balance of ${opening.toFixed(2)}` : ''}`,
      party.createdAt
    )],
    audit: [...store.read('audit'), event(user, 'party.created', 'party', party.id, { newValues: party })]
  };
  if (opening) {
    const openingEntryId = id();
    const accountType = party.type === 'both'
      ? (direction === 'debit' ? 'accounts-receivable' : 'accounts-payable')
      : party.type === 'customer'
        ? (direction === 'debit' ? 'accounts-receivable' : 'customer-advances')
        : (direction === 'credit' ? 'accounts-payable' : 'supplier-advances');
    changes.ledger = [...store.read('ledger'), {
      id: openingEntryId, partyId: party.id, type: 'opening-balance', direction,
      amount: opening, date: party.createdAt, description: 'Opening balance', createdBy: user.id
    }];
    changes.accountingEntries = [...store.read('accountingEntries'), accountingEntry(user, 'party.opening', openingEntryId, party.createdAt, 'Party opening balance', [
      accountingLine(accountType, direction, opening, { partyId: party.id }),
      accountingLine('opening-equity', direction === 'debit' ? 'credit' : 'debit', opening)
    ])];
  }
  return store.transaction(changes).then(() => party);
}

function returnCredits(store, invoiceId) {
  return sum(store.read('returns').filter(entry => entry.invoiceId === invoiceId && !entry.reversedAt && entry.disposition === 'credit').map(entry => entry.total));
}

function outstanding(invoice, credits = 0) {
  return invoice.voidedAt ? 0 : money(Math.max(0, invoice.total - (invoice.paid || 0) - credits));
}

async function postPaymentLocked(store, body, user, idempotencyKey) {
  if (!idempotencyKey || idempotencyKey.length > 100) throw Object.assign(new Error('Idempotency-Key is required'), { status: 400 });
  const existing = store.read('payments').find(p => p.idempotencyKey === idempotencyKey);
  if (existing) return existing;
  const direction = body.direction;
  if (!['receipt', 'supplier-payment'].includes(direction)) throw Object.assign(new Error('Invalid payment direction'), { status: 400 });
  const amountValue = amount(body.amount, 'Payment amount');
  if (amountValue <= 0) throw Object.assign(new Error('Payment must be greater than zero'), { status: 400 });
  const type = direction === 'receipt' ? 'sales' : 'purchases';
  const invoices = store.read(type);
  const party = store.read('parties').find(p => p.id === body.partyId);
  if (!party) throw Object.assign(new Error('Party not found'), { status: 404 });
  const validPartyTypes = direction === 'receipt' ? ['customer', 'both'] : ['supplier', 'both'];
  if (!validPartyTypes.includes(party.type)) throw Object.assign(new Error('Party type does not match payment direction'), { status: 400 });
  const allocations = Array.isArray(body.allocations) && body.allocations.length
    ? body.allocations.map(a => ({ invoiceId: a.invoiceId, amount: amount(a.amount, 'Allocation') }))
    : [];
  const allocatedAmount = sum(allocations.map(allocation => allocation.amount));
  if (allocatedAmount > amountValue) {
    throw Object.assign(new Error('Invoice allocations cannot exceed the payment amount'), { status: 400 });
  }
  const seen = new Set();
  for (const allocation of allocations) {
    const invoice = invoices.find(record => record.id === allocation.invoiceId &&
      (record.partyId === party.id || record.ledgerPartyId === party.id));
    if (!invoice || invoice.voidedAt || seen.has(invoice.id) || allocation.amount <= 0 || allocation.amount > outstanding(invoice, returnCredits(store, invoice.id))) {
      throw Object.assign(new Error('Invalid allocation or payment exceeds outstanding invoice balance'), { status: 400 });
    }
    seen.add(invoice.id);
  }
  const parsedDate = body.date ? new Date(body.date) : new Date();
  if (Number.isNaN(parsedDate.getTime())) throw Object.assign(new Error('Payment date is invalid'), { status: 400 });
  const now = parsedDate.toISOString();
  const method = body.method === 'bank' ? 'bank' : 'cash';
  const financialAccount = resolveFinancialAccount(store, body.accountId, method);
  const payment = {
    id: id(), transactionId: id(), idempotencyKey, direction, partyId: party.id, partyName: party.name,
    invoiceIds: allocations.map(a => a.invoiceId), allocations, amount: amountValue, date: now,
    unallocatedAmount: money(amountValue - allocatedAmount),
    method, accountId: financialAccount.id, reference: String(body.reference || '').slice(0, 120),
    notes: String(body.notes || '').slice(0, 1000), creatorId: user.id, creator: user.username, reversedAt: null
  };
  const updated = invoices.map(invoice => {
    const allocation = allocations.find(item => item.invoiceId === invoice.id);
    if (!allocation) return invoice;
    const paid = money(invoice.paid + allocation.amount);
    const remaining = outstanding({ ...invoice, paid }, returnCredits(store, invoice.id));
    return { ...invoice, paid, remaining, status: remaining === 0 ? 'paid' : paid ? 'partial' : 'unpaid', paymentStatus: remaining === 0 ? 'paid' : paid ? 'partial' : 'unpaid' };
  });
  const journal = store.read('journal').map(entry => {
    const invoice = updated.find(item => item.id === entry.invoiceId);
    if (!invoice || invoice.remaining !== 0) return entry;
    return { ...entry, status: 'settled', settledAt: now };
  });
  const cashbook = [...store.read('cashbook'), {
    id: id(), paymentId: payment.id, accountId: financialAccount.id, type: payment.method, direction: direction === 'receipt' ? 'in' : 'out',
    amount: amountValue, date: now, description: direction, creatorId: user.id
  }];
  const audit = [...store.read('audit'), event(user, 'payment.created', 'payment', payment.id, { newValues: payment })];
  const notifications = [...store.read('notifications'), notification(
    'payment-recorded', payment.id,
    `${direction === 'receipt' ? 'Customer receipt' : 'Supplier payment'} of ${amountValue.toFixed(2)} recorded for ${party.name}`,
    now
  )];
  const paymentLines = direction === 'receipt'
    ? [accountingLine(payment.method, 'debit', amountValue, { accountId: financialAccount.id }), ...allocations.map(allocation => accountingLine('accounts-receivable', 'credit', allocation.amount, { partyId: party.id }))]
    : [...allocations.map(allocation => accountingLine('accounts-payable', 'debit', allocation.amount, { partyId: party.id }))];
  if (payment.unallocatedAmount > 0) {
    paymentLines.push(direction === 'receipt'
      ? accountingLine('customer-advances', 'credit', payment.unallocatedAmount, { partyId: party.id })
      : accountingLine('supplier-advances', 'debit', payment.unallocatedAmount, { partyId: party.id }));
  }
  if (direction === 'supplier-payment') paymentLines.push(accountingLine(payment.method, 'credit', amountValue, { accountId: financialAccount.id }));
  await store.transaction({
    [type]: updated, payments: [...store.read('payments'), payment], journal, cashbook, audit, notifications,
    accountingEntries: [...store.read('accountingEntries'), accountingEntry(user, 'payment', payment.id, now, payment.reference || direction, paymentLines)]
  });
  return payment;
}

function calculateBalances(store, asOf) {
  const statements = store.read('parties').filter(party => party.status !== 'inactive').map(party => partyStatement(store, party, asOf));
  const receivables = sum(statements.map(statement => statement.receivable));
  const payables = sum(statements.map(statement => statement.payable));
  const movements = store.read('cashbook');
  const cutoff = asOf ? new Date(asOf).getTime() : Infinity;
  const balance = type => sum(movements.filter(m => m.type === type && Date.parse(m.date) <= cutoff).map(m => m.direction === 'in' ? m.amount : -m.amount));
  return { receivables, payables, cash: balance('cash'), bank: balance('bank') };
}

function partyStatement(store, party, asOf, from) {
  const records = [];
  const openingSide = party.type === 'both'
    ? (party.openingDirection === 'credit' ? 'supplier' : 'customer')
    : party.type;
  for (const opening of store.read('ledger').filter(row => row.partyId === party.id && row.type === 'opening-balance')) {
    records.push({ date: opening.date, type: 'Opening balance', reference: opening.id, accountSide: openingSide, debit: opening.direction === 'debit' ? opening.amount : 0, credit: opening.direction === 'credit' ? opening.amount : 0 });
  }
  for (const invoice of store.read('sales').filter(row => row.partyId === party.id && !row.voidedAt)) {
    records.push({ date: invoice.invoiceDate, type: 'Sale', reference: invoice.invoiceNumber, accountSide: 'customer', debit: invoice.total, credit: 0 });
  }
  for (const invoice of store.read('purchases').filter(row => row.partyId === party.id && !row.voidedAt)) {
    records.push({ date: invoice.invoiceDate, type: 'Purchase', reference: invoice.invoiceNumber, accountSide: 'supplier', debit: 0, credit: invoice.total });
  }
  for (const posting of store.read('accountingEntries').filter(entry => entry.sourceType === 'journal.posting')) {
    for (const line of posting.lines.filter(item => item.accountType === 'accounts-receivable' && item.partyId === party.id)) {
      records.push({
        date: posting.date, type: 'Journal ledger transfer', reference: posting.description,
        accountSide: 'customer', debit: line.debit, credit: line.credit
      });
    }
  }
  for (const payment of store.read('payments').filter(row => row.partyId === party.id)) {
    const side = payment.direction === 'receipt' ? 'credit' : 'debit';
    const accountSide = payment.direction === 'receipt' ? 'customer' : 'supplier';
    records.push({ date: payment.date, type: payment.reversedAt ? 'Payment reversal' : payment.direction, reference: payment.reference || payment.id, accountSide, debit: side === 'debit' ? payment.amount : 0, credit: side === 'credit' ? payment.amount : 0 });
    if (payment.reversedAt) records.push({ date: payment.reversedAt, type: 'Payment reversal', reference: payment.id, accountSide, debit: side === 'credit' ? payment.amount : 0, credit: side === 'debit' ? payment.amount : 0 });
  }
  for (const entry of store.read('returns').filter(row => row.partyId === party.id)) {
    const debit = entry.kind === 'purchase-return';
    const accountSide = entry.kind === 'sales-return' ? 'customer' : 'supplier';
    if (entry.kind === 'sales-return' && entry.disposition === 'refund') {
      records.push({ date: entry.date, type: 'Sales return refund', reference: `${entry.invoiceNumber}-return`, accountSide, debit: 0, credit: entry.total });
      records.push({ date: entry.date, type: 'Refund paid', reference: `${entry.invoiceNumber}-refund`, accountSide, debit: entry.total, credit: 0 });
      if (entry.reversedAt) {
        records.push({ date: entry.reversedAt, type: 'Refund reversal', reference: `${entry.invoiceNumber}-return`, accountSide, debit: entry.total, credit: 0 });
        records.push({ date: entry.reversedAt, type: 'Refund reversal settlement', reference: `${entry.invoiceNumber}-refund`, accountSide, debit: 0, credit: entry.total });
      }
      continue;
    }
    if (entry.kind === 'purchase-return' && entry.disposition === 'refund') {
      records.push({ date: entry.date, type: 'Purchase return refund', reference: `${entry.invoiceNumber}-return`, accountSide, debit: entry.total, credit: 0 });
      records.push({ date: entry.date, type: 'Supplier refund received', reference: `${entry.invoiceNumber}-refund`, accountSide, debit: 0, credit: entry.total });
      if (entry.reversedAt) {
        records.push({ date: entry.reversedAt, type: 'Supplier refund reversal', reference: `${entry.invoiceNumber}-return`, accountSide, debit: 0, credit: entry.total });
        records.push({ date: entry.reversedAt, type: 'Supplier refund reversal settlement', reference: `${entry.invoiceNumber}-refund`, accountSide, debit: entry.total, credit: 0 });
      }
      continue;
    }
    records.push({ date: entry.date, type: entry.kind, reference: entry.invoiceNumber, accountSide, debit: debit ? entry.total : 0, credit: debit ? 0 : entry.total });
    if (entry.reversedAt) records.push({ date: entry.reversedAt, type: 'Return reversal', reference: entry.invoiceNumber, accountSide, debit: debit ? 0 : entry.total, credit: debit ? entry.total : 0 });
  }
  const cutoff = asOf ? new Date(asOf).getTime() : Infinity;
  const start = from ? Date.parse(`${from}T00:00:00.000Z`) : -Infinity;
  const dated = records.filter(row => Number.isFinite(Date.parse(row.date)) && Date.parse(row.date) <= cutoff);
  dated.sort((a, b) => a.date.localeCompare(b.date) || a.reference.localeCompare(b.reference));
  let running = 0;
  let customerRunning = 0;
  let supplierRunning = 0;
  for (const row of dated) {
    running = money(running + row.debit - row.credit);
    if (row.accountSide === 'customer') customerRunning = money(customerRunning + row.debit - row.credit);
    if (row.accountSide === 'supplier') supplierRunning = money(supplierRunning + row.debit - row.credit);
    row.balance = running;
    row.customerBalance = customerRunning;
    row.supplierBalance = supplierRunning;
  }
  return {
    party, from: from || null, asOf: asOf || null,
    records: from ? dated.filter(row => Date.parse(row.date) >= start) : dated,
    currentBalance: running,
    customerBalance: customerRunning, supplierBalance: supplierRunning,
    receivable: party.type === 'customer' || party.type === 'both' ? Math.max(customerRunning, 0) : 0,
    payable: party.type === 'supplier' || party.type === 'both' ? Math.max(-supplierRunning, 0) : 0
  };
}

async function linkJournalEntryLocked(store, journalId, targetPartyId, user) {
  const journal = store.read('journal');
  const entry = journal.find(item => item.id === journalId && item.status === 'pending');
  if (!entry || entry.customerType !== 'temporary' || entry.linkedPartyId) {
    throw Object.assign(new Error('Only an unlinked pending temporary-customer entry can be linked'), { status: 409 });
  }
  const invoice = store.read('sales').find(item => item.id === entry.invoiceId && !item.voidedAt && item.remaining > 0);
  const sourceParty = store.read('parties').find(item => item.id === entry.partyId && item.permanent === false && item.status !== 'inactive');
  const targetParty = store.read('parties').find(item => item.id === targetPartyId &&
    item.id !== entry.partyId && item.permanent === true && item.status !== 'inactive' &&
    ['customer', 'both'].includes(item.type));
  if (!invoice || !sourceParty || !targetParty) {
    throw Object.assign(new Error('Select an active permanent customer account for an outstanding temporary invoice'), { status: 400 });
  }
  const linkedEntry = { ...entry, linkedPartyId: targetParty.id, linkedPartyName: targetParty.name, linkedAt: new Date().toISOString(), linkedBy: user.id };
  await store.transaction({
    journal: journal.map(item => item.id === entry.id ? linkedEntry : item),
    audit: [...store.read('audit'), event(user, 'journal.account-linked', 'sale', invoice.id, {
      previousValues: { partyId: sourceParty.id }, newValues: { ledgerPartyId: targetParty.id, ledgerPartyName: targetParty.name }
    })]
  });
  return linkedEntry;
}

function journalReclassification(invoice, entry, targetParty, user, date) {
  return accountingEntry(user, 'journal.posting', entry.id, date, `Digital Journal transfer ${invoice.invoiceNumber}`, [
    accountingLine('accounts-receivable', 'debit', invoice.remaining, { partyId: targetParty.id }),
    accountingLine('accounts-receivable', 'credit', invoice.remaining, { partyId: invoice.partyId })
  ]);
}

async function postJournalEntryLocked(store, journalId, user, timestamp = new Date()) {
  const journal = store.read('journal');
  const entry = journal.find(item => item.id === journalId && item.status === 'pending');
  if (!entry) throw Object.assign(new Error('Journal entry is no longer eligible for posting'), { status: 409 });
  const invoice = store.read('sales').find(item => item.id === entry.invoiceId && !item.voidedAt && item.remaining > 0);
  const parties = store.read('parties');
  const sourceParty = parties.find(item => item.id === entry.partyId && item.status !== 'inactive');
  const targetParty = entry.customerType === 'temporary'
    ? parties.find(item => item.id === entry.linkedPartyId && item.permanent === true && item.status !== 'inactive' && ['customer', 'both'].includes(item.type))
    : sourceParty?.permanent === true ? sourceParty : null;
  if (!invoice || !sourceParty || !targetParty ||
      entry.customerType === 'temporary' && invoice.ledgerPartyId && invoice.ledgerPartyId !== targetParty.id) {
    throw Object.assign(new Error('Only outstanding invoices linked to an active permanent ledger account can be posted'), { status: 409 });
  }
  const date = timestamp.toISOString();
  const posted = {
    ...entry, status: 'posted', postedAt: date, postedBy: user.id,
    postedAmount: invoice.remaining, postedPartyId: targetParty.id
  };
  const accountingEntries = store.read('accountingEntries');
  const nextAccountingEntries = entry.customerType === 'temporary'
    ? [...accountingEntries, journalReclassification(invoice, entry, targetParty, user, date)]
    : accountingEntries;
  await store.transaction({
    sales: entry.customerType === 'temporary'
      ? store.read('sales').map(item => item.id === invoice.id ? { ...item, ledgerPartyId: targetParty.id, ledgerPartyName: targetParty.name } : item)
      : store.read('sales'),
    journal: journal.map(item => item.id === entry.id ? posted : item),
    accountingEntries: nextAccountingEntries,
    notifications: [...store.read('notifications'), notification(
      'journal-posted', invoice.id, `Digital Journal entry for ${invoice.invoiceNumber} posted to ${targetParty.name}`,
      date
    )],
    audit: [...store.read('audit'), event(user, 'journal.ledger-posted', 'sale', invoice.id, {
      reason: 'Workflow transition; outstanding receivable transferred to the linked ledger account',
      newValues: { postedAmount: invoice.remaining, postedPartyId: targetParty.id }
    })]
  });
  return posted;
}

async function processJournalLocked(store, now = Date.now()) {
  const settings = store.read('settings')[0] || {};
  const journal = store.read('journal');
  const sales = store.read('sales');
  const parties = store.read('parties');
  const audit = store.read('audit');
  const notifications = store.read('notifications');
  let changed = false;
  const accountingEntries = store.read('accountingEntries');
  const newAccountingEntries = [];
  const updatedSales = new Map();
  const next = journal.map(entry => {
    const invoice = sales.find(item => item.id === entry.invoiceId && !item.voidedAt);
    if (!invoice || entry.status !== 'pending' || invoice.remaining <= 0) return entry;
    const party = parties.find(item => item.id === entry.partyId && item.status !== 'inactive');
    const linkedParty = parties.find(item => item.id === entry.linkedPartyId && item.permanent === true &&
      item.status !== 'inactive' && ['customer', 'both'].includes(item.type));
    if (party && party.permanent === false && Date.parse(entry.dueAt) <= now && !notifications.some(item => item.entityId === invoice.id && item.type === 'temporary-overdue')) {
      notifications.push({ id: id(), type: 'temporary-overdue', entityId: invoice.id, message: `Temporary customer invoice ${invoice.invoiceNumber} remains unpaid`, createdAt: new Date(now).toISOString(), read: false });
      changed = true;
    }
    const targetParty = entry.customerType === 'temporary'
      ? (!invoice.ledgerPartyId || invoice.ledgerPartyId === linkedParty?.id ? linkedParty : null)
      : (party?.permanent ? party : null);
    if (settings.autoLedgerPosting !== false && targetParty && Date.parse(entry.dueAt) <= now) {
      changed = true;
      const timestamp = new Date(now).toISOString();
      if (entry.customerType === 'temporary') {
        newAccountingEntries.push(journalReclassification(invoice, entry, targetParty, { id: 'system', username: 'scheduler' }, timestamp));
        updatedSales.set(invoice.id, { ...invoice, ledgerPartyId: targetParty.id, ledgerPartyName: targetParty.name });
      }
      return {
        ...entry, status: 'posted', postedAt: timestamp, postedBy: 'scheduler',
        postedAmount: invoice.remaining, postedPartyId: targetParty.id
      };
    }
    return entry;
  });
  if (!changed) return false;
  const postingEvents = next.filter((entry, index) => entry.status === 'posted' && journal[index].status !== 'posted')
    .map(entry => ({ id: id(), timestamp: new Date(now).toISOString(), userId: 'system', username: 'scheduler', action: 'journal.ledger-posted', entityType: 'sale', entityId: entry.invoiceId, reason: 'Automatic idempotent workflow transition' }));
  for (const posted of next.filter((entry, index) => entry.status === 'posted' && journal[index].status !== 'posted')) {
    const invoice = sales.find(item => item.id === posted.invoiceId);
    if (invoice) notifications.push(notification(
      'journal-posted', invoice.id, `Digital Journal entry for ${invoice.invoiceNumber} posted automatically`,
      new Date(now).toISOString()
    ));
  }
  await store.transaction({
    journal: next, notifications, audit: [...audit, ...postingEvents],
    accountingEntries: [...accountingEntries, ...newAccountingEntries],
    ...(updatedSales.size ? { sales: sales.map(invoice => updatedSales.get(invoice.id) || invoice) } : {})
  });
  return true;
}

const processJournal = (store, now = Date.now()) => store.exclusive(() => processJournalLocked(store, now));
const linkJournalEntry = (...args) => args[0].exclusive(() => linkJournalEntryLocked(...args));
const postJournalEntry = (...args) => args[0].exclusive(() => postJournalEntryLocked(...args));

function createReturnLocked(store, body, user, idempotencyKey) {
  if (!idempotencyKey || idempotencyKey.length > 100) throw Object.assign(new Error('Idempotency-Key is required'), { status: 400 });
  const previous = store.read('returns').find(item => item.idempotencyKey === idempotencyKey);
  if (previous) return previous;
  const kind = body.kind;
  const type = kind === 'sales-return' ? 'sales' : kind === 'purchase-return' ? 'purchases' : null;
  if (!type) throw Object.assign(new Error('Return kind must be sales-return or purchase-return'), { status: 400 });
  const invoice = store.read(type).find(item => item.id === body.invoiceId && !item.voidedAt);
  if (!invoice) throw Object.assign(new Error('Original invoice was not found'), { status: 404 });
  const reason = String(body.reason || '').trim();
  if (!reason || reason.length > 500) throw Object.assign(new Error('A return reason is required'), { status: 400 });
  const disposition = body.disposition || 'credit';
  if (!['credit', 'refund'].includes(disposition)) throw Object.assign(new Error('Disposition must be credit or refund'), { status: 400 });
  const requested = itemize(body.items);
  const lines = requested.map((line, index) => {
    const originals = invoice.items.filter(item => item.name === line.name && Number(item.rate) === line.rate);
    if (!originals.length) throw Object.assign(new Error(`Returned item is not on invoice: ${line.name}`), { status: 400 });
    const eligibleQuantity = originals.reduce((total, item) => total + item.quantity, 0);
    const priorQuantity = store.read('returns')
      .filter(entry => entry.invoiceId === invoice.id && !entry.reversedAt)
      .flatMap(entry => entry.items)
      .filter(item => item.name === line.name && Number(item.rate) === line.rate)
      .reduce((total, item) => total + item.quantity, 0);
    const sameRequestQuantity = requested.slice(0, index).filter(item => item.name === line.name && item.rate === line.rate).reduce((total, item) => total + item.quantity, 0);
    if (line.quantity + priorQuantity + sameRequestQuantity > eligibleQuantity) {
      throw Object.assign(new Error(`Return quantity exceeds eligible quantity for ${line.name}`), { status: 400 });
    }
    return line;
  });
  const total = sum(lines.map(item => item.total));
  const priorCredits = returnCredits(store, invoice.id);
  if (disposition === 'credit' && total > outstanding(invoice, priorCredits)) {
    throw Object.assign(new Error('Credit adjustment cannot exceed the invoice outstanding balance'), { status: 400 });
  }
  if (disposition === 'refund') {
    const previouslyRefunded = store.read('returns')
      .filter(entry => entry.invoiceId === invoice.id && !entry.reversedAt && entry.disposition === 'refund')
      .reduce((sumValue, entry) => sumValue + entry.total, 0);
    if (total > invoice.paid - previouslyRefunded) {
      throw Object.assign(new Error('Refund exceeds payments recorded for this invoice'), { status: 400 });
    }
  }
  const now = body.date ? new Date(body.date) : new Date();
  if (Number.isNaN(now.getTime())) throw Object.assign(new Error('Return date is invalid'), { status: 400 });
  const method = body.method === 'bank' ? 'bank' : 'cash';
  const financialAccount = disposition === 'refund' ? resolveFinancialAccount(store, body.accountId, method) : null;
  const entry = {
    id: id(), transactionId: id(), idempotencyKey, kind, invoiceId: invoice.id,
    invoiceNumber: invoice.invoiceNumber, partyId: invoice.ledgerPartyId || invoice.partyId,
    partyName: invoice.ledgerPartyName || invoice.partyName,
    items: lines, total, disposition, method, accountId: financialAccount?.id || null, reason, date: now.toISOString(),
    creatorId: user.id, creator: user.username, reversedAt: null
  };
  const returns = [...store.read('returns'), entry];
  const temporaryStore = { read: collection => collection === 'returns' ? returns : store.read(collection) };
  const updatedRemaining = outstanding(invoice, returnCredits(temporaryStore, invoice.id));
  const updatedInvoice = { ...invoice, remaining: updatedRemaining };
  const changes = {
    returns,
    [type]: store.read(type).map(item => item.id === invoice.id ? updatedInvoice : item),
    ledger: [...store.read('ledger'), { id: id(), partyId: entry.partyId, invoiceId: invoice.id, returnId: entry.id, type: kind, direction: type === 'sales' ? 'credit' : 'debit', amount: total, date: entry.date, description: reason, createdBy: user.id }],
    accountingEntries: [...store.read('accountingEntries'), returnPosting(entry, user)],
    audit: [...store.read('audit'), event(user, `${kind}.created`, 'return', entry.id, { reason, newValues: entry })],
    notifications: [...store.read('notifications'), notification(
      'return-recorded', entry.id,
      `${kind === 'sales-return' ? 'Sales' : 'Purchase'} return ${invoice.invoiceNumber} recorded for ${entry.partyName} (${total.toFixed(2)}, ${disposition})`,
      entry.date
    )]
  };
  if (type === 'sales' && updatedRemaining === 0) {
    changes.journal = store.read('journal').map(journalEntry => journalEntry.invoiceId === invoice.id && journalEntry.status === 'pending'
      ? { ...journalEntry, status: 'settled', settledAt: entry.date, settledReason: 'Return adjustment cleared the balance' }
      : journalEntry);
  } else if (type === 'sales' && invoice.remaining === 0 && updatedRemaining > 0) {
    const party = store.read('parties').find(item => item.id === invoice.partyId);
    if (party?.permanent === false) {
      const delayHours = Number(store.read('settings')[0]?.postingDelayHours) || 24;
      const journal = store.read('journal');
      const existing = journal.find(item => item.invoiceId === invoice.id);
      if (existing) changes.journal = journal.map(item => item.id === existing.id
        ? { ...item, status: 'pending', dueAt: new Date(Date.now() + delayHours * 60 * 60 * 1000).toISOString(), reopenedAt: entry.date }
        : item);
    }
  }
  if (disposition === 'refund') {
    const method = entry.method;
    changes.cashbook = [...store.read('cashbook'), {
      id: id(), returnId: entry.id, accountId: financialAccount.id, type: method,
      direction: type === 'sales' ? 'out' : 'in', amount: total, date: entry.date,
      description: `${kind} refund ${invoice.invoiceNumber}`, creatorId: user.id
    }];
  }
  return store.transaction(changes).then(() => entry);
}

async function createExchangeLocked(store, body, user, idempotencyKey) {
  if (!idempotencyKey || idempotencyKey.length > 100) {
    throw Object.assign(new Error('Idempotency-Key is required'), { status: 400 });
  }
  const previous = store.read('exchanges').find(exchange => exchange.idempotencyKey === idempotencyKey);
  if (previous) return previous;
  const invoices = store.read('sales');
  const original = invoices.find(invoice => invoice.id === body.invoiceId && !invoice.voidedAt);
  if (!original) throw Object.assign(new Error('Original sales invoice was not found'), { status: 404 });
  const customerId = original.ledgerPartyId || original.partyId;
  const customer = store.read('parties').find(party => party.id === customerId && party.status !== 'inactive' &&
    ['customer', 'both'].includes(party.type));
  if (!customer) throw Object.assign(new Error('The original invoice has no active customer ledger account'), { status: 409 });
  const reason = String(body.reason || '').trim();
  if (!reason || reason.length > 500) throw Object.assign(new Error('An exchange reason is required'), { status: 400 });
  const returnedItems = itemize(body.returnItems);
  const previousReturns = store.read('returns').filter(entry => entry.invoiceId === original.id && !entry.reversedAt);
  const returnLines = returnedItems.map((line, index) => {
    const originals = original.items.filter(item => item.name === line.name && Number(item.rate) === line.rate);
    if (!originals.length) throw Object.assign(new Error(`Returned item is not on invoice: ${line.name}`), { status: 400 });
    const eligibleQuantity = sum(originals.map(item => item.quantity));
    const priorQuantity = previousReturns.flatMap(entry => entry.items)
      .filter(item => item.name === line.name && Number(item.rate) === line.rate)
      .reduce((total, item) => total + item.quantity, 0);
    const sameRequestQuantity = returnedItems.slice(0, index)
      .filter(item => item.name === line.name && item.rate === line.rate)
      .reduce((total, item) => total + item.quantity, 0);
    if (line.quantity + priorQuantity + sameRequestQuantity > eligibleQuantity) {
      throw Object.assign(new Error(`Exchange return exceeds eligible quantity for ${line.name}`), { status: 400 });
    }
    return line;
  });
  const returnTotal = sum(returnLines.map(item => item.total));
  const replacementItems = itemize(body.replacementItems);
  const replacementSubtotal = sum(replacementItems.map(item => item.total));
  const replacementDiscount = amount(body.replacementDiscount || 0, 'Replacement discount');
  if (replacementDiscount > replacementSubtotal) {
    throw Object.assign(new Error('Replacement discount cannot exceed its subtotal'), { status: 400 });
  }
  const replacementTotal = money(replacementSubtotal - replacementDiscount);
  if (replacementTotal <= 0) throw Object.assign(new Error('Replacement invoice total must be greater than zero'), { status: 400 });
  const date = body.date ? new Date(body.date) : new Date();
  if (Number.isNaN(date.getTime())) throw Object.assign(new Error('Exchange date is invalid'), { status: 400 });
  const timestamp = date.toISOString();
  const exchangeId = id();
  const returnEntry = {
    id: id(), transactionId: id(), idempotencyKey: `${idempotencyKey}:return`, exchangeId,
    kind: 'sales-return', invoiceId: original.id, invoiceNumber: original.invoiceNumber,
    partyId: customer.id, partyName: customer.name, items: returnLines,
    total: returnTotal, disposition: 'credit', method: 'cash', accountId: null,
    reason, date: timestamp, creatorId: user.id, creator: user.username, reversedAt: null
  };
  const replacementInvoice = {
    id: id(), transactionId: id(), idempotencyKey: `${idempotencyKey}:replacement`,
    exchangeId, invoiceNumber: invoiceNumber(configuredInvoicePrefix(store, 'sales'), invoices.length + 1), partyId: customer.id,
    partyName: customer.name, type: 'sales', createdAt: timestamp, invoiceDate: timestamp.slice(0, 10),
    creatorId: user.id, creator: user.username, items: replacementItems,
    subtotal: replacementSubtotal, discount: replacementDiscount, total: replacementTotal,
    paid: 0, remaining: replacementTotal, status: 'unpaid', paymentStatus: 'unpaid',
    notes: `Replacement for ${original.invoiceNumber}. ${String(body.notes || '').slice(0, 1800)}`.trim(),
    voidedAt: null
  };
  const exchange = {
    id: exchangeId, idempotencyKey, originalInvoiceId: original.id,
    replacementInvoiceId: replacementInvoice.id, returnId: returnEntry.id,
    partyId: customer.id, partyName: customer.name, returnTotal, replacementTotal,
    difference: money(replacementTotal - returnTotal), reason, date: timestamp,
    creatorId: user.id, creator: user.username
  };
  const returns = [...store.read('returns'), returnEntry];
  const updatedRemaining = outstanding(original, returnCredits(store, original.id) + returnTotal);
  const updatedOriginal = {
    ...original, remaining: updatedRemaining,
    status: updatedRemaining === 0 ? 'paid' : original.paid ? 'partial' : 'unpaid',
    paymentStatus: updatedRemaining === 0 ? 'paid' : original.paid ? 'partial' : 'unpaid'
  };
  const delayHours = Number(store.read('settings')[0]?.postingDelayHours) || 24;
  const journal = [...store.read('journal')];
  journal.push({
    id: id(), invoiceId: replacementInvoice.id, partyId: customer.id,
    customerType: customer.permanent ? 'permanent' : 'temporary',
    createdAt: timestamp, dueAt: new Date(date.getTime() + delayHours * 60 * 60 * 1000).toISOString(),
    status: 'pending'
  });
  const updatedJournal = updatedRemaining === 0
    ? journal.map(entry => entry.invoiceId === original.id && entry.status === 'pending'
      ? { ...entry, status: 'settled', settledAt: timestamp, settledReason: 'Exchange return credit cleared the balance' }
      : entry)
    : journal;
  const ledger = [...store.read('ledger'), {
    id: id(), partyId: customer.id, invoiceId: original.id, returnId: returnEntry.id,
    type: 'sales-return', direction: 'credit', amount: returnTotal, date: timestamp,
    description: reason, createdBy: user.id
  }];
  const existingReceivable = sum(store.read('accountingEntries').flatMap(entry => entry.lines)
    .filter(line => line.accountType === 'accounts-receivable' && line.partyId === customer.id)
    .map(line => line.debit - line.credit));
  const remainingReceivable = money(existingReceivable + replacementTotal - returnTotal);
  const advanceEntry = remainingReceivable < 0
    ? accountingEntry(user, 'exchange.advance', exchangeId, timestamp, 'Exchange credit held as customer advance', [
      accountingLine('accounts-receivable', 'debit', -remainingReceivable, { partyId: customer.id }),
      accountingLine('customer-advances', 'credit', -remainingReceivable, { partyId: customer.id })
    ])
    : null;
  const accountingEntries = [...store.read('accountingEntries'),
    returnPosting(returnEntry, user),
    invoicePosting(replacementInvoice, user),
    ...(advanceEntry ? [advanceEntry] : [])
  ];
  await store.transaction({
    sales: [...invoices.map(invoice => invoice.id === original.id ? updatedOriginal : invoice), replacementInvoice],
    returns, exchanges: [...store.read('exchanges'), exchange], journal: updatedJournal, ledger,
    accountingEntries,
    audit: [...store.read('audit'),
      event(user, 'sales-return.created', 'return', returnEntry.id, { reason, newValues: returnEntry }),
      event(user, 'sale.created', 'sales', replacementInvoice.id, { newValues: replacementInvoice }),
      event(user, 'exchange.completed', 'exchange', exchange.id, { newValues: exchange })
    ],
    notifications: [...store.read('notifications'), notification(
      'exchange-recorded', exchange.id,
      `Exchange completed for ${customer.name}: returned ${returnTotal.toFixed(2)}, replacement ${replacementTotal.toFixed(2)}`,
      timestamp
    )]
  });
  return exchange;
}

async function reverseExchangeLocked(store, exchangeId, reason, user) {
  const reasonText = String(reason || '').trim();
  if (!reasonText || reasonText.length > 500) {
    throw Object.assign(new Error('An exchange reversal reason of 1–500 characters is required'), { status: 400 });
  }
  const exchanges = store.read('exchanges');
  const exchange = exchanges.find(item => item.id === exchangeId);
  if (!exchange || exchange.reversedAt) {
    throw Object.assign(new Error('Exchange not found or already reversed'), { status: 404 });
  }
  const returns = store.read('returns');
  const returnEntry = returns.find(item => item.id === exchange.returnId && !item.reversedAt);
  const sales = store.read('sales');
  const replacement = sales.find(item => item.id === exchange.replacementInvoiceId && !item.voidedAt);
  if (!returnEntry || !replacement) throw Object.assign(new Error('Exchange components are incomplete'), { status: 409 });
  if (store.read('payments').some(payment => payment.invoiceIds.includes(replacement.id) && !payment.reversedAt) ||
      returns.some(entry => entry.invoiceId === replacement.id && !entry.reversedAt)) {
    throw Object.assign(new Error('Reverse payments or returns on the replacement invoice before reversing this exchange'), { status: 409 });
  }
  const now = new Date().toISOString();
  const reversedReturn = { ...returnEntry, reversedAt: now, reversedBy: user.id, reversalReason: reasonText };
  const updatedReturns = returns.map(item => item.id === returnEntry.id ? reversedReturn : item);
  const original = sales.find(item => item.id === exchange.originalInvoiceId);
  if (!original) throw Object.assign(new Error('Original sales invoice is missing'), { status: 409 });
  const temporaryStore = { read: collection => collection === 'returns' ? updatedReturns : store.read(collection) };
  const originalRemaining = outstanding(original, returnCredits(temporaryStore, original.id));
  const updatedOriginal = {
    ...original, remaining: originalRemaining,
    status: originalRemaining === 0 ? 'paid' : original.paid ? 'partial' : 'unpaid',
    paymentStatus: originalRemaining === 0 ? 'paid' : original.paid ? 'partial' : 'unpaid'
  };
  const voidedReplacement = {
    ...replacement, voidedAt: now, voidedBy: user.id, voidReason: `Exchange reversal: ${reasonText}`,
    remaining: 0, status: 'voided', paymentStatus: 'voided'
  };
  const updatedExchange = { ...exchange, reversedAt: now, reversedBy: user.id, reversalReason: reasonText };
  const accountingEntries = [
    reversedAccountingEntry(store, 'return', returnEntry.id, user, now, `Exchange return reversal: ${reasonText}`),
    reversedAccountingEntry(store, 'sales.invoice', replacement.id, user, now, `Exchange replacement reversal: ${reasonText}`)
  ];
  if (store.read('accountingEntries').some(entry => entry.sourceType === 'exchange.advance' && entry.sourceId === exchange.id)) {
    accountingEntries.push(reversedAccountingEntry(store, 'exchange.advance', exchange.id, user, now, `Exchange advance reversal: ${reasonText}`));
  }
  let journal = store.read('journal').map(entry => entry.invoiceId === replacement.id
    ? { ...entry, status: 'cancelled', cancelledAt: now, cancelledBy: user.id }
    : entry);
  const originalJournal = journal.find(entry => entry.invoiceId === original.id);
  if (originalRemaining > 0 && originalJournal?.status === 'settled') {
    const party = store.read('parties').find(item => item.id === original.partyId);
    if (party?.permanent === false) {
      const delayHours = Number(store.read('settings')[0]?.postingDelayHours) || 24;
      journal = journal.map(entry => entry.id === originalJournal.id
        ? { ...entry, status: 'pending', dueAt: new Date(Date.now() + delayHours * 60 * 60 * 1000).toISOString(), reopenedAt: now }
        : entry);
    }
  }
  await store.transaction({
    sales: sales.map(item => item.id === original.id ? updatedOriginal : item.id === replacement.id ? voidedReplacement : item),
    returns: updatedReturns,
    exchanges: exchanges.map(item => item.id === exchange.id ? updatedExchange : item),
    journal,
    ledger: [...store.read('ledger'), {
      id: id(), partyId: returnEntry.partyId, invoiceId: returnEntry.invoiceId, returnId: returnEntry.id,
      type: 'exchange-reversal', direction: 'debit', amount: returnEntry.total, date: now,
      description: reasonText, createdBy: user.id
    }],
    accountingEntries: [...store.read('accountingEntries'), ...accountingEntries],
    notifications: [...store.read('notifications'), notification(
      'transaction-reversed', exchange.id, `Exchange for ${exchange.partyName} reversed: ${reasonText}`, now
    )],
    audit: [...store.read('audit'), event(user, 'exchange.reversed', 'exchange', exchange.id, {
      reason: reasonText, previousValues: exchange, newValues: updatedExchange
    })]
  });
  return updatedExchange;
}

async function reversePaymentLocked(store, paymentId, reason, user) {
  if (!String(reason || '').trim()) throw Object.assign(new Error('A reversal reason is required'), { status: 400 });
  const payments = store.read('payments');
  const payment = payments.find(item => item.id === paymentId);
  if (!payment || payment.reversedAt) throw Object.assign(new Error('Payment not found or already reversed'), { status: 404 });
  const type = payment.direction === 'receipt' ? 'sales' : 'purchases';
  const invoices = store.read(type);
  const creditByInvoice = new Map();
  for (const entry of store.read('returns').filter(r => r.invoiceId && !r.reversedAt && r.disposition === 'credit')) {
    creditByInvoice.set(entry.invoiceId, (creditByInvoice.get(entry.invoiceId) || 0) + entry.total);
  }
  const allocations = new Map(payment.allocations.map(item => [item.invoiceId, item.amount]));
  const updatedInvoices = invoices.map(invoice => {
    const allocated = allocations.get(invoice.id);
    if (!allocated) return invoice;
    const paid = money(invoice.paid - allocated);
    if (paid < 0 || invoice.total - paid - (creditByInvoice.get(invoice.id) || 0) < 0) {
      throw Object.assign(new Error('Payment cannot be reversed because linked adjustments exceed the remaining invoice amount'), { status: 409 });
    }
    const remaining = outstanding({ ...invoice, paid }, creditByInvoice.get(invoice.id) || 0);
    return { ...invoice, paid, remaining, status: remaining ? (paid ? 'partial' : 'unpaid') : 'paid', paymentStatus: remaining ? (paid ? 'partial' : 'unpaid') : 'paid' };
  });
  const now = new Date().toISOString();
  const updatedPayment = { ...payment, reversedAt: now, reversedBy: user.id, reversalReason: reason.trim() };
  const cashbook = [...store.read('cashbook'), {
    id: id(), paymentId: payment.id, accountId: payment.accountId || resolveFinancialAccount(store, null, payment.method).id, type: payment.method,
    direction: payment.direction === 'receipt' ? 'out' : 'in', amount: payment.amount, date: now,
    description: `Reversal: ${reason.trim()}`, creatorId: user.id
  }];
  const changes = {
    [type]: updatedInvoices,
    payments: payments.map(item => item.id === payment.id ? updatedPayment : item),
    cashbook,
    accountingEntries: [...store.read('accountingEntries'), reversedAccountingEntry(store, 'payment', payment.id, user, now, `Payment reversal: ${reason.trim()}`)],
    notifications: [...store.read('notifications'), notification(
      'transaction-reversed', payment.id, `Payment for ${payment.partyName} reversed: ${reason.trim()}`, now
    )],
    audit: [...store.read('audit'), event(user, 'payment.reversed', 'payment', payment.id, { reason: reason.trim(), previousValues: payment, newValues: updatedPayment })]
  };
  for (const invoice of updatedInvoices) {
    const old = invoices.find(item => item.id === invoice.id);
    if (old && old.remaining === 0 && invoice.remaining > 0) {
      const party = store.read('parties').find(item => item.id === invoice.partyId);
      if (party?.permanent === false) {
        const journal = changes.journal || store.read('journal');
        changes.journal = journal.map(entry => entry.invoiceId === invoice.id && entry.status === 'settled'
          ? { ...entry, status: 'pending', dueAt: new Date(Date.now() + (Number(store.read('settings')[0]?.postingDelayHours) || 24) * 60 * 60 * 1000).toISOString(), reopenedAt: now }
          : entry);
      }
    }
  }
  await store.transaction(changes);
  return updatedPayment;
}

async function reverseReturnLocked(store, returnId, reason, user) {
  const reasonText = String(reason || '').trim();
  if (!reasonText) throw Object.assign(new Error('A reversal reason is required'), { status: 400 });
  const returns = store.read('returns');
  const entry = returns.find(item => item.id === returnId);
  if (!entry || entry.reversedAt) throw Object.assign(new Error('Return not found or already reversed'), { status: 404 });
  if (entry.exchangeId) throw Object.assign(new Error('Reverse this return through its linked exchange record'), { status: 409 });
  const type = entry.kind === 'sales-return' ? 'sales' : 'purchases';
  const invoice = store.read(type).find(item => item.id === entry.invoiceId);
  if (!invoice) throw Object.assign(new Error('Linked invoice is missing'), { status: 409 });
  const now = new Date().toISOString();
  const reversed = { ...entry, reversedAt: now, reversedBy: user.id, reversalReason: reasonText };
  const temporaryStore = { read: collection => collection === 'returns' ? returns.map(item => item.id === entry.id ? reversed : item) : store.read(collection) };
  const credits = returnCredits(temporaryStore, invoice.id);
  const updatedInvoice = { ...invoice, remaining: outstanding(invoice, credits) };
  const changes = {
    returns: returns.map(item => item.id === entry.id ? reversed : item),
    [type]: store.read(type).map(item => item.id === invoice.id ? updatedInvoice : item),
    ledger: [...store.read('ledger'), { id: id(), partyId: entry.partyId, invoiceId: entry.invoiceId, returnId: entry.id, type: 'return-reversal', direction: type === 'sales' ? 'debit' : 'credit', amount: entry.total, date: now, description: reasonText, createdBy: user.id }],
    accountingEntries: [...store.read('accountingEntries'), reversedAccountingEntry(store, 'return', entry.id, user, now, `Return reversal: ${reasonText}`)],
    notifications: [...store.read('notifications'), notification(
      'transaction-reversed', entry.id, `Return for ${entry.partyName} reversed: ${reasonText}`, now
    )],
    audit: [...store.read('audit'), event(user, 'return.reversed', 'return', entry.id, { reason: reasonText, previousValues: entry, newValues: reversed })]
  };
  if (type === 'sales' && invoice.remaining === 0 && updatedInvoice.remaining > 0) {
    const party = store.read('parties').find(item => item.id === invoice.partyId);
    const journal = store.read('journal');
    const settledEntry = journal.find(item => item.invoiceId === invoice.id && item.status === 'settled');
    if (party?.permanent === false && settledEntry) {
    const delayHours = Number(store.read('settings')[0]?.postingDelayHours) || 24;
    changes.journal = journal.map(item => item.id === settledEntry.id
      ? { ...item, status: 'pending', dueAt: new Date(Date.now() + delayHours * 60 * 60 * 1000).toISOString(), reopenedAt: now }
      : item);
    }
  }
  if (entry.disposition === 'refund') {
    const accountId = entry.accountId || resolveFinancialAccount(store, null, entry.method || 'cash').id;
    const direction = entry.kind === 'sales-return' ? 'in' : 'out';
    changes.cashbook = [...store.read('cashbook'), {
      id: id(), returnId: entry.id, accountId, type: entry.method || 'cash',
      direction, amount: entry.total, date: now,
      description: `Return reversal: ${reasonText}`, creatorId: user.id
    }];
  }
  await store.transaction(changes);
  return reversed;
}

const createInvoice = (...args) => args[0].exclusive(() => createInvoiceLocked(...args));
const editInvoice = (...args) => args[0].exclusive(() => editInvoiceLocked(...args));
const voidInvoice = (...args) => args[0].exclusive(() => voidInvoiceLocked(...args));
const createParty = (...args) => args[0].exclusive(() => createPartyLocked(...args));
const postPayment = (...args) => args[0].exclusive(() => postPaymentLocked(...args));
const createReturn = (...args) => args[0].exclusive(() => createReturnLocked(...args));
const createExchange = (...args) => args[0].exclusive(() => createExchangeLocked(...args));
const reversePayment = (...args) => args[0].exclusive(() => reversePaymentLocked(...args));
const reverseReturn = (...args) => args[0].exclusive(() => reverseReturnLocked(...args));
const reverseExchange = (...args) => args[0].exclusive(() => reverseExchangeLocked(...args));
const createFinancialAccount = (...args) => args[0].exclusive(() => createFinancialAccountLocked(...args));
const transferFunds = (...args) => args[0].exclusive(() => transferFundsLocked(...args));
const reconcileFinancialAccount = (...args) => args[0].exclusive(() => reconcileFinancialAccountLocked(...args));

module.exports = {
  amount, itemize, createInvoice, editInvoice, voidInvoice, createParty, postPayment, createReturn, createExchange, reversePayment, reverseReturn, reverseExchange,
  notification,
  calculateBalances, partyStatement, processJournal, linkJournalEntry, postJournalEntry, outstanding, event, id, money, sum,
  ensureDefaultFinancialAccounts, createFinancialAccount, financialAccountStatements,
  transferFunds, reconcileFinancialAccount, ensureAccountingEntries, trialBalance, profitAndLoss, balanceSheet,
  accountingEntry, accountingLine, resolveFinancialAccount
};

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
const invoiceNumber = (prefix, sequence) => `${prefix}-${new Date().toISOString().slice(0, 10).replaceAll('-', '')}-${String(sequence).padStart(4, '0')}`;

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
    id: id(), transactionId: id(), invoiceNumber: invoiceNumber(type === 'sales' ? 'SAL' : 'PUR', records.length + 1),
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
    audit: [...store.read('audit'), event(user, `${type.slice(0, -1)}.created`, type, invoice.id, { newValues: invoice })]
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
    const payment = {
      id: id(), transactionId: id(), idempotencyKey: `${idempotencyKey}:initial-payment`,
      direction: type === 'sales' ? 'receipt' : 'supplier-payment', partyId: party.id,
      partyName: party.name, invoiceIds: [invoice.id], allocations: [{ invoiceId: invoice.id, amount: paid }],
      amount: paid, date: now, method: body.paymentMethod === 'bank' ? 'bank' : 'cash',
      reference: 'Initial invoice payment', creatorId: user.id, creator: user.username, reversedAt: null
    };
    changes.payments = [...store.read('payments'), payment];
    changes.cashbook = [...store.read('cashbook'), {
      id: id(), paymentId: payment.id, type: payment.method, direction: type === 'sales' ? 'in' : 'out',
      amount: paid, date: now, description: `${payment.direction} ${invoice.invoiceNumber}`, creatorId: user.id
    }];
  }
  return store.transaction(changes).then(() => invoice);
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
    audit: [...store.read('audit'), event(user, 'party.created', 'party', party.id, { newValues: party })]
  };
  if (opening) changes.ledger = [...store.read('ledger'), {
    id: id(), partyId: party.id, type: 'opening-balance', direction,
    amount: opening, date: party.createdAt, description: 'Opening balance', createdBy: user.id
  }];
  return store.transaction(changes).then(() => party);
}

function returnCredits(store, invoiceId) {
  return sum(store.read('returns').filter(entry => entry.invoiceId === invoiceId && !entry.reversedAt && entry.disposition === 'credit').map(entry => entry.total));
}

function returnRefunds(store, invoiceId) {
  return sum(store.read('returns').filter(entry => entry.invoiceId === invoiceId && !entry.reversedAt && entry.disposition === 'refund').map(entry => entry.total));
}

function outstanding(invoice, credits = 0, refunds = 0) {
  const refundAdjustment = invoice.type === 'sales' ? refunds : 0;
  return invoice.voidedAt ? 0 : money(Math.max(0, invoice.total - (invoice.paid || 0) - credits + refundAdjustment));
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
  if (money(allocations.reduce((n, a) => n + a.amount, 0)) !== amountValue) {
    throw Object.assign(new Error('Allocations must equal the payment amount'), { status: 400 });
  }
  const seen = new Set();
  for (const allocation of allocations) {
    const invoice = invoices.find(record => record.id === allocation.invoiceId && record.partyId === party.id);
    if (!invoice || invoice.voidedAt || seen.has(invoice.id) || allocation.amount <= 0 || allocation.amount > outstanding(invoice, returnCredits(store, invoice.id))) {
      throw Object.assign(new Error('Invalid allocation or payment exceeds outstanding invoice balance'), { status: 400 });
    }
    seen.add(invoice.id);
  }
  const parsedDate = body.date ? new Date(body.date) : new Date();
  if (Number.isNaN(parsedDate.getTime())) throw Object.assign(new Error('Payment date is invalid'), { status: 400 });
  const now = parsedDate.toISOString();
  const payment = {
    id: id(), transactionId: id(), idempotencyKey, direction, partyId: party.id, partyName: party.name,
    invoiceIds: allocations.map(a => a.invoiceId), allocations, amount: amountValue, date: now,
    method: body.method === 'bank' ? 'bank' : 'cash', reference: String(body.reference || '').slice(0, 120),
    notes: String(body.notes || '').slice(0, 1000), creatorId: user.id, creator: user.username, reversedAt: null
  };
  const updated = invoices.map(invoice => {
    const allocation = allocations.find(item => item.invoiceId === invoice.id);
    if (!allocation) return invoice;
    const paid = money(invoice.paid + allocation.amount);
    const remaining = outstanding({ ...invoice, paid }, returnCredits(store, invoice.id), returnRefunds(store, invoice.id));
    return { ...invoice, paid, remaining, status: remaining === 0 ? 'paid' : paid ? 'partial' : 'unpaid', paymentStatus: remaining === 0 ? 'paid' : paid ? 'partial' : 'unpaid' };
  });
  const journal = store.read('journal').map(entry => {
    const invoice = updated.find(item => item.id === entry.invoiceId);
    if (!invoice || invoice.remaining !== 0) return entry;
    return { ...entry, status: 'settled', settledAt: now };
  });
  const cashbook = [...store.read('cashbook'), {
    id: id(), paymentId: payment.id, type: payment.method, direction: direction === 'receipt' ? 'in' : 'out',
    amount: amountValue, date: now, description: direction, creatorId: user.id
  }];
  const audit = [...store.read('audit'), event(user, 'payment.created', 'payment', payment.id, { newValues: payment })];
  await store.transaction({ [type]: updated, payments: [...store.read('payments'), payment], journal, cashbook, audit });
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

function partyStatement(store, party, asOf) {
  const records = [];
  for (const opening of store.read('ledger').filter(row => row.partyId === party.id && row.type === 'opening-balance')) {
    records.push({ date: opening.date, type: 'Opening balance', reference: opening.id, debit: opening.direction === 'debit' ? opening.amount : 0, credit: opening.direction === 'credit' ? opening.amount : 0 });
  }
  for (const invoice of store.read('sales').filter(row => row.partyId === party.id && !row.voidedAt)) {
    records.push({ date: invoice.invoiceDate, type: 'Sale', reference: invoice.invoiceNumber, debit: invoice.total, credit: 0 });
  }
  for (const invoice of store.read('purchases').filter(row => row.partyId === party.id && !row.voidedAt)) {
    records.push({ date: invoice.invoiceDate, type: 'Purchase', reference: invoice.invoiceNumber, debit: 0, credit: invoice.total });
  }
  for (const payment of store.read('payments').filter(row => row.partyId === party.id)) {
    const side = payment.direction === 'receipt' ? 'credit' : 'debit';
    records.push({ date: payment.date, type: payment.reversedAt ? 'Payment reversal' : payment.direction, reference: payment.reference || payment.id, debit: side === 'debit' ? payment.amount : 0, credit: side === 'credit' ? payment.amount : 0 });
    if (payment.reversedAt) records.push({ date: payment.reversedAt, type: 'Payment reversal', reference: payment.id, debit: side === 'credit' ? payment.amount : 0, credit: side === 'debit' ? payment.amount : 0 });
  }
  for (const entry of store.read('returns').filter(row => row.partyId === party.id)) {
    const debit = entry.kind === 'purchase-return' || entry.disposition === 'refund';
    records.push({ date: entry.date, type: entry.kind, reference: entry.invoiceNumber, debit: debit ? entry.total : 0, credit: debit ? 0 : entry.total });
    if (entry.reversedAt) records.push({ date: entry.reversedAt, type: 'Return reversal', reference: entry.invoiceNumber, debit: debit ? 0 : entry.total, credit: debit ? entry.total : 0 });
  }
  const cutoff = asOf ? new Date(asOf).getTime() : Infinity;
  const dated = records.filter(row => Number.isFinite(Date.parse(row.date)) && Date.parse(row.date) <= cutoff);
  dated.sort((a, b) => a.date.localeCompare(b.date) || a.reference.localeCompare(b.reference));
  let running = 0;
  for (const row of dated) {
    running = money(running + row.debit - row.credit);
    row.balance = running;
  }
  return { party, records: dated, currentBalance: running, receivable: party.type === 'customer' || party.type === 'both' ? Math.max(running, 0) : 0, payable: party.type === 'supplier' || party.type === 'both' ? Math.max(-running, 0) : 0 };
}

async function processJournal(store, now = Date.now()) {
  const settings = store.read('settings')[0] || {};
  const journal = store.read('journal');
  const sales = store.read('sales');
  const parties = store.read('parties');
  const audit = store.read('audit');
  const notifications = store.read('notifications');
  let changed = false;
  const next = journal.map(entry => {
    const invoice = sales.find(item => item.id === entry.invoiceId);
    if (!invoice || entry.status !== 'pending') return entry;
    const party = parties.find(item => item.id === entry.partyId);
    if (party && party.permanent === false && Date.parse(entry.dueAt) <= now && !notifications.some(item => item.entityId === invoice.id && item.type === 'temporary-overdue')) {
      notifications.push({ id: id(), type: 'temporary-overdue', entityId: invoice.id, message: `Temporary customer invoice ${invoice.invoiceNumber} remains unpaid`, createdAt: new Date(now).toISOString(), read: false });
      changed = true;
    }
    if (settings.autoLedgerPosting !== false && party?.permanent && Date.parse(entry.dueAt) <= now) {
      changed = true;
      return { ...entry, status: 'posted', postedAt: new Date(now).toISOString(), postedBy: 'scheduler' };
    }
    return entry;
  });
  if (!changed) return false;
  const postingEvents = next.filter((entry, index) => entry.status === 'posted' && journal[index].status !== 'posted')
    .map(entry => ({ id: id(), timestamp: new Date(now).toISOString(), userId: 'system', username: 'scheduler', action: 'journal.ledger-posted', entityType: 'sale', entityId: entry.invoiceId, reason: 'Automatic idempotent workflow transition' }));
  await store.transaction({ journal: next, notifications, audit: [...audit, ...postingEvents] });
  return true;
}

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
  if (type === 'purchases' && disposition === 'refund') {
    throw Object.assign(new Error('Supplier cash refunds require debit-balance accounting, which is not supported yet; record a payable credit instead'), { status: 400 });
  }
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
  const entry = {
    id: id(), transactionId: id(), idempotencyKey, kind, invoiceId: invoice.id,
    invoiceNumber: invoice.invoiceNumber, partyId: invoice.partyId, partyName: invoice.partyName,
    items: lines, total, disposition, method: body.method === 'bank' ? 'bank' : 'cash', reason, date: now.toISOString(),
    creatorId: user.id, creator: user.username, reversedAt: null
  };
  const returns = [...store.read('returns'), entry];
  const temporaryStore = { read: collection => collection === 'returns' ? returns : store.read(collection) };
  const updatedRemaining = outstanding(invoice, returnCredits(temporaryStore, invoice.id), returnRefunds(temporaryStore, invoice.id));
  const updatedInvoice = { ...invoice, remaining: updatedRemaining };
  const changes = {
    returns,
    [type]: store.read(type).map(item => item.id === invoice.id ? updatedInvoice : item),
    ledger: [...store.read('ledger'), { id: id(), partyId: invoice.partyId, invoiceId: invoice.id, returnId: entry.id, type: kind, direction: type === 'sales' ? 'credit' : 'debit', amount: total, date: entry.date, description: reason, createdBy: user.id }],
    audit: [...store.read('audit'), event(user, `${kind}.created`, 'return', entry.id, { reason, newValues: entry })]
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
      id: id(), returnId: entry.id, type: method,
      direction: type === 'sales' ? 'out' : 'in', amount: total, date: entry.date,
      description: `${kind} refund ${invoice.invoiceNumber}`, creatorId: user.id
    }];
  }
  return store.transaction(changes).then(() => entry);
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
    const refunds = returnRefunds(store, invoice.id);
    if (paid < 0 || invoice.total - paid - (creditByInvoice.get(invoice.id) || 0) + (type === 'sales' ? refunds : 0) < 0) {
      throw Object.assign(new Error('Payment cannot be reversed because linked adjustments exceed the remaining invoice amount'), { status: 409 });
    }
    const remaining = outstanding({ ...invoice, paid }, creditByInvoice.get(invoice.id) || 0, refunds);
    return { ...invoice, paid, remaining, status: remaining ? (paid ? 'partial' : 'unpaid') : 'paid', paymentStatus: remaining ? (paid ? 'partial' : 'unpaid') : 'paid' };
  });
  const now = new Date().toISOString();
  const updatedPayment = { ...payment, reversedAt: now, reversedBy: user.id, reversalReason: reason.trim() };
  const cashbook = [...store.read('cashbook'), {
    id: id(), paymentId: payment.id, type: payment.method,
    direction: payment.direction === 'receipt' ? 'out' : 'in', amount: payment.amount, date: now,
    description: `Reversal: ${reason.trim()}`, creatorId: user.id
  }];
  const changes = {
    [type]: updatedInvoices,
    payments: payments.map(item => item.id === payment.id ? updatedPayment : item),
    cashbook,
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
  const type = entry.kind === 'sales-return' ? 'sales' : 'purchases';
  const invoice = store.read(type).find(item => item.id === entry.invoiceId);
  if (!invoice) throw Object.assign(new Error('Linked invoice is missing'), { status: 409 });
  const now = new Date().toISOString();
  const reversed = { ...entry, reversedAt: now, reversedBy: user.id, reversalReason: reasonText };
  const temporaryStore = { read: collection => collection === 'returns' ? returns.map(item => item.id === entry.id ? reversed : item) : store.read(collection) };
  const credits = returnCredits(temporaryStore, invoice.id);
  const refunds = returnRefunds(temporaryStore, invoice.id);
  const updatedInvoice = { ...invoice, remaining: outstanding(invoice, credits, refunds) };
  const changes = {
    returns: returns.map(item => item.id === entry.id ? reversed : item),
    [type]: store.read(type).map(item => item.id === invoice.id ? updatedInvoice : item),
    ledger: [...store.read('ledger'), { id: id(), partyId: entry.partyId, invoiceId: entry.invoiceId, returnId: entry.id, type: 'return-reversal', direction: type === 'sales' ? 'debit' : 'credit', amount: entry.total, date: now, description: reasonText, createdBy: user.id }],
    audit: [...store.read('audit'), event(user, 'return.reversed', 'return', entry.id, { reason: reasonText, previousValues: entry, newValues: reversed })]
  };
  if (entry.disposition === 'refund') changes.cashbook = [...store.read('cashbook'), {
    id: id(), returnId: entry.id, type: entry.method || 'cash',
    direction: 'in', amount: entry.total, date: now,
    description: `Return reversal: ${reasonText}`, creatorId: user.id
  }];
  await store.transaction(changes);
  return reversed;
}

const createInvoice = (...args) => args[0].exclusive(() => createInvoiceLocked(...args));
const createParty = (...args) => args[0].exclusive(() => createPartyLocked(...args));
const postPayment = (...args) => args[0].exclusive(() => postPaymentLocked(...args));
const createReturn = (...args) => args[0].exclusive(() => createReturnLocked(...args));
const reversePayment = (...args) => args[0].exclusive(() => reversePaymentLocked(...args));
const reverseReturn = (...args) => args[0].exclusive(() => reverseReturnLocked(...args));

module.exports = { amount, itemize, createInvoice, createParty, postPayment, createReturn, reversePayment, reverseReturn, calculateBalances, partyStatement, processJournal, outstanding, event, id, money, sum };

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { JsonStore } = require('../src/storage/json-store');
const { createParty, createInvoice, postPayment, createReturn, reverseReturn, reversePayment, calculateBalances, processJournal } = require('../src/services/accounting');
const { createBackup, inspectBackup, restoreBackup, listBackups } = require('../src/services/backup');
const { JsonSessionStore } = require('../src/storage/session-store');

async function fixture(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'mashallah-test-'));
  const store = new JsonStore(directory);
  await store.initialize();
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  return store;
}
const admin = { id: 'test-admin', username: 'test-admin' };

test('JSON transaction persists coordinated collections and recovers a prepared WAL', async t => {
  const store = await fixture(t);
  await store.transaction({ parties: [{ id: 'p1', name: 'Example customer' }], audit: [{ id: 'e1' }] }, 'op-1');
  assert.equal(store.read('parties').length, 1);
  assert.equal(store.read('audit').length, 1);
  const wal = { id: 'interrupted', collections: ['parties', 'sales'], after: { parties: [{ id: 'p2' }], sales: [{ id: 's1' }] } };
  await fs.writeFile(path.join(store.directory, 'transaction-wal.json'), JSON.stringify(wal));
  const reopened = new JsonStore(store.directory);
  await reopened.initialize();
  assert.equal(reopened.read('parties')[0].id, 'p2');
  assert.equal(reopened.read('sales')[0].id, 's1');
  await assert.rejects(fs.access(path.join(store.directory, 'transaction-wal.json')));
});

test('sales, partial receipts, idempotency, and balances remain consistent', async t => {
  const store = await fixture(t);
  const customer = await createParty(store, { name: 'A. Customer', type: 'customer' }, admin);
  const invoice = await createInvoice(store, 'sales', {
    partyId: customer.id, items: [{ name: 'Brake pad', quantity: 2, rate: 25 }],
    paidAmount: 10, paymentMethod: 'cash'
  }, admin, 'sale-key-1');
  assert.equal(invoice.total, 50);
  assert.equal(invoice.remaining, 40);
  const duplicate = await createInvoice(store, 'sales', {
    partyId: customer.id, items: [{ name: 'ignored', quantity: 1, rate: 1 }]
  }, admin, 'sale-key-1');
  assert.equal(duplicate.id, invoice.id);
  const payment = await postPayment(store, {
    direction: 'receipt', partyId: customer.id, amount: 15, method: 'bank',
    allocations: [{ invoiceId: invoice.id, amount: 15 }]
  }, admin, 'payment-key-1');
  assert.equal(payment.amount, 15);
  const repeated = await postPayment(store, { amount: 15 }, admin, 'payment-key-1');
  assert.equal(repeated.id, payment.id);
  assert.equal(store.read('sales')[0].remaining, 25);
  assert.deepEqual(calculateBalances(store), { receivables: 25, payables: 0, cash: 10, bank: 15 });
});

test('invoice validation rejects excess payment and payment over-allocation', async t => {
  const store = await fixture(t);
  const supplier = await createParty(store, { name: 'Example supplier', type: 'supplier' }, admin);
  await assert.rejects(() => createInvoice(store, 'purchases', {
    partyId: supplier.id, items: [{ name: 'Oil filter', quantity: 1, rate: 5 }], paidAmount: 6
  }, admin, 'invalid-sale'), /cannot exceed invoice total/);
  const purchase = await createInvoice(store, 'purchases', {
    partyId: supplier.id, items: [{ name: 'Oil filter', quantity: 1, rate: 5 }]
  }, admin, 'purchase-1');
  await assert.rejects(postPayment(store, {
    direction: 'supplier-payment', partyId: supplier.id, amount: 6,
    allocations: [{ invoiceId: purchase.id, amount: 6 }]
  }, admin, 'overpay'), /exceeds outstanding/);
  assert.equal(store.read('purchases')[0].remaining, 5);
});

test('temporary customers are stored separately from permanent accounts', async t => {
  const store = await fixture(t);
  const invoice = await createInvoice(store, 'sales', {
    customerType: 'temporary', customerName: 'Walk-in', mobile: '5550100',
    items: [{ name: 'Bulb', quantity: 1, rate: 8 }]
  }, admin, 'temporary-sale');
  assert.equal(store.read('parties')[0].permanent, false);
  assert.equal(store.read('journal')[0].customerType, 'temporary');
  assert.equal(store.read('journal')[0].invoiceId, invoice.id);
});

test('concurrent duplicate submissions create one invoice and one cash movement', async t => {
  const store = await fixture(t);
  const customer = await createParty(store, { name: 'Concurrent customer', type: 'customer' }, admin);
  const request = () => createInvoice(store, 'sales', {
    partyId: customer.id, items: [{ name: 'Mirror', quantity: 1, rate: 12 }], paidAmount: 12
  }, admin, 'same-request');
  const [first, second] = await Promise.all([request(), request()]);
  assert.equal(first.id, second.id);
  assert.equal(store.read('sales').length, 1);
  assert.equal(store.read('payments').length, 1);
  assert.equal(store.read('cashbook').length, 1);
});

test('sales credit returns adjust receivables and auditable reversals restore them', async t => {
  const store = await fixture(t);
  const customer = await createParty(store, { name: 'Return customer', type: 'customer' }, admin);
  const invoice = await createInvoice(store, 'sales', {
    partyId: customer.id, items: [{ name: 'Lamp', quantity: 2, rate: 50 }]
  }, admin, 'return-sale');
  const returned = await createReturn(store, {
    kind: 'sales-return', invoiceId: invoice.id, reason: 'Wrong item',
    disposition: 'credit', items: [{ name: 'Lamp', quantity: 1, rate: 50 }]
  }, admin, 'return-key');
  assert.equal(returned.total, 50);
  assert.equal(calculateBalances(store).receivables, 50);
  await assert.rejects(() => createReturn(store, {
    kind: 'sales-return', invoiceId: invoice.id, reason: 'Over return',
    items: [{ name: 'Lamp', quantity: 2, rate: 50 }]
  }, admin, 'too-many'), /exceeds eligible quantity/);
  await reverseReturn(store, returned.id, 'Customer brought item back', admin);
  assert.equal(calculateBalances(store).receivables, 100);
});

test('cash refund reopens a paid sale balance; payment reversal restores the cash movement', async t => {
  const store = await fixture(t);
  const customer = await createParty(store, { name: 'Refund customer', type: 'customer' }, admin);
  const invoice = await createInvoice(store, 'sales', {
    partyId: customer.id, items: [{ name: 'Mirror', quantity: 1, rate: 40 }], paidAmount: 40
  }, admin, 'refund-sale');
  const returned = await createReturn(store, {
    kind: 'sales-return', invoiceId: invoice.id, reason: 'Damaged',
    disposition: 'refund', method: 'cash', items: [{ name: 'Mirror', quantity: 0.25, rate: 40 }]
  }, admin, 'refund-key');
  assert.equal(returned.total, 10);
  assert.equal(calculateBalances(store).receivables, 10);
  assert.equal(calculateBalances(store).cash, 30);
  await reversePayment(store, store.read('payments')[0].id, 'Duplicate original receipt', admin);
  assert.ok(store.read('payments')[0].reversedAt);
  assert.equal(calculateBalances(store).receivables, 50);
  assert.equal(calculateBalances(store).cash, -10);
});

test('backup verification rejects corruption and restore replays verified JSON collections', async t => {
  const store = await fixture(t);
  const customer = await createParty(store, { name: 'Backup customer', type: 'customer' }, admin);
  const directory = path.join(store.directory, 'backups');
  const backup = await createBackup(store, directory, admin);
  assert.equal((await inspectBackup(directory, backup.filename)).collections.parties[0].id, customer.id);
  assert.equal((await listBackups(directory)).length, 1);
  await store.transaction({ parties: [] });
  await restoreBackup(store, directory, backup.filename, admin);
  assert.equal(store.read('parties')[0].id, customer.id);
  await fs.writeFile(path.join(directory, backup.filename), 'corrupt');
  await assert.rejects(inspectBackup(directory, backup.filename), /invalid|checksum/i);
});

test('JSON session records survive store restart and expired sessions are discarded', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'mashallah-session-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const first = new JsonSessionStore(directory);
  await first.initialize();
  await new Promise((resolve, reject) => first.set('synthetic-session', {
    cookie: { expires: new Date(Date.now() + 60_000).toISOString() }, userId: 'synthetic-user'
  }, error => error ? reject(error) : resolve()));
  const second = new JsonSessionStore(directory);
  await second.initialize();
  const restored = await new Promise((resolve, reject) => second.get('synthetic-session', (error, value) => error ? reject(error) : resolve(value)));
  assert.equal(restored.userId, 'synthetic-user');
  await new Promise((resolve, reject) => second.set('expired-session', {
    cookie: { expires: new Date(Date.now() - 1_000).toISOString() }, userId: 'expired-user'
  }, error => error ? reject(error) : resolve()));
  const expired = await new Promise((resolve, reject) => second.get('expired-session', (error, value) => error ? reject(error) : resolve(value)));
  assert.equal(expired, null);
});

test('party balances and dashboard totals honor opening direction and as-of date', async t => {
  const store = await fixture(t);
  const customer = await createParty(store, {
    name: 'As-of customer', type: 'customer', openingBalance: 25, openingDirection: 'debit'
  }, admin);
  const invoice = await createInvoice(store, 'sales', {
    partyId: customer.id, invoiceDate: '2020-01-10', items: [{ name: 'Filter', quantity: 1, rate: 100 }]
  }, admin, 'dated-sale');
  const asOf = new Date().toISOString();
  await postPayment(store, {
    direction: 'receipt', partyId: customer.id, amount: 40, date: new Date(Date.now() + 60_000).toISOString(),
    allocations: [{ invoiceId: invoice.id, amount: 40 }]
  }, admin, 'dated-receipt');
  assert.equal(accountingPartyBalance(store, customer, asOf), 125);
  assert.equal(accountingPartyBalance(store, customer), 85);
  assert.equal(calculateBalances(store, asOf).receivables, 125);
});

test('multi-invoice allocations and supplier purchase credits reconcile balances', async t => {
  const store = await fixture(t);
  const customer = await createParty(store, { name: 'Multi allocation customer', type: 'customer' }, admin);
  const first = await createInvoice(store, 'sales', { partyId: customer.id, items: [{ name: 'A', quantity: 1, rate: 30 }] }, admin, 'multi-sale-a');
  const second = await createInvoice(store, 'sales', { partyId: customer.id, items: [{ name: 'B', quantity: 1, rate: 40 }] }, admin, 'multi-sale-b');
  await postPayment(store, {
    direction: 'receipt', partyId: customer.id, amount: 50,
    allocations: [{ invoiceId: first.id, amount: 30 }, { invoiceId: second.id, amount: 20 }]
  }, admin, 'multi-payment');
  assert.equal(calculateBalances(store).receivables, 20);
  const supplier = await createParty(store, { name: 'Purchase return supplier', type: 'supplier' }, admin);
  const purchase = await createInvoice(store, 'purchases', { partyId: supplier.id, items: [{ name: 'Part', quantity: 2, rate: 25 }] }, admin, 'purchase-return-base');
  await createReturn(store, {
    kind: 'purchase-return', invoiceId: purchase.id, reason: 'Damaged supply',
    disposition: 'credit', items: [{ name: 'Part', quantity: 1, rate: 25 }]
  }, admin, 'purchase-return-credit');
  assert.equal(calculateBalances(store).payables, 25);
});

test('Digital Journal respects auto-post setting, recovers due work, and avoids duplicate notices', async t => {
  const store = await fixture(t);
  const permanent = await createParty(store, { name: 'Journal account', type: 'customer' }, admin);
  const temporary = await createInvoice(store, 'sales', {
    customerType: 'temporary', customerName: 'Overdue walk-in',
    items: [{ name: 'Item', quantity: 1, rate: 15 }]
  }, admin, 'journal-temporary');
  const permanentSale = await createInvoice(store, 'sales', {
    partyId: permanent.id, items: [{ name: 'Item', quantity: 1, rate: 20 }]
  }, admin, 'journal-permanent');
  await store.transaction({
    settings: [{ id: 'general', autoLedgerPosting: false, postingDelayHours: 24 }],
    journal: store.read('journal').map(entry => ({ ...entry, dueAt: new Date(Date.now() - 1000).toISOString() }))
  });
  await processJournal(store);
  assert.equal(store.read('journal').find(entry => entry.invoiceId === permanentSale.id).status, 'pending');
  assert.equal(store.read('notifications').filter(entry => entry.entityId === temporary.id).length, 1);
  await store.transaction({ settings: [{ id: 'general', autoLedgerPosting: true, postingDelayHours: 24 }] });
  await processJournal(store);
  assert.equal(store.read('journal').find(entry => entry.invoiceId === permanentSale.id).status, 'posted');
  assert.equal(store.read('journal').find(entry => entry.invoiceId === temporary.id).status, 'pending');
  await processJournal(store);
  assert.equal(store.read('notifications').filter(entry => entry.entityId === temporary.id).length, 1);
  assert.equal(calculateBalances(store).receivables, 35);
});

function accountingPartyBalance(store, party, asOf) {
  return require('../src/services/accounting').partyStatement(store, party, asOf).currentBalance;
}

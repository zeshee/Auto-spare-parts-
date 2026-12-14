const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { JsonStore } = require('../src/storage/json-store');
const {
  createParty, createInvoice, editInvoice, voidInvoice, postPayment, createReturn, createExchange, reverseExchange, reverseReturn, reversePayment,
  calculateBalances, processJournal, linkJournalEntry, postJournalEntry, ensureDefaultFinancialAccounts, createFinancialAccount,
  financialAccountStatements, transferFunds, reconcileFinancialAccount, partyStatement,
  ensureAccountingEntries, trialBalance, profitAndLoss, balanceSheet
} = require('../src/services/accounting');
const { createBackup, runScheduledBackup, inspectBackup, restoreBackup, listBackups, pruneBackups } = require('../src/services/backup');
const { JsonSessionStore } = require('../src/storage/session-store');
const operations = require('../src/services/operations');

async function fixture(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'mashallah-test-'));
  const store = new JsonStore(directory);
  await store.initialize();
  await ensureDefaultFinancialAccounts(store);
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
  assert.equal(store.read('notifications').filter(item => item.entityId === customer.id && item.type === 'party-created').length, 1);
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
  assert.equal(store.read('notifications').filter(item => item.entityId === invoice.id).length, 1);
  assert.equal(store.read('notifications').filter(item => item.entityId === payment.id).length, 1);
  assert.equal(store.read('notifications').filter(item => !item.read).length, 3);
});

test('invoice validation rejects excess payment and payment over-allocation', async t => {
  const store = await fixture(t);
  const supplier = await createParty(store, { name: 'Example supplier', type: 'supplier' }, admin);
  await store.transaction({ settings: [{ id: 'general', salesInvoicePrefix: 'SL', purchaseInvoicePrefix: 'BUY' }] });
  await assert.rejects(() => createInvoice(store, 'purchases', {
    partyId: supplier.id, items: [{ name: 'Oil filter', quantity: 1, rate: 5 }], paidAmount: 6
  }, admin, 'invalid-sale'), /cannot exceed invoice total/);
  const purchase = await createInvoice(store, 'purchases', {
    partyId: supplier.id, items: [{ name: 'Oil filter', quantity: 1, rate: 5 }]
  }, admin, 'purchase-1');
  assert.match(purchase.invoiceNumber, /^BUY-/);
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
  assert.equal(store.read('notifications').filter(item => item.entityId === returned.id && item.type === 'return-recorded').length, 1);
  assert.equal(calculateBalances(store).receivables, 50);
  await assert.rejects(() => createReturn(store, {
    kind: 'sales-return', invoiceId: invoice.id, reason: 'Over return',
    items: [{ name: 'Lamp', quantity: 2, rate: 50 }]
  }, admin, 'too-many'), /exceeds eligible quantity/);
  await reverseReturn(store, returned.id, 'Customer brought item back', admin);
  assert.equal(store.read('notifications').filter(item => item.entityId === returned.id && item.type === 'transaction-reversed').length, 1);
  assert.equal(calculateBalances(store).receivables, 100);
});

test('reversing a return reopens a settled temporary-customer journal entry', async t => {
  const store = await fixture(t);
  const invoice = await createInvoice(store, 'sales', {
    customerType: 'temporary', customerName: 'Temporary return customer',
    items: [{ name: 'Mirror', quantity: 1, rate: 40 }]
  }, admin, 'temporary-return-sale');
  const returned = await createReturn(store, {
    kind: 'sales-return', invoiceId: invoice.id, reason: 'Synthetic full return',
    disposition: 'credit', items: [{ name: 'Mirror', quantity: 1, rate: 40 }]
  }, admin, 'temporary-full-return');
  assert.equal(store.read('journal').find(entry => entry.invoiceId === invoice.id).status, 'settled');

  await reverseReturn(store, returned.id, 'Synthetic return correction', admin);

  const reopened = store.read('journal').find(entry => entry.invoiceId === invoice.id);
  assert.equal(reopened.status, 'pending');
  assert.ok(Date.parse(reopened.dueAt) > Date.now());
  assert.equal(store.read('sales').find(item => item.id === invoice.id).remaining, 40);
});

test('cash refund reduces sales income without reopening receivables; payment reversal restores balances', async t => {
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
  assert.equal(calculateBalances(store).receivables, 0);
  assert.equal(calculateBalances(store).cash, 30);
  assert.equal(profitAndLoss(store).netProfit, 30);
  await reversePayment(store, store.read('payments')[0].id, 'Duplicate original receipt', admin);
  assert.ok(store.read('payments')[0].reversedAt);
  assert.equal(store.read('notifications').filter(item => item.entityId === store.read('payments')[0].id && item.type === 'transaction-reversed').length, 1);
  assert.equal(calculateBalances(store).receivables, 40);
  assert.equal(calculateBalances(store).cash, -10);
  assert.equal(trialBalance(store).balanced, true);
});

test('supplier cash refunds reverse purchase cost, settle the supplier subledger, and reverse cleanly', async t => {
  const store = await fixture(t);
  const supplier = await createParty(store, { name: 'Refunding supplier', type: 'supplier' }, admin);
  const purchase = await createInvoice(store, 'purchases', {
    partyId: supplier.id, items: [{ name: 'Supply', quantity: 1, rate: 40 }], paidAmount: 40
  }, admin, 'supplier-refund-purchase');
  const refund = await createReturn(store, {
    kind: 'purchase-return', invoiceId: purchase.id, reason: 'Synthetic supplier refund',
    disposition: 'refund', method: 'cash', items: [{ name: 'Supply', quantity: 0.25, rate: 40 }]
  }, admin, 'supplier-refund-return');
  assert.equal(refund.total, 10);
  assert.equal(calculateBalances(store).cash, -30);
  assert.equal(partyStatement(store, supplier).payable, 0);
  assert.equal(profitAndLoss(store).netProfit, -30);
  await assert.rejects(() => createReturn(store, {
    kind: 'purchase-return', invoiceId: purchase.id, reason: 'Over-refund',
    disposition: 'refund', items: [{ name: 'Supply', quantity: 1, rate: 40 }]
  }, admin, 'supplier-refund-excess'), /exceeds eligible quantity|Refund exceeds payments/);
  await reverseReturn(store, refund.id, 'Synthetic reversal', admin);
  assert.equal(calculateBalances(store).cash, -40);
  assert.equal(profitAndLoss(store).netProfit, -40);
  assert.equal(trialBalance(store).balanced, true);
});

test('backup verification rejects corruption and restore replays verified JSON collections', async t => {
  const store = await fixture(t);
  const customer = await createParty(store, { name: 'Backup customer', type: 'customer' }, admin);
  const directory = path.join(store.directory, 'backups');
  const backup = await createBackup(store, directory, admin);
  assert.equal(store.read('notifications').at(-1).type, 'backup-created');
  assert.equal((await inspectBackup(directory, backup.filename)).collections.parties[0].id, customer.id);
  assert.equal((await listBackups(directory)).length, 1);
  await store.transaction({ parties: [] });
  await restoreBackup(store, directory, backup.filename, admin);
  assert.equal(store.read('parties')[0].id, customer.id);
  assert.equal(store.read('notifications').at(-1).type, 'backup-restored');
  await fs.writeFile(path.join(directory, backup.filename), 'corrupt');
  await assert.rejects(inspectBackup(directory, backup.filename), /invalid|checksum/i);
});

test('backup retention preserves valid backups when newer files are corrupt', async t => {
  const store = await fixture(t);
  const directory = path.join(store.directory, 'backups');
  await assert.rejects(createBackup(store, directory, admin, 0), /retention/);
  const first = await createBackup(store, directory, admin, 3);
  await new Promise(resolve => setTimeout(resolve, 10));
  const second = await createBackup(store, directory, admin, 3);
  await new Promise(resolve => setTimeout(resolve, 10));
  const third = await createBackup(store, directory, admin, 3);
  await fs.writeFile(path.join(directory, third.filename), 'corrupt');
  assert.deepEqual(await pruneBackups(directory, 1), [first.filename]);
  const remaining = await listBackups(directory);
  assert.equal(remaining.length, 2);
  assert.ok(remaining.some(backup => backup.filename === second.filename));
  assert.ok(remaining.some(backup => backup.filename === third.filename));
  await assert.rejects(inspectBackup(directory, first.filename), /not found/);
  assert.equal((await inspectBackup(directory, second.filename)).format, 'mashallah-json-backup-v1');
  await assert.rejects(inspectBackup(directory, third.filename), /invalid|checksum/i);
});

test('scheduled backups run on the configured interval and persist their last-run time', async t => {
  const store = await fixture(t);
  const directory = path.join(store.directory, 'backups');
  await store.transaction({
    users: [{ id: 'synthetic-admin', username: 'admin', role: 'Admin', active: true }],
    settings: [{ id: 'general', backupIntervalHours: 24, backupRetentionCount: 2 }]
  });
  const firstTime = Date.now();
  const first = await runScheduledBackup(store, directory, firstTime);
  assert.ok(first.filename);
  assert.equal(store.read('notifications').at(-1).type, 'backup-scheduled');
  assert.equal(typeof store.read('settings')[0].lastAutomaticBackupAt, 'string');
  assert.equal(await runScheduledBackup(store, directory, firstTime + 23 * 60 * 60 * 1000), null);
  const second = await runScheduledBackup(store, directory, firstTime + 25 * 60 * 60 * 1000);
  assert.ok(second.filename);
  assert.equal(store.read('notifications').filter(item => item.type === 'backup-scheduled').length, 2);
  assert.equal((await listBackups(directory)).length, 2);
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
  assert.equal(store.read('notifications').filter(entry => entry.entityId === temporary.id && entry.type === 'temporary-overdue').length, 1);
  await store.transaction({ settings: [{ id: 'general', autoLedgerPosting: true, postingDelayHours: 24 }] });
  await processJournal(store);
  assert.equal(store.read('journal').find(entry => entry.invoiceId === permanentSale.id).status, 'posted');
  assert.equal(store.read('journal').find(entry => entry.invoiceId === temporary.id).status, 'pending');
  assert.equal(store.read('notifications').filter(entry => entry.entityId === permanentSale.id && entry.type === 'journal-posted').length, 1);
  await processJournal(store);
  assert.equal(store.read('notifications').filter(entry => entry.entityId === permanentSale.id && entry.type === 'journal-posted').length, 1);
  assert.equal(store.read('notifications').filter(entry => entry.entityId === temporary.id && entry.type === 'temporary-overdue').length, 1);
  assert.equal(calculateBalances(store).receivables, 35);
});

test('temporary journal balances transfer once to a linked customer ledger after the delay', async t => {
  const store = await fixture(t);
  const permanent = await createParty(store, { name: 'Linked customer', type: 'customer' }, admin);
  const invoice = await createInvoice(store, 'sales', {
    customerType: 'temporary', customerName: 'Walk-in linked later',
    items: [{ name: 'Synthetic part', quantity: 1, rate: 100 }]
  }, admin, 'linked-journal-sale');
  const journalEntry = store.read('journal').find(entry => entry.invoiceId === invoice.id);
  await linkJournalEntry(store, journalEntry.id, permanent.id, admin);
  await store.transaction({
    settings: [{ id: 'general', autoLedgerPosting: true, postingDelayHours: 24 }],
    journal: store.read('journal').map(entry => entry.id === journalEntry.id
      ? { ...entry, dueAt: new Date(Date.now() - 1000).toISOString() }
      : entry)
  });
  await processJournal(store);
  await processJournal(store);
  assert.equal(store.read('journal').find(entry => entry.id === journalEntry.id).status, 'posted');
  assert.equal(store.read('accountingEntries').filter(entry => entry.sourceType === 'journal.posting').length, 1);
  assert.equal(partyStatement(store, store.read('parties').find(party => party.id === invoice.partyId)).receivable, 0);
  assert.equal(partyStatement(store, permanent).receivable, 100);
  await postPayment(store, {
    direction: 'receipt', partyId: permanent.id, amount: 40,
    allocations: [{ invoiceId: invoice.id, amount: 40 }]
  }, admin, 'linked-journal-payment');
  await createReturn(store, {
    kind: 'sales-return', invoiceId: invoice.id, reason: 'Synthetic linked return',
    items: [{ name: 'Synthetic part', quantity: 0.2, rate: 100 }]
  }, admin, 'linked-journal-return');
  assert.equal(partyStatement(store, permanent).receivable, 40);
  assert.equal(trialBalance(store).balanced, true);
});

test('manual journal posting requires a linked permanent account and reclassifies the open receivable', async t => {
  const store = await fixture(t);
  const permanent = await createParty(store, { name: 'Manual target', type: 'customer' }, admin);
  const invoice = await createInvoice(store, 'sales', {
    customerType: 'temporary', customerName: 'Manual walk-in',
    items: [{ name: 'Synthetic item', quantity: 1, rate: 30 }]
  }, admin, 'manual-journal-sale');
  const journalEntry = store.read('journal').find(entry => entry.invoiceId === invoice.id);
  await assert.rejects(postJournalEntry(store, journalEntry.id, admin), /linked to an active permanent ledger account/);
  await linkJournalEntry(store, journalEntry.id, permanent.id, admin);
  const posted = await postJournalEntry(store, journalEntry.id, admin);
  assert.equal(posted.status, 'posted');
  assert.equal(store.read('notifications').filter(entry => entry.entityId === invoice.id && entry.type === 'journal-posted').length, 1);
  assert.equal(store.read('sales').find(item => item.id === invoice.id).ledgerPartyId, permanent.id);
  assert.equal(partyStatement(store, permanent).receivable, 30);
  assert.equal(trialBalance(store).balanced, true);
});

test('exchanges post return and replacement atomically and classify excess customer credit', async t => {
  const store = await fixture(t);
  const customer = await createParty(store, { name: 'Exchange customer', type: 'customer' }, admin);
  const original = await createInvoice(store, 'sales', {
    partyId: customer.id, items: [{ name: 'Original part', quantity: 1, rate: 40 }],
    paidAmount: 40, paymentMethod: 'cash'
  }, admin, 'exchange-original');
  const request = {
    invoiceId: original.id, reason: 'Synthetic exchange',
    returnItems: [{ name: 'Original part', quantity: 0.5, rate: 40 }],
    replacementItems: [{ name: 'Replacement part', quantity: 1, rate: 15 }]
  };
  const first = await createExchange(store, request, admin, 'exchange-credit');
  assert.equal(store.read('notifications').filter(item => item.entityId === first.id && item.type === 'exchange-recorded').length, 1);
  assert.equal(first.difference, -5);
  assert.equal(store.read('accountingEntries').filter(entry => entry.sourceType === 'exchange.advance').length, 1);
  const salesCount = store.read('sales').length;
  assert.equal((await createExchange(store, request, admin, 'exchange-credit')).id, first.id);
  assert.equal(store.read('sales').length, salesCount);
  const second = await createExchange(store, {
    ...request, returnItems: [{ name: 'Original part', quantity: 0.25, rate: 40 }],
    replacementItems: [{ name: 'More valuable replacement', quantity: 1, rate: 25 }]
  }, admin, 'exchange-receivable');
  assert.equal(second.difference, 15);
  assert.equal(partyStatement(store, customer).receivable, 10);
  assert.equal(trialBalance(store).balanced, true);
  assert.equal(balanceSheet(store).balanced, true);
  await assert.rejects(reverseReturn(store, first.returnId, 'Wrong target', admin), /linked exchange record/);
  await reverseExchange(store, second.id, 'Synthetic second exchange reversal', admin);
  assert.equal(store.read('notifications').filter(item => item.entityId === second.id && item.type === 'transaction-reversed').length, 1);
  assert.equal(partyStatement(store, customer).receivable, 0);
  await reverseExchange(store, first.id, 'Synthetic first exchange reversal', admin);
  assert.equal(partyStatement(store, customer).currentBalance, 0);
  assert.equal(calculateBalances(store).cash, 40);
  assert.equal(trialBalance(store).balanced, true);
  assert.equal(balanceSheet(store).balanced, true);
});

test('cash and bank accounts persist openings, transfers are idempotent, and reconciliation matches cleared entries', async t => {
  const store = await fixture(t);
  const bank = await createFinancialAccount(store, {
    name: 'Main bank', type: 'bank', openingBalance: 100
  }, admin);
  const cash = await createFinancialAccount(store, {
    name: 'Front counter', type: 'cash', openingBalance: 20
  }, admin);
  assert.equal(store.read('notifications').filter(item => item.type === 'financial-account-created').length, 2);
  const openingCash = financialAccountStatements(store).find(account => account.id === cash.id);
  assert.equal(openingCash.balance, 20);
  const transferId = await transferFunds(store, {
    sourceAccountId: bank.id, destinationAccountId: cash.id, amount: 40
  }, admin, 'transfer-one');
  assert.equal(await transferFunds(store, {
    sourceAccountId: bank.id, destinationAccountId: cash.id, amount: 40
  }, admin, 'transfer-one'), transferId);
  assert.equal(store.read('notifications').filter(item => item.entityId === transferId && item.type === 'account-transfer-recorded').length, 1);
  let balances = financialAccountStatements(store);
  assert.equal(balances.find(account => account.id === bank.id).balance, 60);
  assert.equal(balances.find(account => account.id === cash.id).balance, 60);
  const bankEntries = balances.find(account => account.id === bank.id).records;
  await assert.rejects(() => reconcileFinancialAccount(store, bank.id, {
    entryIds: bankEntries.map(entry => entry.id),
    statementDate: new Date().toISOString().slice(0, 10),
    statementBalance: 61
  }, admin), /do not match/);
  const reconciliation = await reconcileFinancialAccount(store, bank.id, {
    entryIds: bankEntries.map(entry => entry.id),
    statementDate: new Date().toISOString().slice(0, 10),
    statementBalance: 60
  }, admin);
  assert.equal(reconciliation.statementBalance, 60);
  assert.equal(store.read('notifications').filter(item => item.entityId === reconciliation.id && item.type === 'account-reconciled').length, 1);
  assert.equal(store.read('cashbook').filter(entry => entry.accountId === bank.id && entry.reconciliationId).length, 2);
  assert.deepEqual(calculateBalances(store), { receivables: 0, payables: 0, cash: 60, bank: 60 });
  await assert.rejects(() => transferFunds(store, {
    sourceAccountId: bank.id, destinationAccountId: cash.id, amount: 100
  }, admin, 'transfer-overdraft'), /exceeds the source account balance/);
});

test('customer and supplier balances for a both-type party are tracked separately', async t => {
  const store = await fixture(t);
  const party = await createParty(store, { name: 'Dual account', type: 'both' }, admin);
  const sale = await createInvoice(store, 'sales', {
    partyId: party.id, items: [{ name: 'Part A', quantity: 1, rate: 100 }]
  }, admin, 'dual-sale');
  const purchase = await createInvoice(store, 'purchases', {
    partyId: party.id, items: [{ name: 'Part B', quantity: 1, rate: 70 }]
  }, admin, 'dual-purchase');
  assert.equal(sale.total, 100);
  assert.equal(purchase.total, 70);
  const statement = partyStatement(store, party);
  assert.equal(statement.receivable, 100);
  assert.equal(statement.payable, 70);
  assert.equal(statement.currentBalance, 30);
});

test('party statements filter date ranges while retaining lifetime running balances and as-of totals', async t => {
  const store = await fixture(t);
  const customer = await createParty(store, { name: 'Date-filtered customer', type: 'customer' }, admin);
  for (const [invoiceDate, rate, key] of [
    ['2026-01-10', 100, 'before-range'],
    ['2026-01-20', 50, 'within-range'],
    ['2026-02-01', 25, 'after-range']
  ]) {
    await createInvoice(store, 'sales', {
      partyId: customer.id, invoiceDate, items: [{ name: 'Synthetic part', quantity: 1, rate }]
    }, admin, key);
  }
  const statement = partyStatement(store, customer, '2026-01-31T23:59:59.999Z', '2026-01-15');
  assert.equal(statement.records.length, 1);
  assert.equal(statement.records[0].date, '2026-01-20');
  assert.equal(statement.records[0].balance, 150);
  assert.equal(statement.currentBalance, 150);
  assert.equal(statement.receivable, 150);
});

test('allocated payment and reversal stay in the selected financial account', async t => {
  const store = await fixture(t);
  const customer = await createParty(store, { name: 'Account-linked customer', type: 'customer' }, admin);
  const bank = await createFinancialAccount(store, { name: 'Settlement bank', type: 'bank', openingBalance: 75 }, admin);
  const invoice = await createInvoice(store, 'sales', {
    partyId: customer.id, items: [{ name: 'Filter', quantity: 1, rate: 50 }]
  }, admin, 'account-linked-sale');
  const payment = await postPayment(store, {
    direction: 'receipt', partyId: customer.id, amount: 20, method: 'bank', accountId: bank.id,
    allocations: [{ invoiceId: invoice.id, amount: 20 }]
  }, admin, 'account-linked-payment');
  assert.equal(payment.accountId, bank.id);
  assert.equal(financialAccountStatements(store).find(account => account.id === bank.id).balance, 95);
  await reversePayment(store, payment.id, 'Synthetic test reversal', admin);
  assert.equal(financialAccountStatements(store).find(account => account.id === bank.id).balance, 75);
  assert.equal(partyStatement(store, customer).receivable, 50);
});

test('unallocated customer receipts and supplier payments are held as advances and reverse cleanly', async t => {
  const store = await fixture(t);
  const customer = await createParty(store, { name: 'Advance customer', type: 'customer' }, admin);
  const supplier = await createParty(store, { name: 'Advance supplier', type: 'supplier' }, admin);
  const receipt = await postPayment(store, {
    direction: 'receipt', partyId: customer.id, amount: 25, method: 'cash', allocations: []
  }, admin, 'customer-advance');
  const supplierPayment = await postPayment(store, {
    direction: 'supplier-payment', partyId: supplier.id, amount: 15, method: 'bank', allocations: []
  }, admin, 'supplier-advance');
  assert.equal(receipt.unallocatedAmount, 25);
  assert.equal(supplierPayment.unallocatedAmount, 15);
  assert.equal(partyStatement(store, customer).receivable, 0);
  assert.equal(partyStatement(store, supplier).payable, 0);
  assert.equal(trialBalance(store).balanced, true);
  await reversePayment(store, receipt.id, 'Synthetic receipt reversal', admin);
  await reversePayment(store, supplierPayment.id, 'Synthetic supplier payment reversal', admin);
  assert.equal(calculateBalances(store).cash, 0);
  assert.equal(calculateBalances(store).bank, 0);
  assert.equal(trialBalance(store).balanced, true);
});

test('double-entry journals reconcile party balances, cash, purchases, and financial statements', async t => {
  const store = await fixture(t);
  const customer = await createParty(store, {
    name: 'Statement customer', type: 'customer', openingBalance: 25, openingDirection: 'debit'
  }, admin);
  const supplier = await createParty(store, { name: 'Statement supplier', type: 'supplier' }, admin);
  const sale = await createInvoice(store, 'sales', {
    partyId: customer.id, items: [{ name: 'Part', quantity: 2, rate: 50 }], paidAmount: 30
  }, admin, 'statement-sale');
  await createInvoice(store, 'purchases', {
    partyId: supplier.id, items: [{ name: 'Supply', quantity: 1, rate: 20 }]
  }, admin, 'statement-purchase');
  await postPayment(store, {
    direction: 'receipt', partyId: customer.id, amount: 20,
    allocations: [{ invoiceId: sale.id, amount: 20 }]
  }, admin, 'statement-receipt');
  await createReturn(store, {
    kind: 'sales-return', invoiceId: sale.id, reason: 'Synthetic return',
    disposition: 'credit', items: [{ name: 'Part', quantity: 0.2, rate: 50 }]
  }, admin, 'statement-return');
  const trial = trialBalance(store);
  assert.equal(trial.balanced, true);
  assert.equal(trial.debit, trial.credit);
  assert.equal(partyStatement(store, customer).receivable, 65);
  assert.deepEqual(profitAndLoss(store), {
    from: null, to: null, revenue: 100, salesReturns: 10, netSales: 90,
    purchases: 20, purchaseReturns: 0, netPurchases: 20, expenses: 0, netProfit: 70
  });
  const sheet = balanceSheet(store);
  assert.equal(sheet.assets, 115);
  assert.equal(sheet.liabilities, 20);
  assert.equal(sheet.equity, 95);
  assert.equal(sheet.balanced, true);
  await store.transaction({ accountingEntries: [] });
  assert.equal(await ensureAccountingEntries(store), true);
  assert.equal(trialBalance(store).balanced, true);
  const count = store.read('accountingEntries').length;
  assert.equal(await ensureAccountingEntries(store), false);
  assert.equal(store.read('accountingEntries').length, count);
});

test('unpaid sales and purchases can be edited or cancelled with balanced audit reversals', async t => {
  const store = await fixture(t);
  const customer = await createParty(store, { name: 'Editable customer', type: 'customer' }, admin);
  const supplier = await createParty(store, { name: 'Editable supplier', type: 'supplier' }, admin);
  const sale = await createInvoice(store, 'sales', {
    partyId: customer.id, items: [{ name: 'Part', quantity: 1, rate: 20 }]
  }, admin, 'editable-sale');
  const updatedSale = await editInvoice(store, 'sales', sale.id, {
    items: [{ name: 'Part', quantity: 2, rate: 15 }], discount: 5, invoiceDate: sale.invoiceDate
  }, admin);
  assert.equal(updatedSale.total, 25);
  assert.equal(store.read('notifications').filter(item => item.entityId === sale.id && item.type === 'sale-updated').length, 1);
  assert.equal(partyStatement(store, customer).receivable, 25);
  const purchase = await createInvoice(store, 'purchases', {
    partyId: supplier.id, items: [{ name: 'Supply', quantity: 1, rate: 30 }]
  }, admin, 'editable-purchase');
  const updatedPurchase = await editInvoice(store, 'purchases', purchase.id, {
    items: [{ name: 'Supply', quantity: 2, rate: 20 }], discount: 0
  }, admin);
  assert.equal(updatedPurchase.total, 40);
  assert.equal(partyStatement(store, supplier).payable, 40);
  await voidInvoice(store, 'sales', sale.id, 'Duplicate entry', admin);
  await voidInvoice(store, 'purchases', purchase.id, 'Duplicate entry', admin);
  assert.equal(store.read('notifications').filter(item => item.entityId === sale.id && item.type === 'sale-voided').length, 1);
  assert.equal(partyStatement(store, customer).receivable, 0);
  assert.equal(partyStatement(store, supplier).payable, 0);
  assert.equal(trialBalance(store).balanced, true);
  await assert.rejects(() => voidInvoice(store, 'sales', sale.id, 'Second void', admin), /already cancelled/);
  const paidSale = await createInvoice(store, 'sales', {
    partyId: customer.id, items: [{ name: 'Paid part', quantity: 1, rate: 10 }], paidAmount: 10
  }, admin, 'paid-cannot-void');
  await assert.rejects(() => voidInvoice(store, 'sales', paidSale.id, 'Unsafe void', admin), /payment or return history/);
});

test('expense payments are idempotent and reversals restore cash and profit', async t => {
  const store = await fixture(t);
  await operations.ensureDefaultExpenseCategories(store);
  const category = store.read('expenseCategories').find(item => item.id === 'expense-utilities');
  const addedCategory = await operations.createExpenseCategory(store, { name: 'Synthetic testing category' }, admin);
  assert.equal(store.read('notifications').filter(item => item.entityId === addedCategory.id && item.type === 'expense-category-created').length, 1);
  const expense = await operations.createExpense(store, {
    categoryId: category.id, description: 'Synthetic electricity bill', amount: 12.5, method: 'cash'
  }, admin, 'expense-key');
  const repeated = await operations.createExpense(store, {
    categoryId: category.id, description: 'Different payload, same request', amount: 999, method: 'cash'
  }, admin, 'expense-key');
  assert.equal(repeated.id, expense.id);
  assert.equal(store.read('notifications').filter(item => item.entityId === expense.id && item.type === 'expense-recorded').length, 1);
  assert.equal(calculateBalances(store).cash, -12.5);
  assert.equal(profitAndLoss(store).netProfit, -12.5);
  await assert.rejects(() => operations.createExpense(store, {
    categoryId: category.id, description: 'Invalid zero expense', amount: 0
  }, admin, 'expense-zero'), /greater than zero/);
  await operations.reverseExpense(store, expense.id, 'Synthetic correction', admin);
  assert.equal(store.read('notifications').filter(item => item.entityId === expense.id && item.type === 'transaction-reversed').length, 1);
  assert.equal(calculateBalances(store).cash, 0);
  assert.equal(profitAndLoss(store).netProfit, 0);
  assert.equal(trialBalance(store).balanced, true);
});

test('salary advances and salary payments post to cash and payroll ledgers with safe reversals', async t => {
  const store = await fixture(t);
  const employee = await operations.createEmployee(store, {
    name: 'Synthetic Employee', employeeNumber: 'TEST-001', monthlySalary: 50
  }, admin);
  assert.equal(store.read('notifications').filter(item => item.entityId === employee.id && item.type === 'employee-created').length, 1);
  await operations.updateEmployee(store, employee.id, { name: 'Synthetic Employee Updated', active: true }, admin);
  assert.equal(store.read('notifications').filter(item => item.entityId === employee.id && item.type === 'employee-updated').length, 1);
  const advance = await operations.createPayrollRecord(store, {
    kind: 'salary-advance', employeeId: employee.id, amount: 20, method: 'cash'
  }, admin, 'advance-key');
  assert.equal(store.read('notifications').filter(item => item.entityId === advance.id && item.type === 'payroll-recorded').length, 1);
  assert.equal(operations.availableEmployeeAdvances(store, employee.id), 20);
  const salary = await operations.createPayrollRecord(store, {
    kind: 'salary-payment', employeeId: employee.id, amount: 50, advanceDeduction: 15,
    method: 'bank', accountId: 'default-bank', period: '2026-12'
  }, admin, 'salary-key');
  assert.equal(store.read('notifications').filter(item => item.entityId === salary.id && item.type === 'payroll-recorded').length, 1);
  assert.equal(salary.netPaid, 35);
  assert.equal(operations.availableEmployeeAdvances(store, employee.id), 5);
  assert.equal(calculateBalances(store).bank, -35);
  assert.equal(profitAndLoss(store).netProfit, -50);
  assert.equal(trialBalance(store).balanced, true);
  await assert.rejects(() => operations.reversePayrollRecord(store, advance.id, 'Used advance', admin), /Reverse salary payments/);
  await assert.rejects(() => operations.createPayrollRecord(store, {
    kind: 'salary-payment', employeeId: employee.id, amount: 50, advanceDeduction: 6
  }, admin, 'salary-overdraft'), /available salary advances/);
  await operations.reversePayrollRecord(store, salary.id, 'Synthetic payroll correction', admin);
  assert.equal(operations.availableEmployeeAdvances(store, employee.id), 20);
  await operations.reversePayrollRecord(store, advance.id, 'Synthetic advance correction', admin);
  assert.equal(operations.availableEmployeeAdvances(store, employee.id), 0);
  assert.equal(calculateBalances(store).cash, 0);
  assert.equal(calculateBalances(store).bank, 0);
  assert.equal(profitAndLoss(store).netProfit, 0);
  assert.equal(trialBalance(store).balanced, true);
});

function accountingPartyBalance(store, party, asOf) {
  return require('../src/services/accounting').partyStatement(store, party, asOf).currentBalance;
}

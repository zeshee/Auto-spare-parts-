const test = require('node:test');
const assert = require('node:assert/strict');
const { createPrinterService, executePowerShell } = require('../src/services/printer');

test('Windows printer adapter passes validated invoice data separately from its fixed script', async () => {
  const calls = [];
  const service = createPrinterService({
    platform: 'win32',
    execute: async (script, payload) => {
      calls.push({ script, payload });
      return script.includes('Get-Printer') && !payload ? '["USB Receipt Printer"]' : '';
    }
  });
  const invoice = {
    invoiceNumber: 'SAL-TEST-1', invoiceDate: '2026-01-02', partyName: 'Synthetic customer',
    items: [{ name: "'; throw 'not executable", quantity: 1, rate: 10, total: 10 }],
    discount: 0, total: 10, paid: 5, remaining: 5, notes: ''
  };
  const result = await service.printInvoice(invoice, {
    companyName: 'Synthetic company', currency: 'USD'
  }, 'USB Receipt Printer');
  assert.equal(result.printed, true);
  const printCall = calls.find(call => call.payload);
  assert.equal(printCall.payload.invoice.items[0].name, "'; throw 'not executable");
  assert.equal(printCall.payload.invoice.paid, 5);
  assert.equal(printCall.payload.invoice.remaining, 5);
  assert.equal(printCall.payload.company.name, 'Synthetic company');
  assert.equal(printCall.payload.company.currency, 'USD');
  assert.equal(printCall.script.includes("'not executable"), false);
  assert.match(printCall.script, /PrintDocument/);
  assert.match(printCall.script, /printData\.company\.currency/);
});

test('printer selection rejects unknown names and mock test prints contain no business transaction', async () => {
  const calls = [];
  const service = createPrinterService({
    platform: 'win32',
    execute: async (script, payload) => {
      calls.push({ script, payload });
      return script.includes('Get-Printer') && !payload ? '["USB Receipt Printer"]' : '';
    }
  });
  await assert.rejects(service.printInvoice({
    items: [], invoiceNumber: 'x'
  }, {}, 'Arbitrary Printer'), /not installed/);
  assert.equal(calls.some(call => call.payload), false);
  const result = await service.testPrinter('USB Receipt Printer', { name: 'Synthetic company' });
  assert.equal(result.invoiceNumber, 'PRINTER-TEST');
  assert.equal(calls.at(-1).payload.invoice.partyName, 'Synthetic printer test');
  assert.match(calls.at(-1).payload.invoice.notes, /not a business invoice/);
});

test('host printing reports the platform limitation outside Windows', async () => {
  await assert.rejects(executePowerShell('fixed-script', undefined, 'linux'), error => error.status === 501);
  const service = createPrinterService({ platform: 'linux', execute: async () => { throw new Error('must not execute'); } });
  assert.deepEqual(await service.listPrinters(), []);
});

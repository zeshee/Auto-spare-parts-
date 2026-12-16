const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

async function unusedPort() {
  const listener = net.createServer();
  await new Promise(resolve => listener.listen(0, '127.0.0.1', resolve));
  const port = listener.address().port;
  await new Promise(resolve => listener.close(resolve));
  return port;
}

test('first-run setup creates an Admin, session login is required, and logout invalidates it', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'mashallah-auth-'));
  const port = await unusedPort();
  const child = spawn(process.execPath, ['src/server.js'], {
    cwd: path.join(__dirname, '..'),
    env: { ...process.env, HOST: '127.0.0.1', PORT: String(port), DATA_DIR: directory, NODE_ENV: 'test', SESSION_SECRET: '' },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let output = '';
  child.stdout.on('data', chunk => { output += chunk.toString(); });
  child.stderr.on('data', chunk => { output += chunk.toString(); });
  t.after(async () => {
    if (child.exitCode === null) {
      child.kill('SIGTERM');
      await new Promise(resolve => child.once('exit', resolve));
    }
    await fs.rm(directory, { recursive: true, force: true });
  });
  const base = `http://127.0.0.1:${port}`;
  let ready = false;
  for (let attempt = 0; attempt < 100; attempt++) {
    if (child.exitCode !== null) break;
    try { if ((await fetch(`${base}/api/setup/status`)).ok) { ready = true; break; } } catch {}
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  assert.equal(ready, true, `Server failed to start: ${output}`);
  const status = await fetch(`${base}/api/setup/status`).then(r => r.json());
  assert.equal(status.required, true);
  const setup = await fetch(`${base}/api/setup`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'owner', password: 'a-long-test-password-2026' })
  });
  assert.equal(setup.status, 201);
  const session = await setup.json();
  assert.equal(session.user.role, 'Admin');
  const cookie = setup.headers.get('set-cookie').split(';')[0];
  const initialDashboardResponse = await fetch(`${base}/api/dashboard`, { headers: { Cookie: cookie } });
  assert.equal(initialDashboardResponse.status, 200);
  assert.equal(Array.isArray((await initialDashboardResponse.json()).recentPayments), true);
  assert.equal((await fetch(`${base}/api/dashboard?from=2026-02-31&to=2026-03-01`, { headers: { Cookie: cookie } })).status, 400);
  assert.equal((await fetch(`${base}/api/dashboard?from=2026-03-02&to=2026-03-01`, { headers: { Cookie: cookie } })).status, 400);
  const initialSettings = await fetch(`${base}/api/settings`, { headers: { Cookie: cookie } }).then(response => response.json());
  assert.equal(initialSettings.salesInvoicePrefix, 'SAL');
  assert.equal(initialSettings.purchaseInvoicePrefix, 'PUR');
  assert.equal((await fetch(`${base}/api/company-profile`, { headers: { Cookie: cookie } })).status, 200);
  const printers = await fetch(`${base}/api/printers`, { headers: { Cookie: cookie } });
  assert.equal(printers.status, 200);
  assert.equal(Array.isArray((await printers.json()).printers), true);
  const printerTest = await fetch(`${base}/api/printers/test`, {
    method: 'POST',
    headers: { Cookie: cookie, 'Content-Type': 'application/json', 'X-CSRF-Token': session.csrfToken },
    body: JSON.stringify({ printerName: '' })
  });
  assert.equal(printerTest.status, 400);
  const invalidPrintInvoice = await fetch(`${base}/api/sales/invalid!invoice/print`, {
    method: 'POST',
    headers: { Cookie: cookie, 'Content-Type': 'application/json', 'X-CSRF-Token': session.csrfToken },
    body: '{}'
  });
  assert.equal(invalidPrintInvoice.status, 400);
  const missingPrintInvoice = await fetch(`${base}/api/sales/missing-invoice-id/print`, {
    method: 'POST',
    headers: { Cookie: cookie, 'Content-Type': 'application/json', 'X-CSRF-Token': session.csrfToken },
    body: '{}'
  });
  assert.equal(missingPrintInvoice.status, 404);
  const invalidPostingDelay = await fetch(`${base}/api/settings`, {
    method: 'PUT',
    headers: { Cookie: cookie, 'Content-Type': 'application/json', 'X-CSRF-Token': session.csrfToken },
    body: JSON.stringify({ autoLedgerPosting: true, postingDelayHours: 1.5 })
  });
  assert.equal(invalidPostingDelay.status, 400);
  const invalidBackupRetention = await fetch(`${base}/api/settings`, {
    method: 'PUT',
    headers: { Cookie: cookie, 'Content-Type': 'application/json', 'X-CSRF-Token': session.csrfToken },
    body: JSON.stringify({ autoLedgerPosting: true, postingDelayHours: 24, backupRetentionCount: 0 })
  });
  assert.equal(invalidBackupRetention.status, 400);
  const invalidInvoicePrefix = await fetch(`${base}/api/settings`, {
    method: 'PUT',
    headers: { Cookie: cookie, 'Content-Type': 'application/json', 'X-CSRF-Token': session.csrfToken },
    body: JSON.stringify({
      autoLedgerPosting: true, postingDelayHours: 24,
      salesInvoicePrefix: 'INVALID PREFIX', purchaseInvoicePrefix: 'PUR'
    })
  });
  assert.equal(invalidInvoicePrefix.status, 400);
  const invalidCurrency = await fetch(`${base}/api/settings`, {
    method: 'PUT',
    headers: { Cookie: cookie, 'Content-Type': 'application/json', 'X-CSRF-Token': session.csrfToken },
    body: JSON.stringify({ autoLedgerPosting: true, postingDelayHours: 24, currency: 'EUR' })
  });
  assert.equal(invalidCurrency.status, 400);
  const validPostingDelay = await fetch(`${base}/api/settings`, {
    method: 'PUT',
    headers: { Cookie: cookie, 'Content-Type': 'application/json', 'X-CSRF-Token': session.csrfToken },
    body: JSON.stringify({
      autoLedgerPosting: true, postingDelayHours: 36,
      salesInvoicePrefix: 'SYN', purchaseInvoicePrefix: 'SPU', currency: 'USD'
    })
  });
  assert.equal(validPostingDelay.status, 200);
  const savedSettings = await validPostingDelay.json();
  assert.equal(savedSettings.postingDelayHours, 36);
  assert.equal(savedSettings.salesInvoicePrefix, 'SYN');
  assert.equal(savedSettings.purchaseInvoicePrefix, 'SPU');
  assert.equal(savedSettings.currency, 'USD');
  assert.equal((await fetch(`${base}/api/session`).then(response => response.json())).currency, 'USD');
  const companyProfile = await fetch(`${base}/api/company-profile`, { headers: { Cookie: cookie } }).then(response => response.json());
  assert.equal(companyProfile.currency, 'USD');
  assert.equal(companyProfile.companyName, 'MASHALLAH AUTO SPARE PARTS');
  const settingsNotifications = await fetch(`${base}/api/notifications?type=settings-updated&unread=true`, {
    headers: { Cookie: cookie }
  }).then(response => response.json());
  assert.ok(settingsNotifications.length >= 1);
  assert.ok(settingsNotifications.every(item => item.message.includes('owner')));
  const invalidLogo = await fetch(`${base}/api/settings`, {
    method: 'PUT',
    headers: { Cookie: cookie, 'Content-Type': 'application/json', 'X-CSRF-Token': session.csrfToken },
    body: JSON.stringify({ autoLedgerPosting: true, postingDelayHours: 36, companyLogo: 'data:image/png;base64,abc' })
  });
  assert.equal(invalidLogo.status, 400);
  const syntheticPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l9sAAAAASUVORK5CYII=';
  const validLogo = await fetch(`${base}/api/settings`, {
    method: 'PUT',
    headers: { Cookie: cookie, 'Content-Type': 'application/json', 'X-CSRF-Token': session.csrfToken },
    body: JSON.stringify({
      autoLedgerPosting: true, postingDelayHours: 36, backupIntervalHours: 24,
      backupRetentionCount: 30, companyLogo: syntheticPng
    })
  });
  assert.equal(validLogo.status, 200);
  assert.equal((await validLogo.json()).companyLogo, syntheticPng);
  const backupResponse = await fetch(`${base}/api/backups`, {
    method: 'POST',
    headers: { Cookie: cookie, 'Content-Type': 'application/json', 'X-CSRF-Token': session.csrfToken },
    body: '{}'
  });
  assert.equal(backupResponse.status, 201);
  const backup = await backupResponse.json();
  const backupPreviewResponse = await fetch(`${base}/api/backups/${encodeURIComponent(backup.filename)}/verify`, {
    headers: { Cookie: cookie }
  });
  assert.equal(backupPreviewResponse.status, 200);
  const backupPreview = await backupPreviewResponse.json();
  assert.equal(backupPreview.valid, true);
  assert.equal(backupPreview.createdAt, backup.createdAt);
  assert.ok(backupPreview.collections > 0);
  assert.match(backupPreview.checksum, /^[a-f0-9]{64}$/);
  assert.equal((await fetch(`${base}/api/financial-accounts`, { headers: { Cookie: cookie } })).status, 200);
  assert.equal((await fetch(`${base}/api/expenses`, { headers: { Cookie: cookie } })).status, 200);
  assert.equal((await fetch(`${base}/api/employees`, { headers: { Cookie: cookie } })).status, 200);
  assert.equal((await fetch(`${base}/api/payroll`, { headers: { Cookie: cookie } })).status, 200);
  const trialBalance = await fetch(`${base}/api/reports/trial-balance`, { headers: { Cookie: cookie } });
  assert.equal(trialBalance.status, 200);
  assert.equal((await trialBalance.json()).balanced, true);
  const createAccount = async account => fetch(`${base}/api/financial-accounts`, {
    method: 'POST',
    headers: { Cookie: cookie, 'Content-Type': 'application/json', 'X-CSRF-Token': session.csrfToken },
    body: JSON.stringify(account)
  });
  const cashAccountResponse = await createAccount({
    name: 'Synthetic cash register', type: 'cash', openingBalance: 10, openingDate: '2025-12-15'
  });
  const bankAccountResponse = await createAccount({
    name: 'Synthetic bank account', type: 'bank', openingBalance: 20, openingDate: '2026-01-15'
  });
  const laterBankAccountResponse = await createAccount({
    name: 'Synthetic later bank account', type: 'bank', openingBalance: 30, openingDate: '2026-02-01'
  });
  assert.equal(cashAccountResponse.status, 201);
  assert.equal(bankAccountResponse.status, 201);
  assert.equal(laterBankAccountResponse.status, 201);
  const [cashAccount, bankAccount, laterBankAccount] = await Promise.all([
    cashAccountResponse.json(), bankAccountResponse.json(), laterBankAccountResponse.json()
  ]);
  const accountTransfer = await fetch(`${base}/api/financial-accounts/transfers`, {
    method: 'POST',
    headers: {
      Cookie: cookie, 'Content-Type': 'application/json',
      'X-CSRF-Token': session.csrfToken, 'Idempotency-Key': 'synthetic-report-transfer'
    },
    body: JSON.stringify({
      sourceAccountId: bankAccount.id, destinationAccountId: cashAccount.id, amount: 5,
      date: '2026-01-20'
    })
  });
  assert.equal(accountTransfer.status, 201);
  const reportQuery = 'from=2026-01-01&to=2026-01-31';
  const cashbook = await fetch(`${base}/api/reports/cashbook?${reportQuery}`, { headers: { Cookie: cookie } });
  const bankbook = await fetch(`${base}/api/reports/bankbook?${reportQuery}`, { headers: { Cookie: cookie } });
  const cashRows = await cashbook.json();
  const bankRows = await bankbook.json();
  assert.deepEqual(cashRows.map(row => [row.accountId, row.debit, row.credit, row.balance]), [[cashAccount.id, 5, 0, 15]]);
  assert.deepEqual(bankRows.map(row => [row.accountId, row.accountName, row.debit, row.credit, row.balance]), [
    [bankAccount.id, bankAccount.name, 20, 0, 20],
    [bankAccount.id, bankAccount.name, 0, 5, 15]
  ]);
  const invalidDateReport = await fetch(`${base}/api/reports/bankbook?from=2026-02-31`, { headers: { Cookie: cookie } });
  assert.equal(invalidDateReport.status, 400);
  assert.notEqual(laterBankAccount.id, bankAccount.id);
  const accountHistory = await fetch(`${base}/api/history?action=financial-account.created`, { headers: { Cookie: cookie } });
  assert.deepEqual((await accountHistory.json()).map(row => row.entityId).sort(), [cashAccount.id, bankAccount.id, laterBankAccount.id].sort());
  const searchedHistory = await fetch(`${base}/api/history?q=${bankAccount.id}`, { headers: { Cookie: cookie } });
  assert.deepEqual((await searchedHistory.json()).map(row => row.entityId), [bankAccount.id]);
  const invalidHistoryDate = await fetch(`${base}/api/history?from=2026-02-31`, { headers: { Cookie: cookie } });
  assert.equal(invalidHistoryDate.status, 400);
  const partyResponse = await fetch(`${base}/api/parties`, {
    method: 'POST',
    headers: { Cookie: cookie, 'Content-Type': 'application/json', 'X-CSRF-Token': session.csrfToken },
    body: JSON.stringify({ name: 'Synthetic ledger filter customer', type: 'customer' })
  });
  assert.equal(partyResponse.status, 201);
  const party = await partyResponse.json();
  for (const [invoiceDate, rate, key] of [
    ['2026-01-10', 100, 'ledger-before'],
    ['2026-01-20', 50, 'ledger-within'],
    ['2026-02-01', 25, 'ledger-after']
  ]) {
    const invoiceResponse = await fetch(`${base}/api/sales`, {
      method: 'POST',
      headers: {
        Cookie: cookie, 'Content-Type': 'application/json',
        'X-CSRF-Token': session.csrfToken, 'Idempotency-Key': key
      },
      body: JSON.stringify({
        partyId: party.id, invoiceDate, items: [{ name: 'Synthetic part', quantity: 1, rate }]
      })
    });
    assert.equal(invoiceResponse.status, 201);
    if (key === 'ledger-within') assert.match((await invoiceResponse.json()).invoiceNumber, /^SYN-/);
  }
  const dashboardRange = await fetch(`${base}/api/dashboard?from=2026-01-15&to=2026-01-31`, {
    headers: { Cookie: cookie }
  }).then(response => response.json());
  assert.equal(dashboardRange.salesTotal, 50);
  assert.equal(dashboardRange.receivables, 150);
  const salesReport = await fetch(`${base}/api/reports/sales?from=2026-01-15&to=2026-01-31`, {
    headers: { Cookie: cookie }
  }).then(response => response.json());
  assert.equal(salesReport.length, 1);
  assert.equal(salesReport[0].invoiceDate, '2026-01-20');
  const partyLedger = await fetch(`${base}/api/ledger/${party.id}?from=2026-01-15&to=2026-01-31`, {
    headers: { Cookie: cookie }
  });
  const filteredStatement = await partyLedger.json();
  assert.equal(filteredStatement.records.length, 1);
  assert.equal(filteredStatement.records[0].balance, 150);
  assert.equal(filteredStatement.currentBalance, 150);
  const saleNotificationsResponse = await fetch(`${base}/api/notifications?type=sale-created&unread=true`, {
    headers: { Cookie: cookie }
  });
  const saleNotifications = await saleNotificationsResponse.json();
  assert.equal(saleNotifications.length, 3);
  const markNotificationRead = await fetch(`${base}/api/notifications/${saleNotifications[0].id}/read`, {
    method: 'POST',
    headers: { Cookie: cookie, 'Content-Type': 'application/json', 'X-CSRF-Token': session.csrfToken },
    body: '{}'
  });
  assert.equal(markNotificationRead.status, 200);
  const readNotifications = await fetch(`${base}/api/notifications?type=sale-created&unread=false`, {
    headers: { Cookie: cookie }
  });
  assert.deepEqual((await readNotifications.json()).map(row => row.id), [saleNotifications[0].id]);
  const invalidNotificationFilter = await fetch(`${base}/api/notifications?unread=maybe`, {
    headers: { Cookie: cookie }
  });
  assert.equal(invalidNotificationFilter.status, 400);
  const employeeCreate = await fetch(`${base}/api/users`, {
    method: 'POST',
    headers: { Cookie: cookie, 'Content-Type': 'application/json', 'X-CSRF-Token': session.csrfToken },
    body: JSON.stringify({ username: 'staff-member', password: 'synthetic-employee-pass-2026' })
  });
  assert.equal(employeeCreate.status, 201);
  const createdUserNotification = await fetch(`${base}/api/notifications?type=user-created&unread=true`, {
    headers: { Cookie: cookie }
  }).then(response => response.json());
  assert.equal(createdUserNotification.length, 1);
  assert.match(createdUserNotification[0].message, /staff-member/);
  assert.equal(createdUserNotification[0].message.includes('synthetic-employee-pass-2026'), false);
  const employeeLogin = await fetch(`${base}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'staff-member', password: 'synthetic-employee-pass-2026' })
  });
  assert.equal(employeeLogin.status, 200);
  let employeeSession = await employeeLogin.json();
  let employeeCookie = employeeLogin.headers.get('set-cookie').split(';')[0];
  const unpermittedSearch = await fetch(`${base}/api/search?q=SYN`, { headers: { Cookie: employeeCookie } });
  assert.deepEqual(await unpermittedSearch.json(), []);
  assert.equal((await fetch(`${base}/api/dashboard`, { headers: { Cookie: employeeCookie } })).status, 403);
  assert.equal((await fetch(`${base}/api/parties`, { headers: { Cookie: employeeCookie } })).status, 403);
  assert.equal((await fetch(`${base}/api/financial-accounts`, { headers: { Cookie: employeeCookie } })).status, 403);
  assert.equal((await fetch(`${base}/api/expenses`, { headers: { Cookie: employeeCookie } })).status, 403);
  assert.equal((await fetch(`${base}/api/employees`, { headers: { Cookie: employeeCookie } })).status, 403);
  assert.equal((await fetch(`${base}/api/payroll`, { headers: { Cookie: employeeCookie } })).status, 403);
  assert.equal((await fetch(`${base}/api/reports/trial-balance`, { headers: { Cookie: employeeCookie } })).status, 403);
  assert.equal((await fetch(`${base}/api/history`, { headers: { Cookie: employeeCookie } })).status, 403);
  assert.equal((await fetch(`${base}/api/notifications`, { headers: { Cookie: employeeCookie } })).status, 403);
  assert.equal((await fetch(`${base}/api/settings`, { headers: { Cookie: employeeCookie } })).status, 403);
  assert.equal((await fetch(`${base}/api/company-profile`, { headers: { Cookie: employeeCookie } })).status, 403);
  assert.equal((await fetch(`${base}/api/financial-accounts`, {
    method: 'POST',
    headers: { Cookie: employeeCookie, 'Content-Type': 'application/json', 'X-CSRF-Token': employeeSession.csrfToken },
    body: JSON.stringify({ name: 'Unauthorized account', type: 'cash' })
  })).status, 403);
  assert.equal((await fetch(`${base}/api/parties`, {
    method: 'POST', headers: { Cookie: employeeCookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'No CSRF', type: 'customer' })
  })).status, 403);
  const permissionUpdate = await fetch(`${base}/api/users/${employeeSession.user.id}`, {
    method: 'PUT',
    headers: { Cookie: cookie, 'Content-Type': 'application/json', 'X-CSRF-Token': session.csrfToken },
    body: JSON.stringify({
      username: 'staff-member', role: 'Employee', active: true,
      permissions: ['dashboard', 'sales.view', 'settings', 'users', 'backup']
    })
  });
  assert.equal(permissionUpdate.status, 200);
  const updatedUserNotifications = await fetch(`${base}/api/notifications?type=user-updated&unread=true`, {
    headers: { Cookie: cookie }
  }).then(response => response.json());
  assert.ok(updatedUserNotifications.some(item => item.entityId === employeeSession.user.id));
  assert.equal((await fetch(`${base}/api/dashboard`, { headers: { Cookie: employeeCookie } })).status, 401);
  const refreshedEmployeeLogin = await fetch(`${base}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'staff-member', password: 'synthetic-employee-pass-2026' })
  });
  employeeSession = await refreshedEmployeeLogin.json();
  employeeCookie = refreshedEmployeeLogin.headers.get('set-cookie').split(';')[0];
  assert.equal((await fetch(`${base}/api/dashboard`, { headers: { Cookie: employeeCookie } })).status, 200);
  assert.equal((await fetch(`${base}/api/sales`, { headers: { Cookie: employeeCookie } })).status, 200);
  assert.equal((await fetch(`${base}/api/company-profile`, { headers: { Cookie: employeeCookie } })).status, 200);
  assert.equal((await fetch(`${base}/api/purchases`, { headers: { Cookie: employeeCookie } })).status, 403);
  assert.equal((await fetch(`${base}/api/parties`, { headers: { Cookie: employeeCookie } })).status, 403);
  assert.equal((await fetch(`${base}/api/settings`, { headers: { Cookie: employeeCookie } })).status, 200);
  assert.equal((await fetch(`${base}/api/users`, { headers: { Cookie: employeeCookie } })).status, 403);
  assert.equal((await fetch(`${base}/api/backups`, { headers: { Cookie: employeeCookie } })).status, 403);
  assert.equal((await fetch(`${base}/api/settings`, {
    method: 'PUT',
    headers: { Cookie: employeeCookie, 'Content-Type': 'application/json', 'X-CSRF-Token': employeeSession.csrfToken },
    body: JSON.stringify({ autoLedgerPosting: true, postingDelayHours: 24 })
  })).status, 403);
  assert.equal((await fetch(`${base}/api/users`, {
    method: 'POST',
    headers: { Cookie: employeeCookie, 'Content-Type': 'application/json', 'X-CSRF-Token': employeeSession.csrfToken },
    body: JSON.stringify({ username: 'not-an-admin', password: 'synthetic-password-for-user' })
  })).status, 403);
  const scopedSearch = await fetch(`${base}/api/search?q=SYN`, { headers: { Cookie: employeeCookie } });
  assert.ok((await scopedSearch.json()).every(result => result.type === 'Sale invoice'));
  assert.equal((await fetch(`${base}/api/journal/synthetic-entry/link`, {
    method: 'POST',
    headers: { Cookie: employeeCookie, 'Content-Type': 'application/json', 'X-CSRF-Token': employeeSession.csrfToken },
    body: JSON.stringify({ partyId: 'synthetic-party' })
  })).status, 403);
  assert.equal((await fetch(`${base}/api/sales/synthetic-invoice/print`, {
    method: 'POST',
    headers: { Cookie: employeeCookie, 'Content-Type': 'application/json', 'X-CSRF-Token': employeeSession.csrfToken },
    body: '{}'
  })).status, 403);
  assert.equal((await fetch(`${base}/api/exchanges`, { headers: { Cookie: employeeCookie } })).status, 403);
  const matrixPermissions = [
    'dashboard', 'sales.add', 'sales.view', 'sales.edit', 'sales.void',
    'purchases.add', 'purchases.view', 'purchases.edit', 'purchases.void',
    'accounts', 'parties.add', 'payments', 'returns', 'reports', 'users',
    'notifications', 'settings', 'backup', 'history', 'expenses', 'employees', 'payroll'
  ];
  const matrixPermissionUpdate = await fetch(`${base}/api/users/${employeeSession.user.id}`, {
    method: 'PUT',
    headers: { Cookie: cookie, 'Content-Type': 'application/json', 'X-CSRF-Token': session.csrfToken },
    body: JSON.stringify({ permissions: matrixPermissions })
  });
  assert.equal(matrixPermissionUpdate.status, 200);
  assert.equal((await fetch(`${base}/api/dashboard`, { headers: { Cookie: employeeCookie } })).status, 401);
  const matrixLogin = await fetch(`${base}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'staff-member', password: 'synthetic-employee-pass-2026' })
  });
  employeeSession = await matrixLogin.json();
  employeeCookie = matrixLogin.headers.get('set-cookie').split(';')[0];
  const employeeHeaders = { Cookie: employeeCookie };
  const employeePost = (url, body = {}) => fetch(`${base}${url}`, {
    method: 'POST',
    headers: { ...employeeHeaders, 'Content-Type': 'application/json', 'X-CSRF-Token': employeeSession.csrfToken },
    body: JSON.stringify(body)
  });
  assert.equal((await fetch(`${base}/api/sales`, { headers: employeeHeaders })).status, 200);
  assert.equal((await fetch(`${base}/api/purchases`, { headers: employeeHeaders })).status, 200);
  assert.equal((await fetch(`${base}/api/parties`, { headers: employeeHeaders })).status, 200);
  assert.equal((await fetch(`${base}/api/financial-accounts`, { headers: employeeHeaders })).status, 200);
  assert.equal((await fetch(`${base}/api/company-profile`, { headers: employeeHeaders })).status, 200);
  assert.equal((await fetch(`${base}/api/payments`, { headers: employeeHeaders })).status, 200);
  assert.equal((await fetch(`${base}/api/returns`, { headers: employeeHeaders })).status, 200);
  assert.equal((await fetch(`${base}/api/exchanges`, { headers: employeeHeaders })).status, 200);
  assert.equal((await fetch(`${base}/api/reports/trial-balance`, { headers: employeeHeaders })).status, 200);
  assert.equal((await fetch(`${base}/api/notifications`, { headers: employeeHeaders })).status, 200);
  assert.equal((await fetch(`${base}/api/history`, { headers: employeeHeaders })).status, 200);
  assert.equal((await fetch(`${base}/api/expenses`, { headers: employeeHeaders })).status, 200);
  assert.equal((await fetch(`${base}/api/employees`, { headers: employeeHeaders })).status, 200);
  assert.equal((await fetch(`${base}/api/expense-categories`, { headers: employeeHeaders })).status, 200);
  assert.equal((await fetch(`${base}/api/payroll`, { headers: employeeHeaders })).status, 200);
  assert.equal((await fetch(`${base}/api/journal`, { headers: employeeHeaders })).status, 200);
  assert.equal((await fetch(`${base}/api/settings`, { headers: employeeHeaders })).status, 200);
  assert.equal((await fetch(`${base}/api/sales/unknown`, {
    method: 'PUT', headers: { ...employeeHeaders, 'Content-Type': 'application/json', 'X-CSRF-Token': employeeSession.csrfToken }, body: '{}'
  })).status, 404);
  assert.equal((await fetch(`${base}/api/purchases/unknown`, {
    method: 'PUT', headers: { ...employeeHeaders, 'Content-Type': 'application/json', 'X-CSRF-Token': employeeSession.csrfToken }, body: '{}'
  })).status, 404);
  assert.equal((await employeePost('/api/sales')).status, 400);
  assert.equal((await employeePost('/api/purchases')).status, 400);
  assert.equal((await employeePost('/api/parties')).status, 400);
  assert.equal((await employeePost('/api/sales/unknown/void', { reason: 'test' })).status, 403);
  assert.equal((await employeePost('/api/purchases/unknown/void', { reason: 'test' })).status, 403);
  assert.equal((await employeePost('/api/employees')).status, 403);
  assert.equal((await fetch(`${base}/api/users`, { headers: employeeHeaders })).status, 403);
  assert.equal((await fetch(`${base}/api/permissions`, { headers: employeeHeaders })).status, 403);
  assert.equal((await fetch(`${base}/api/backups`, { headers: employeeHeaders })).status, 403);
  assert.equal((await employeePost('/api/financial-accounts', { name: 'Blocked account', type: 'cash' })).status, 403);
  const reportOnlyUpdate = await fetch(`${base}/api/users/${employeeSession.user.id}`, {
    method: 'PUT',
    headers: { Cookie: cookie, 'Content-Type': 'application/json', 'X-CSRF-Token': session.csrfToken },
    body: JSON.stringify({ permissions: ['reports'] })
  });
  assert.equal(reportOnlyUpdate.status, 200);
  assert.equal((await fetch(`${base}/api/reports/trial-balance`, { headers: employeeHeaders })).status, 401);
  const reportOnlyLogin = await fetch(`${base}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'staff-member', password: 'synthetic-employee-pass-2026' })
  });
  employeeSession = await reportOnlyLogin.json();
  employeeCookie = reportOnlyLogin.headers.get('set-cookie').split(';')[0];
  assert.equal((await fetch(`${base}/api/company-profile`, { headers: { Cookie: employeeCookie } })).status, 200);
  assert.equal((await fetch(`${base}/api/reports/trial-balance`, { headers: { Cookie: employeeCookie } })).status, 200);
  assert.equal((await fetch(`${base}/api/reports/expenses`, { headers: { Cookie: employeeCookie } })).status, 403);
  assert.equal((await fetch(`${base}/api/reports/payroll`, { headers: { Cookie: employeeCookie } })).status, 403);
  assert.equal((await fetch(`${base}/api/sales`, { headers: { Cookie: employeeCookie } })).status, 403);
  const passwordReset = await fetch(`${base}/api/users/${employeeSession.user.id}`, {
    method: 'PUT',
    headers: { Cookie: cookie, 'Content-Type': 'application/json', 'X-CSRF-Token': session.csrfToken },
    body: JSON.stringify({
      username: 'staff-member', role: 'Employee', active: true,
      permissions: ['dashboard'], password: 'synthetic-employee-pass-reset-2026'
    })
  });
  assert.equal(passwordReset.status, 200);
  assert.equal((await fetch(`${base}/api/dashboard`, { headers: { Cookie: employeeCookie } })).status, 401);
  const resetLogin = await fetch(`${base}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'staff-member', password: 'synthetic-employee-pass-reset-2026' })
  });
  employeeSession = await resetLogin.json();
  employeeCookie = resetLogin.headers.get('set-cookie').split(';')[0];
  const lastAdminDisable = await fetch(`${base}/api/users/${session.user.id}`, {
    method: 'PUT',
    headers: { Cookie: cookie, 'Content-Type': 'application/json', 'X-CSRF-Token': session.csrfToken },
    body: JSON.stringify({ active: false, role: 'Admin', permissions: [] })
  });
  assert.equal(lastAdminDisable.status, 409);
  assert.equal((await fetch(`${base}/api/parties`, {
    method: 'POST', headers: { Cookie: employeeCookie, 'Content-Type': 'application/json', 'X-CSRF-Token': employeeSession.csrfToken },
    body: JSON.stringify({ name: 'No permission', type: 'customer' })
  })).status, 403);
  const deactivateEmployee = await fetch(`${base}/api/users/${employeeSession.user.id}`, {
    method: 'PUT',
    headers: { Cookie: cookie, 'Content-Type': 'application/json', 'X-CSRF-Token': session.csrfToken },
    body: JSON.stringify({ active: false })
  });
  assert.equal(deactivateEmployee.status, 200);
  assert.equal((await fetch(`${base}/api/dashboard`, { headers: { Cookie: employeeCookie } })).status, 401);
  assert.equal((await fetch(`${base}/api/setup`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'other', password: 'another-long-password-2026' })
  })).status, 409);
  const logout = await fetch(`${base}/api/auth/logout`, {
    method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'application/json', 'X-CSRF-Token': session.csrfToken }, body: '{}'
  });
  assert.equal(logout.status, 200);
  assert.equal((await fetch(`${base}/api/dashboard`, { headers: { Cookie: cookie } })).status, 401);
  const savedUser = JSON.parse(await fs.readFile(path.join(directory, 'users.json'), 'utf8'))[0];
  assert.notEqual(savedUser.passwordHash, 'a-long-test-password-2026');
  assert.ok(savedUser.passwordHash.includes(':'));
  const generatedSecret = await fs.readFile(path.join(directory, '.session-secret'), 'utf8');
  assert.equal(generatedSecret.trim().length, 96);
  assert.ok((await fs.stat(path.join(directory, 'sessions.json'))).isFile());
});

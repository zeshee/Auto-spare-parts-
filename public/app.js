(() => {
  const app = document.querySelector('#app');
  let currency = 'PKR';
  const money = n => new Intl.NumberFormat(undefined, { style: 'currency', currency }).format(Number(n || 0));
  const requestId = () => globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
  const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const nav = [
    ['dashboard', 'Dashboard'], ['sale-new', 'Add Sale / Digital Journal'], ['sales', 'All Sale Invoices'],
    ['purchase-new', 'Add Purchase'], ['purchases', 'All Purchase Invoices'], ['accounts', 'Accounts / Ledgers'],
    ['inventory', 'Inventory / Stock'], ['payments', 'Payments'], ['returns', 'Returns / Exchanges'],
    ['expenses', 'Expenses'], ['employees', 'Employees / Payroll'], ['journal', 'Digital Journal'], ['reports', 'Reports'],
    ['users', 'User Management'], ['notifications', 'Notifications'], ['settings', 'Settings'],
    ['company-profile', 'Company Profile'], ['history', 'Transaction History']
  ];
  const navPermission = {
    dashboard: 'dashboard', 'sale-new': 'sales.add', sales: 'sales.view',
    'purchase-new': 'purchases.add', purchases: 'purchases.view', accounts: 'accounts',
    inventory: 'dashboard', payments: 'payments', returns: 'returns', expenses: 'expenses',
    employees: 'employees', journal: 'sales.view', reports: 'reports',
    users: 'users', notifications: 'notifications', settings: 'settings',
    'company-profile': 'settings', history: 'history'
  };
  let state = { user: null, csrf: null, page: 'dashboard', parties: [], sales: [], purchases: [] };
  const request = async (url, options = {}) => {
    const response = await fetch(url, {
      ...options, credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', ...(state.csrf ? { 'X-CSRF-Token': state.csrf } : {}), ...(options.headers || {}) }
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || `Request failed (${response.status})`);
    return data;
  };
  const notify = message => {
    const node = document.querySelector('#message');
    if (node) { node.textContent = message; node.className = 'notice'; }
  };
  const fail = message => {
    const node = document.querySelector('#message');
    if (node) { node.textContent = message; node.className = 'notice error'; }
    else window.alert(message);
  };
  const escapeCsv = value => {
    const text = String(value ?? '');
    const spreadsheetSafe = typeof value === 'string' && /^[\s\uFEFF]*[=+\-@]/u.test(text) ? `'${text}` : text;
    return `"${spreadsheetSafe.replaceAll('"', '""')}"`;
  };
  const downloadCsv = (filename, rows, keys = Object.keys(rows[0] || {})) => {
    if (!rows.length) return;
    const content = [keys.map(escapeCsv).join(','), ...rows.map(row =>
      keys.map(key => escapeCsv(typeof row[key] === 'object' ? JSON.stringify(row[key]) : row[key])).join(',')
    )].join('\n');
    const link = document.createElement('a');
    const url = URL.createObjectURL(new Blob(['\uFEFF', content], { type: 'text/csv;charset=utf-8' }));
    link.href = url;
    link.download = filename;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 0);
  };
  const downloadExcelXml = (filename, rows, keys = Object.keys(rows[0] || {})) => {
    const link = document.createElement('a');
    const blob = new Blob([window.excelXml(rows, keys)], { type: 'application/vnd.ms-excel;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    link.href = url;
    link.download = filename;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 0);
  };

  function authScreen(setup) {
    app.innerHTML = `<main class="login-screen"><section class="auth-card">
      <h1>MASHALLAH AUTO SPARE PARTS</h1>
      <p class="sub">${setup ? 'Create the first administrator account.' : 'Sign in to your business workspace.'}</p>
      <div id="message"></div><form id="auth-form">
        <div class="field"><label>Username</label><input name="username" required minlength="3" autocomplete="username"></div>
        <div class="field"><label>Password</label><input name="password" type="password" required ${setup ? 'minlength="12"' : ''} autocomplete="${setup ? 'new-password' : 'current-password'}"></div>
        <button class="primary" type="submit">${setup ? 'Create administrator' : 'Sign in'}</button>
      </form></section></main>`;
    document.querySelector('#auth-form').addEventListener('submit', async e => {
      e.preventDefault();
      const body = Object.fromEntries(new FormData(e.currentTarget));
      try {
        const result = await request(setup ? '/api/setup' : '/api/auth/login', { method: 'POST', body: JSON.stringify(body) });
        state.user = result.user; state.csrf = result.csrfToken; render();
      } catch (error) { fail(error.message); }
    });
  }
  const title = () => nav.find(item => item[0] === state.page)?.[1] || 'Dashboard';
  const can = permission => state.user?.role === 'Admin' || state.user?.permissions?.includes(permission);
  function shell(content) {
    app.innerHTML = `<div class="shell"><aside class="sidebar"><div class="brand">MASHALLAH AUTO SPARE PARTS<span>BUSINESS MANAGEMENT</span></div>
      <input id="global-search" type="search" placeholder="Search invoices, parties…" aria-label="Global search">
      <nav class="nav">${nav.filter(([key]) => key === 'inventory' || state.user.role === 'Admin' || state.user.permissions?.includes(navPermission[key])).map(([key, label]) => `<button data-page="${key}" class="${state.page === key ? 'active' : ''}">${label}</button>`).join('')}</nav>
      </aside><main class="main"><header class="topbar"><span class="user">${esc(state.user.username)} · ${esc(state.user.role)}</span><button class="secondary" id="logout">Log out</button></header>
      <section class="content"><h1>${esc(title())}</h1><p class="sub">Shared local business records · ${new Date().toLocaleString()}</p><div id="message"></div>${content}</section></main></div>`;
    app.querySelectorAll('[data-page]').forEach(button => button.addEventListener('click', () => { state.page = button.dataset.page; render(); }));
    document.querySelector('#global-search').addEventListener('keydown', event => {
      if (event.key === 'Enter' && event.currentTarget.value.trim().length >= 2) {
        state.searchQuery = event.currentTarget.value.trim();
        state.page = 'search';
        render();
      }
    });
    document.querySelector('#logout').addEventListener('click', async () => {
      try { await request('/api/auth/logout', { method: 'POST', body: '{}' }); state.user = null; state.csrf = null; authScreen(false); }
      catch (error) { fail(error.message); }
    });
  }
  async function getData(url) { return request(url); }
  async function renderDashboard() {
    const data = await getData(`/api/dashboard?from=${encodeURIComponent(state.dashboardFrom || new Date().toISOString().slice(0, 10))}&to=${encodeURIComponent(state.dashboardTo || new Date().toISOString().slice(0, 10))}`);
    shell(`<section class="panel"><div class="fields"><div class="field"><label>From</label><input id="dashboard-from" type="date" value="${esc(state.dashboardFrom || new Date().toISOString().slice(0, 10))}"></div><div class="field"><label>To</label><input id="dashboard-to" type="date" value="${esc(state.dashboardTo || new Date().toISOString().slice(0, 10))}"></div></div></section>
      <div class="actions">${can('sales.add') ? '<button class="secondary" data-page="sale-new">New sale</button>' : ''}${can('purchases.add') ? '<button class="secondary" data-page="purchase-new">New purchase</button>' : ''}${can('payments') ? '<button class="secondary" data-page="payments">Record payment</button>' : ''}</div>
      <div class="cards">${[['Total Sales', data.salesTotal], ['Total Purchases', data.purchasesTotal], ['Customer Receivables', data.receivables], ['Supplier Payables', data.payables], ['Cash balance', data.cash], ['Bank balance', data.bank], ["Today's Sales", data.todaySales], ['Pending Journal', data.journalPending]].map(([label, value]) => `<div class="card"><label>${label}</label><strong>${money(value)}</strong></div>`).join('')}</div>
      <section class="panel"><h2>Recent sales</h2>${table(data.recentSales, ['invoiceNumber', 'invoiceDate', 'partyName', 'total', 'remaining'], ['Invoice', 'Date', 'Customer', 'Total', 'Remaining'])}</section>
      <section class="panel"><h2>Recent purchases</h2>${table(data.recentPurchases, ['invoiceNumber', 'invoiceDate', 'partyName', 'total', 'remaining'], ['Invoice', 'Date', 'Supplier', 'Total', 'Remaining'])}</section>
      <section class="panel"><h2>Recent payments</h2>${table(data.recentPayments.map(payment => ({
        date: payment.date?.slice(0, 10), direction: payment.direction, partyName: payment.partyName,
        amount: money(payment.amount), method: payment.method, status: payment.reversedAt ? 'Reversed' : 'Posted'
      })), ['date', 'direction', 'partyName', 'amount', 'method', 'status'], ['Date', 'Type', 'Party', 'Amount', 'Method', 'Status'])}</section>`);
    ['dashboard-from', 'dashboard-to'].forEach(id => document.getElementById(id).addEventListener('change', () => {
      state.dashboardFrom = document.getElementById('dashboard-from').value;
      state.dashboardTo = document.getElementById('dashboard-to').value;
      render();
    }));
  }
  function table(rows, keys, labels) {
    if (!rows?.length) return '<div class="empty">No records yet</div>';
    return `<div class="table-wrap"><table><thead><tr>${labels.map(l => `<th>${l}</th>`).join('')}</tr></thead><tbody>${rows.map(row => `<tr>${keys.map(key => `<td>${esc(['total', 'remaining', 'paid'].includes(key) ? money(row[key]) : row[key])}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
  }
  async function invoiceForm(kind) {
    const isSale = kind === 'sales';
    const [parties, financialAccounts] = await Promise.all([getData('/api/parties'), getData('/api/financial-accounts')]);
    const accountOptions = type => financialAccounts.filter(account => account.type === type && account.active)
      .map(account => `<option value="${esc(account.id)}">${esc(account.name)} · ${money(account.balance)}</option>`).join('');
    const options = parties.filter(p => p.type === (isSale ? 'customer' : 'supplier') || p.type === 'both')
      .map(p => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('');
    shell(`<div class="actions"><button type="button" class="secondary" id="open-digital-journal">Open Digital Journal</button></div><section class="panel"><form id="invoice-form">
      <div class="fields"><div class="field"><label>${isSale ? 'Customer account' : 'Supplier'}</label><select name="partyId"><option value="">${isSale ? 'Choose account or temporary customer' : 'Choose supplier'}</option>${options}</select></div>
      ${isSale ? `<div class="field"><label>Customer type</label><select name="customerType"><option value="permanent">Permanent account</option><option value="temporary">Temporary customer</option></select></div>` : ''}
      ${isSale ? '<div class="field"><label>Temporary customer name</label><input name="customerName"></div><div class="field"><label>Mobile</label><input name="mobile"></div>' : ''}
      <div class="field"><label>Invoice date</label><input name="invoiceDate" type="date" value="${new Date().toISOString().slice(0, 10)}" required></div>
      <div class="field"><label>Discount</label><input name="discount" type="number" min="0" step="0.01" value="0"></div>
      <div class="field"><label>Initial payment</label><input name="paidAmount" type="number" min="0" step="0.01" value="0"></div>
      <div class="field"><label>Payment method</label><select name="paymentMethod"><option value="cash">Cash</option><option value="bank">Bank</option></select></div>
      <div class="field"><label>Deposit account</label><select name="accountId">${accountOptions('cash')}</select></div>
      </div><h2 style="margin-top:22px">Items</h2><div id="items"><div class="item-row"><input name="itemName" placeholder="Item name" required><input name="quantity" type="number" min="0.01" step="0.01" placeholder="Qty" required><input name="rate" type="number" min="0" step="0.01" placeholder="Rate" required><output>—</output><button type="button" class="secondary remove">×</button></div></div>
      <button type="button" class="secondary" id="add-item">Add item</button><div class="field" style="margin-top:15px"><label>Notes</label><textarea name="notes"></textarea></div>
      <div class="actions"><button class="primary" type="submit">Save ${isSale ? 'sale' : 'purchase'}</button></div></form></section>`);
    document.querySelector('#open-digital-journal').addEventListener('click', () => { state.page = 'journal'; render(); });
    const itemContainer = document.querySelector('#items');
    const updateAccountOptions = () => {
      const select = document.querySelector('#invoice-form [name=accountId]');
      const method = document.querySelector('#invoice-form [name=paymentMethod]').value;
      const previous = select.value;
      select.innerHTML = accountOptions(method);
      if ([...select.options].some(option => option.value === previous)) select.value = previous;
    };
    document.querySelector('#invoice-form [name=paymentMethod]').addEventListener('change', updateAccountOptions);
    const template = () => `<div class="item-row"><input name="itemName" placeholder="Item name" required><input name="quantity" type="number" min="0.01" step="0.01" placeholder="Qty" required><input name="rate" type="number" min="0" step="0.01" placeholder="Rate" required><output>—</output><button type="button" class="secondary remove">×</button></div>`;
    document.querySelector('#add-item').addEventListener('click', () => itemContainer.insertAdjacentHTML('beforeend', template()));
    itemContainer.addEventListener('input', e => {
      const row = e.target.closest('.item-row');
      if (row) row.querySelector('output').value = money(Number(row.querySelector('[name=quantity]').value) * Number(row.querySelector('[name=rate]').value));
    });
    itemContainer.addEventListener('click', e => { if (e.target.matches('.remove') && itemContainer.children.length > 1) e.target.closest('.item-row').remove(); });
    document.querySelector('#invoice-form').addEventListener('submit', async e => {
      e.preventDefault();
      const form = e.currentTarget, values = Object.fromEntries(new FormData(form));
      const items = [...itemContainer.querySelectorAll('.item-row')].map(row => ({
        name: row.querySelector('[name=itemName]').value, quantity: row.querySelector('[name=quantity]').value, rate: row.querySelector('[name=rate]').value
      }));
      const body = { ...values, items };
      if (isSale && values.customerType === 'temporary') body.partyId = '';
      const submit = form.querySelector('[type=submit]');
      const idempotencyKey = form.dataset.idempotencyKey || (form.dataset.idempotencyKey = requestId());
      submit.disabled = true;
      try {
        const result = await request(`/api/${kind}`, { method: 'POST', headers: { 'Idempotency-Key': idempotencyKey }, body: JSON.stringify(body) });
        delete form.dataset.idempotencyKey;
        notify(`Saved invoice ${result.invoiceNumber} · balance ${money(result.remaining)}`);
        form.reset(); state.page = isSale ? 'sales' : 'purchases'; render();
      } catch (error) { fail(error.message); }
      finally { if (submit.isConnected) submit.disabled = false; }
    });
  }
  async function invoiceList(kind) {
    const [rows, company] = await Promise.all([getData(`/api/${kind}`), getData('/api/company-profile')]);
    const labels = kind === 'sales' ? ['Invoice', 'Date', 'Customer', 'Total', 'Paid', 'Remaining', 'Status'] : ['Invoice', 'Date', 'Supplier', 'Total', 'Paid', 'Remaining', 'Status'];
    const keys = ['invoiceNumber', 'invoiceDate', 'partyName', 'total', 'paid', 'remaining', 'paymentStatus'];
    const canEdit = can(`${kind}.edit`), canVoid = can(`${kind}.void`) && state.user.role === 'Admin';
    const header = [...labels, 'Actions'];
    const invoiceRows = rows.length ? `<div class="table-wrap"><table><thead><tr>${header.map(label => `<th>${label}</th>`).join('')}</tr></thead><tbody>${rows.map(row => `<tr>${keys.map(key => `<td>${esc(['total', 'remaining', 'paid'].includes(key) ? money(row[key]) : row[key])}</td>`).join('')}<td><button class="secondary invoice-pdf" data-id="${esc(row.id)}">PDF / local print</button> ${state.user.role === 'Admin' && !row.voidedAt ? `<button class="secondary invoice-host-print" data-id="${esc(row.id)}">Print on host</button>` : ''} ${canEdit && !row.voidedAt && row.paid === 0 ? `<button class="secondary edit-invoice" data-id="${esc(row.id)}">Edit</button>` : ''} ${canVoid && !row.voidedAt && row.paid === 0 ? `<button class="secondary void-invoice" data-id="${esc(row.id)}">Cancel</button>` : ''}${row.voidedAt ? 'Cancelled' : ''}</td></tr>`).join('')}</tbody></table></div>` : '<div class="empty">No records yet</div>';
    shell(`<div class="actions"><button id="print" class="secondary">Print this report</button></div><section class="panel">${invoiceRows}</section><div id="invoice-editor"></div>`);
    document.querySelector('#print').addEventListener('click', () => window.print());
    document.querySelectorAll('.invoice-pdf').forEach(button => button.addEventListener('click', () => {
      const invoice = rows.find(row => row.id === button.dataset.id);
      const popup = window.open('', '_blank');
      if (!popup) return fail('Allow a new window to open the invoice PDF/print view.');
      popup.opener = null;
      const itemRows = invoice.items.map(item => `<tr><td>${esc(item.name)}</td><td>${esc(item.quantity)}</td><td>${money(item.rate)}</td><td>${money(item.total)}</td></tr>`).join('');
      const companyLogo = company.companyLogo ? `<img class="logo" src="${esc(company.companyLogo)}" alt="">` : '';
      const companyContact = [company.address, company.phone].filter(Boolean).map(esc).join(' · ');
      popup.document.open();
      popup.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>${esc(invoice.invoiceNumber)}</title><style>
        body{font:14px Arial,sans-serif;color:#111;max-width:800px;margin:32px auto;padding:24px}.company{display:flex;align-items:center;gap:16px;border-bottom:2px solid #222;padding-bottom:16px}.logo{max-width:120px;max-height:70px;object-fit:contain}h1{font-size:24px}table{width:100%;border-collapse:collapse;margin:24px 0}th,td{text-align:left;padding:9px;border-bottom:1px solid #ccc}.total{text-align:right;font-size:20px;font-weight:bold}@media print{body{margin:0;max-width:none}}
      </style></head><body><header class="company">${companyLogo}<div><h2>${esc(company.companyName)}</h2><p>${companyContact}</p></div></header><h1>${esc(invoice.invoiceNumber)}</h1><p>${esc(invoice.invoiceDate)} · ${esc(invoice.partyName)}</p><table><thead><tr><th>Item</th><th>Qty</th><th>Rate</th><th>Total</th></tr></thead><tbody>${itemRows}</tbody></table><p>Discount: ${money(invoice.discount)}</p><p class="total">Total: ${money(invoice.total)}</p><p>Paid: ${money(invoice.paid)}</p><p>Balance due: ${money(invoice.remaining)}</p><p>${esc(invoice.notes || '')}</p></body></html>`);
      popup.document.close();
      popup.focus();
      setTimeout(() => popup.print(), 250);
    }));
    document.querySelectorAll('.invoice-host-print').forEach(button => button.addEventListener('click', async () => {
      try {
        await request(`/api/${kind}/${button.dataset.id}/print`, { method: 'POST', body: '{}' });
        notify('Invoice sent to the configured Windows host printer.');
      } catch (error) { fail(error.message); }
    }));
    document.querySelectorAll('.edit-invoice').forEach(button => button.addEventListener('click', () => {
      const invoice = rows.find(row => row.id === button.dataset.id);
      const editor = document.querySelector('#invoice-editor');
      editor.innerHTML = `<section class="panel"><h2>Edit ${esc(invoice.invoiceNumber)} · ${esc(invoice.partyName)}</h2><form id="invoice-edit-form">
        <div class="fields"><div class="field"><label>Invoice date</label><input name="invoiceDate" type="date" value="${esc(invoice.invoiceDate)}" required></div>
        <div class="field"><label>Discount</label><input name="discount" type="number" min="0" step="0.01" value="${esc(invoice.discount)}" required></div>
        <div class="field"><label>Notes</label><textarea name="notes">${esc(invoice.notes)}</textarea></div></div>
        <div id="edit-items">${invoice.items.map(item => `<div class="item-row"><input name="itemName" value="${esc(item.name)}" required><input name="quantity" type="number" min="0.01" step="0.01" value="${esc(item.quantity)}" required><input name="rate" type="number" min="0" step="0.01" value="${esc(item.rate)}" required><output>${money(item.total)}</output><button type="button" class="secondary remove-edit-item">×</button></div>`).join('')}</div>
        <div class="actions"><button type="button" class="secondary" id="add-edit-item">Add item</button><button class="primary">Save changes</button><button type="button" class="secondary" id="cancel-edit">Close</button></div></form></section>`;
      const form = document.querySelector('#invoice-edit-form');
      const itemList = document.querySelector('#edit-items');
      document.querySelector('#add-edit-item').addEventListener('click', () => itemList.insertAdjacentHTML('beforeend', '<div class="item-row"><input name="itemName" placeholder="Item name" required><input name="quantity" type="number" min="0.01" step="0.01" value="1" required><input name="rate" type="number" min="0" step="0.01" required><output>—</output><button type="button" class="secondary remove-edit-item">×</button></div>'));
      itemList.addEventListener('input', event => {
        const row = event.target.closest('.item-row');
        if (row) row.querySelector('output').value = money(Number(row.querySelector('[name=quantity]').value) * Number(row.querySelector('[name=rate]').value));
      });
      itemList.addEventListener('click', event => {
        if (event.target.matches('.remove-edit-item') && itemList.children.length > 1) event.target.closest('.item-row').remove();
      });
      document.querySelector('#cancel-edit').addEventListener('click', () => { editor.innerHTML = ''; });
      form.addEventListener('submit', async event => {
        event.preventDefault();
        const values = Object.fromEntries(new FormData(form));
        values.items = [...itemList.querySelectorAll('.item-row')].map(row => ({
          name: row.querySelector('[name=itemName]').value,
          quantity: row.querySelector('[name=quantity]').value,
          rate: row.querySelector('[name=rate]').value
        }));
        try {
          await request(`/api/${kind}/${encodeURIComponent(invoice.id)}`, { method: 'PUT', body: JSON.stringify(values) });
          await render();
          notify('Invoice updated');
        } catch (error) { fail(error.message); }
      });
    }));
    document.querySelectorAll('.void-invoice').forEach(button => button.addEventListener('click', async () => {
      const reason = prompt('Reason for cancelling this invoice:');
      if (!reason) return;
      try {
        await request(`/api/${kind}/${encodeURIComponent(button.dataset.id)}/void`, { method: 'POST', body: JSON.stringify({ reason }) });
        render();
      } catch (error) { fail(error.message); }
    }));
  }
  async function accounts() {
    const [parties, financialAccounts] = await Promise.all([getData('/api/parties'), getData('/api/financial-accounts')]);
    const activeAccounts = financialAccounts.filter(account => account.active);
    const accountOptions = activeAccounts.map(account => `<option value="${esc(account.id)}">${esc(account.name)} (${esc(account.type)})</option>`).join('');
    shell(`<section class="panel"><h2>Cash and bank accounts</h2>${financialAccounts.length ? `<div class="table-wrap"><table><thead><tr><th>Account</th><th>Type</th><th>Balance</th><th>Unreconciled entries</th></tr></thead><tbody>${financialAccounts.map(account => `<tr><td>${esc(account.name)}</td><td>${esc(account.type)}</td><td>${money(account.balance)}</td><td>${account.records.filter(entry => !entry.reconciliationId).length}</td></tr>`).join('')}</tbody></table></div>` : '<div class="empty">No financial accounts</div>'}
      ${state.user.role === 'Admin' ? `<h3>Create account</h3><form id="financial-account-form" class="fields">
      <div class="field"><label>Account name</label><input name="name" maxlength="100" required></div><div class="field"><label>Type</label><select name="type"><option value="cash">Cash</option><option value="bank">Bank</option></select></div>
      <div class="field"><label>Account number (optional)</label><input name="accountNumber" maxlength="80"></div><div class="field"><label>Opening balance</label><input name="openingBalance" type="number" min="0" step="0.01" value="0"></div>
      <button class="primary">Create account</button></form>` : ''}
      <h3 style="margin-top:20px">Transfer between accounts</h3><form id="transfer-form" class="fields">
      <div class="field"><label>From</label><select name="sourceAccountId" required>${accountOptions}</select></div><div class="field"><label>To</label><select name="destinationAccountId" required>${accountOptions}</select></div>
      <div class="field"><label>Amount</label><input name="amount" type="number" min="0.01" step="0.01" required></div><div class="field"><label>Reference</label><input name="reference" maxlength="120"></div>
      <button class="primary">Record transfer</button></form>
      ${state.user.role === 'Admin' ? `<h3 style="margin-top:20px">Reconcile account</h3><form id="reconcile-form" class="fields">
      <div class="field"><label>Account</label><select name="accountId" required>${accountOptions}</select></div><div class="field"><label>Statement date</label><input name="statementDate" type="date" value="${new Date().toISOString().slice(0, 10)}" required></div>
      <div class="field"><label>Statement balance</label><input name="statementBalance" type="number" step="0.01" required></div>
      <div class="field"><label>Unreconciled entries to clear</label><select name="entryIds" multiple size="5"></select></div><button class="primary">Reconcile selected entries</button></form>` : ''}
      </section><div class="actions"><button class="primary" id="add-party">Add party</button></div><section class="panel"><h2>Party accounts</h2>${parties.length ? `<div class="table-wrap"><table><thead><tr><th>Name</th><th>Type</th><th>Mobile</th><th>Opening</th><th>Direction</th><th>Status</th><th>Actions</th></tr></thead><tbody>${parties.map(p => `<tr><td>${esc(p.name)}</td><td>${esc(p.type)}</td><td>${esc(p.mobile)}</td><td>${money(p.openingBalance)}</td><td>${esc(p.openingDirection)}</td><td>${esc(p.status)}</td><td><button class="secondary statement" data-id="${esc(p.id)}">Statement</button> <button class="secondary receive" data-id="${esc(p.id)}">Payments</button></td></tr>`).join('')}</tbody></table></div>` : '<div class="empty">No party accounts yet</div>'}<div id="ledger"></div></section>`);
    document.querySelectorAll('.statement').forEach(button => button.addEventListener('click', async () => {
      try {
        const target = document.querySelector('#ledger');
        const loadStatement = async (from = '', to = '') => {
          const query = new URLSearchParams();
          if (from) query.set('from', from);
          if (to) query.set('to', to);
          const suffix = query.size ? `?${query}` : '';
          const statement = await getData(`/api/ledger/${button.dataset.id}${suffix}`);
          target.innerHTML = `<div class="fields"><div class="field"><label>From</label><input id="ledger-from" type="date" value="${esc(from)}"></div><div class="field"><label>To</label><input id="ledger-to" type="date" value="${esc(to)}"></div><button class="secondary" id="ledger-filter">Filter statement</button></div><h2 style="margin-top:20px">${esc(statement.party.name)} · Customer balance ${money(statement.receivable)} · Supplier balance ${money(statement.payable)}</h2>${table(statement.records, ['date', 'type', 'reference', 'debit', 'credit', 'balance'], ['Date', 'Entry', 'Reference', 'Debit', 'Credit', 'Net balance'])}`;
          target.querySelector('#ledger-filter').addEventListener('click', async () => {
            try {
              await loadStatement(target.querySelector('#ledger-from').value, target.querySelector('#ledger-to').value);
            } catch (error) { fail(error.message); }
          });
        };
        await loadStatement();
      } catch (error) { fail(error.message); }
    }));
    document.querySelectorAll('.receive').forEach(button => button.addEventListener('click', () => {
      state.paymentPartyId = button.dataset.id;
      state.page = 'payments';
      render();
    }));
    const transferForm = document.querySelector('#transfer-form');
    transferForm.addEventListener('submit', async e => {
      e.preventDefault();
      const form = e.currentTarget;
      const idempotencyKey = form.dataset.idempotencyKey || (form.dataset.idempotencyKey = requestId());
      try {
        await request('/api/financial-accounts/transfers', { method: 'POST', headers: { 'Idempotency-Key': idempotencyKey }, body: JSON.stringify(Object.fromEntries(new FormData(form))) });
        render();
      } catch (error) { fail(error.message); }
    });
    const accountForm = document.querySelector('#financial-account-form');
    accountForm?.addEventListener('submit', async e => {
      e.preventDefault();
      try { await request('/api/financial-accounts', { method: 'POST', body: JSON.stringify(Object.fromEntries(new FormData(e.currentTarget))) }); render(); }
      catch (error) { fail(error.message); }
    });
    const reconcileForm = document.querySelector('#reconcile-form');
    if (reconcileForm) {
      const updateEntries = () => {
        const account = financialAccounts.find(item => item.id === reconcileForm.elements.accountId.value);
        reconcileForm.elements.entryIds.innerHTML = (account?.records || []).filter(entry => !entry.reconciliationId)
          .map(entry => `<option value="${esc(entry.id)}">${esc(entry.date)} · ${esc(entry.description)} · ${entry.direction === 'in' ? '+' : '-'}${money(entry.amount)}</option>`).join('');
      };
      reconcileForm.elements.accountId.addEventListener('change', updateEntries);
      updateEntries();
      reconcileForm.addEventListener('submit', async e => {
        e.preventDefault();
        const values = Object.fromEntries(new FormData(reconcileForm));
        values.entryIds = [...reconcileForm.elements.entryIds.selectedOptions].map(option => option.value);
        try { await request(`/api/financial-accounts/${encodeURIComponent(values.accountId)}/reconcile`, { method: 'POST', body: JSON.stringify(values) }); render(); }
        catch (error) { fail(error.message); }
      });
    }
    document.querySelector('#add-party').addEventListener('click', () => {
      const panel = document.querySelector('.panel');
      panel.insertAdjacentHTML('afterbegin', `<form id="party-form" class="fields" style="margin-bottom:20px">
        <div class="field"><label>Name</label><input name="name" required></div><div class="field"><label>Type</label><select name="type"><option value="customer">Customer</option><option value="supplier">Supplier</option><option value="both">Both</option></select></div>
        <div class="field"><label>Mobile</label><input name="mobile"></div><div class="field"><label>Opening balance</label><input name="openingBalance" type="number" min="0" step="0.01" value="0"></div>
        <div class="field"><label>Opening direction</label><select name="openingDirection"><option value="zero">No opening balance</option><option value="debit">Debit</option><option value="credit">Credit</option></select></div><button class="primary">Save party</button></form>`);
      document.querySelector('#party-form').addEventListener('submit', async e => {
        e.preventDefault(); try { await request('/api/parties', { method: 'POST', body: JSON.stringify(Object.fromEntries(new FormData(e.currentTarget))) }); state.page = 'accounts'; render(); } catch (err) { fail(err.message); }
      });
    });
  }
  async function payments() {
    const [parties, sales, purchases, paymentsList, financialAccounts] = await Promise.all([getData('/api/parties'), getData('/api/sales'), getData('/api/purchases'), getData('/api/payments'), getData('/api/financial-accounts')]);
    const accountOptions = type => financialAccounts.filter(account => account.type === type && account.active)
      .map(account => `<option value="${esc(account.id)}">${esc(account.name)} · ${money(account.balance)}</option>`).join('');
    shell(`<section class="panel"><form id="payment-form"><div class="fields three">
      <div class="field"><label>Payment type</label><select name="direction"><option value="receipt">Receive from customer</option><option value="supplier-payment">Pay supplier</option></select></div>
      <div class="field"><label>Party</label><select name="partyId" required>${parties.map(p => `<option value="${esc(p.id)}" ${p.id === state.paymentPartyId ? 'selected' : ''}>${esc(p.name)} (${esc(p.type)})</option>`).join('')}</select></div>
      <div class="field"><label>Outstanding invoices (choose one or more)</label><select name="invoiceId" multiple size="4"></select></div>
      <div class="field"><label>Amount</label><input name="amount" type="number" min="0.01" step="0.01" required></div>
      <div class="field"><label>Method</label><select name="method"><option value="cash">Cash</option><option value="bank">Bank</option></select></div>
      <div class="field"><label>Cash / bank account</label><select name="accountId">${accountOptions('cash')}</select></div>
      <div class="field"><label>Reference</label><input name="reference"></div></div><div class="actions"><button class="primary">Record payment</button></div></form></section>
      <section class="panel"><h2>Payments</h2>${paymentsList.length ? `<div class="table-wrap"><table><thead><tr><th>Date</th><th>Type</th><th>Party</th><th>Amount</th><th>Unallocated advance</th><th>Method</th><th>Reference</th><th>Status</th>${state.user.role === 'Admin' ? '<th>Action</th>' : ''}</tr></thead><tbody>${paymentsList.map(p => `<tr><td>${esc(p.date)}</td><td>${esc(p.direction)}</td><td>${esc(p.partyName)}</td><td>${money(p.amount)}</td><td>${money(p.unallocatedAmount)}</td><td>${esc(p.method)}</td><td>${esc(p.reference)}</td><td>${p.reversedAt ? 'Reversed' : 'Posted'}</td>${state.user.role === 'Admin' ? `<td>${p.reversedAt ? '' : `<button class="secondary reverse-payment" data-id="${esc(p.id)}">Reverse</button>`}</td>` : ''}</tr>`).join('')}</tbody></table></div>` : '<div class="empty">No records yet</div>'}</section>`);
    const form = document.querySelector('#payment-form');
    delete state.paymentPartyId;
    const updateAccounts = () => {
      const select = form.elements.accountId, previous = select.value;
      select.innerHTML = accountOptions(form.elements.method.value);
      if ([...select.options].some(option => option.value === previous)) select.value = previous;
    };
    form.elements.method.addEventListener('change', updateAccounts);
    const updateInvoices = () => {
      const direction = form.elements.direction.value, partyId = form.elements.partyId.value;
      const pool = direction === 'receipt' ? sales : purchases;
      form.elements.invoiceId.innerHTML = pool.filter(i => (i.partyId === partyId || i.ledgerPartyId === partyId) && i.remaining > 0 && !i.voidedAt).map(i => `<option value="${esc(i.id)}" data-remaining="${esc(i.remaining)}">${esc(i.invoiceNumber)} · due ${money(i.remaining)}</option>`).join('');
    };
    form.elements.direction.addEventListener('change', updateInvoices); form.elements.partyId.addEventListener('change', updateInvoices); updateInvoices();
    form.addEventListener('submit', async e => {
      e.preventDefault(); const values = Object.fromEntries(new FormData(form));
      const requested = Number(values.amount);
      let remaining = requested;
      const allocations = [...form.elements.invoiceId.selectedOptions].map(option => {
        const allocation = Math.min(remaining, Number(option.dataset.remaining));
        remaining = Math.round((remaining - allocation + Number.EPSILON) * 100) / 100;
        return { invoiceId: option.value, amount: allocation };
      }).filter(allocation => allocation.amount > 0);
      if (remaining > 0 && !confirm(`${money(remaining)} will be recorded as an unallocated ${values.direction === 'receipt' ? 'customer' : 'supplier'} advance. Continue?`)) return;
      const submit = form.querySelector('[type=submit]');
      const idempotencyKey = form.dataset.idempotencyKey || (form.dataset.idempotencyKey = requestId());
      submit.disabled = true;
      try { await request('/api/payments', { method: 'POST', headers: { 'Idempotency-Key': idempotencyKey }, body: JSON.stringify({ ...values, allocations }) }); delete form.dataset.idempotencyKey; state.page = 'payments'; render(); }
      catch (error) { fail(error.message); }
      finally { if (submit.isConnected) submit.disabled = false; }
    });
    document.querySelectorAll('.reverse-payment').forEach(button => button.addEventListener('click', async () => {
      const reason = prompt('Reason for reversing this payment:');
      if (!reason) return;
      try { await request(`/api/payments/${button.dataset.id}/reverse`, { method: 'POST', body: JSON.stringify({ reason }) }); render(); }
      catch (error) { fail(error.message); }
    }));
  }
  async function journal() {
    const [rows, parties] = await Promise.all([
      getData('/api/journal'),
      state.user.role === 'Admin' ? getData('/api/parties') : Promise.resolve([])
    ]);
    const targetOptions = parties.filter(party => party.permanent === true && party.status !== 'inactive' &&
      ['customer', 'both'].includes(party.type))
      .map(party => `<option value="${esc(party.id)}">${esc(party.name)}</option>`).join('');
    shell(`<section class="panel"><h2>Active follow-up and ledger workflow</h2>${rows.length ? `<div class="table-wrap"><table><thead><tr><th>Invoice</th><th>Customer</th><th>Due</th><th>Outstanding</th><th>Type</th><th>Ledger account</th><th>Action</th></tr></thead><tbody>${rows.map(r => `<tr><td>${esc(r.invoice?.invoiceNumber)}</td><td>${esc(r.party?.name)}</td><td>${esc(r.dueAt)}</td><td>${money(r.invoice?.remaining)}</td><td>${esc(r.customerType)}</td><td>${esc(r.linkedParty?.name || (r.customerType === 'permanent' ? r.party?.name : 'Not linked'))}</td><td>${state.user.role !== 'Admin' ? 'Follow-up' : r.customerType === 'temporary' && !r.linkedPartyId
      ? `<select class="journal-target" data-id="${esc(r.id)}"><option value="">Link permanent customer account</option>${targetOptions}</select> <button class="secondary link-journal" data-id="${esc(r.id)}">Link account</button>`
      : `<button class="secondary post" data-id="${esc(r.id)}">Post to ledger</button>`}</td></tr>`).join('')}</tbody></table></div>` : '<div class="empty">No active follow-ups</div>'}</section>`);
    app.querySelectorAll('.link-journal').forEach(button => button.addEventListener('click', async () => {
      const target = app.querySelector(`.journal-target[data-id="${CSS.escape(button.dataset.id)}"]`);
      if (!target?.value) return fail('Select a permanent customer account first.');
      try {
        await request(`/api/journal/${button.dataset.id}/link`, {
          method: 'POST', body: JSON.stringify({ partyId: target.value })
        });
        render();
      } catch (error) { fail(error.message); }
    }));
    app.querySelectorAll('.post').forEach(button => button.addEventListener('click', async () => {
      if (!confirm('Post this workflow entry to the selected ledger? Any remaining balance will transfer without duplicating sales.')) return;
      try { await request(`/api/journal/${button.dataset.id}/post`, { method: 'POST', body: '{}' }); render(); } catch (error) { fail(error.message); }
    }));
  }
  async function returnsPage() {
    const [sales, purchases, entries, financialAccounts, exchangeRecords] = await Promise.all([
      getData('/api/sales'), getData('/api/purchases'), getData('/api/returns'),
      getData('/api/financial-accounts'), getData('/api/exchanges')
    ]);
    const accountOptions = type => financialAccounts.filter(account => account.type === type && account.active)
      .map(account => `<option value="${esc(account.id)}">${esc(account.name)} · ${money(account.balance)}</option>`).join('');
    shell(`<section class="panel"><form id="return-form">
      <div class="fields three"><div class="field"><label>Return type</label><select name="kind"><option value="sales-return">Customer sales return</option><option value="purchase-return">Supplier purchase return</option></select></div>
      <div class="field"><label>Original invoice</label><select name="invoiceId" required></select></div><div class="field"><label>Adjustment</label><select name="disposition"><option value="credit">Account credit</option><option value="refund">Cash/bank refund</option></select></div>
      <div class="field"><label>Item</label><select name="itemName" required></select></div><div class="field"><label>Return quantity</label><input name="quantity" type="number" min="0.01" step="0.01" required></div>
      <div class="field"><label>Reason</label><input name="reason" maxlength="500" required></div><div class="field"><label>Refund method</label><select name="method"><option value="cash">Cash</option><option value="bank">Bank</option></select></div>
      <div class="field"><label>Refund account</label><select name="accountId">${accountOptions('cash')}</select></div></div>
      <div class="actions"><button class="primary">Record return</button></div></form></section>
      <section class="panel"><h2>Exchange items</h2><p class="sub">Returned-item credit and replacement sale post together to the customer ledger. Excess credit remains as a customer advance; this workflow does not pay cash.</p><form id="exchange-form">
        <div class="fields three"><div class="field"><label>Original sales invoice</label><select name="invoiceId" required>${sales.filter(invoice => !invoice.voidedAt).map(invoice => `<option value="${esc(invoice.id)}">${esc(invoice.invoiceNumber)} · ${esc(invoice.partyName)}</option>`).join('')}</select></div>
        <div class="field"><label>Returned item</label><select name="returnItem" required></select></div><div class="field"><label>Return quantity</label><input name="returnQuantity" type="number" min="0.01" step="0.01" required></div>
        <div class="field"><label>Replacement discount</label><input name="replacementDiscount" type="number" min="0" step="0.01" value="0"></div>
        <div class="field"><label>Reason</label><input name="reason" maxlength="500" required></div></div>
        <div id="exchange-items"><div class="item-row"><input name="replacementName" placeholder="Replacement item" required><input name="replacementQuantity" type="number" min="0.01" step="0.01" value="1" required><input name="replacementRate" type="number" min="0" step="0.01" placeholder="Price" required><button type="button" class="secondary remove-exchange-item">×</button></div></div>
        <div class="actions"><button type="button" class="secondary" id="add-exchange-item">Add replacement item</button><button class="primary">Complete exchange</button></div></form></section>
      <section class="panel"><h2>Return history</h2>${entries.length ? `<div class="table-wrap"><table><thead><tr><th>Date</th><th>Type</th><th>Invoice</th><th>Party</th><th>Total</th><th>Adjustment</th><th>Reason</th>${state.user.role === 'Admin' ? '<th>Action</th>' : ''}</tr></thead><tbody>${entries.map(r => `<tr><td>${esc(r.date)}</td><td>${esc(r.kind)}</td><td>${esc(r.invoiceNumber)}</td><td>${esc(r.partyName)}</td><td>${money(r.total)}</td><td>${esc(r.disposition)}</td><td>${esc(r.reason)}</td>${state.user.role === 'Admin' ? `<td>${r.reversedAt ? 'Reversed' : r.exchangeId ? 'Managed with exchange' : `<button class="secondary reverse-return" data-id="${esc(r.id)}">Reverse</button>`}</td>` : ''}</tr>`).join('')}</tbody></table></div>` : '<div class="empty">No records yet</div>'}</section>
      <section class="panel"><h2>Exchange history</h2>${exchangeRecords.length ? `<div class="table-wrap"><table><thead><tr><th>Date</th><th>Original invoice</th><th>Replacement invoice</th><th>Party</th><th>Return credit</th><th>Replacement total</th><th>Net difference</th><th>Reason</th>${state.user.role === 'Admin' ? '<th>Action</th>' : ''}</tr></thead><tbody>${exchangeRecords.map(exchange => `<tr><td>${esc(exchange.date)}</td><td>${esc(sales.find(invoice => invoice.id === exchange.originalInvoiceId)?.invoiceNumber || exchange.originalInvoiceId)}</td><td>${esc(sales.find(invoice => invoice.id === exchange.replacementInvoiceId)?.invoiceNumber || exchange.replacementInvoiceId)}</td><td>${esc(exchange.partyName)}</td><td>${money(exchange.returnTotal)}</td><td>${money(exchange.replacementTotal)}</td><td>${money(exchange.difference)}</td><td>${esc(exchange.reason)}</td>${state.user.role === 'Admin' ? `<td>${exchange.reversedAt ? 'Reversed' : `<button class="secondary reverse-exchange" data-id="${esc(exchange.id)}">Reverse exchange</button>`}</td>` : ''}</tr>`).join('')}</tbody></table></div>` : '<div class="empty">No exchanges yet</div>'}</section>`);
    const form = document.querySelector('#return-form');
    const invoiceSelect = form.elements.invoiceId, itemSelect = form.elements.itemName;
    const updateAccounts = () => {
      const select = form.elements.accountId, previous = select.value;
      select.innerHTML = accountOptions(form.elements.method.value);
      if ([...select.options].some(option => option.value === previous)) select.value = previous;
    };
    form.elements.method.addEventListener('change', updateAccounts);
    const updateInvoices = () => {
      const pool = form.elements.kind.value === 'sales-return' ? sales : purchases;
      invoiceSelect.innerHTML = pool.filter(invoice => !invoice.voidedAt).map(invoice => `<option value="${esc(invoice.id)}">${esc(invoice.invoiceNumber)} · ${esc(invoice.partyName)}</option>`).join('');
      updateItems();
    };
    const updateItems = () => {
      const pool = form.elements.kind.value === 'sales-return' ? sales : purchases;
      const invoice = pool.find(item => item.id === invoiceSelect.value);
      itemSelect.innerHTML = (invoice?.items || []).map(item => `<option value="${esc(item.name)}" data-rate="${esc(item.rate)}">${esc(item.name)} · ${money(item.rate)}</option>`).join('');
    };
    form.elements.kind.addEventListener('change', updateInvoices);
    invoiceSelect.addEventListener('change', updateItems); updateInvoices();
    const exchangeForm = document.querySelector('#exchange-form');
    const updateExchangeItems = () => {
      const invoice = sales.find(item => item.id === exchangeForm.elements.invoiceId.value);
      exchangeForm.elements.returnItem.innerHTML = (invoice?.items || [])
        .map((item, index) => `<option value="${esc(item.name)}" data-rate="${esc(item.rate)}" data-index="${index}">${esc(item.name)} · ${money(item.rate)}</option>`).join('');
    };
    exchangeForm.elements.invoiceId.addEventListener('change', updateExchangeItems);
    updateExchangeItems();
    const exchangeItems = document.querySelector('#exchange-items');
    document.querySelector('#add-exchange-item').addEventListener('click', () => {
      exchangeItems.insertAdjacentHTML('beforeend', '<div class="item-row"><input name="replacementName" placeholder="Replacement item" required><input name="replacementQuantity" type="number" min="0.01" step="0.01" value="1" required><input name="replacementRate" type="number" min="0" step="0.01" placeholder="Price" required><button type="button" class="secondary remove-exchange-item">×</button></div>');
    });
    exchangeItems.addEventListener('click', event => {
      if (event.target.closest('.remove-exchange-item') && exchangeItems.children.length > 1) {
        event.target.closest('.item-row').remove();
      }
    });
    exchangeForm.addEventListener('submit', async event => {
      event.preventDefault();
      const values = Object.fromEntries(new FormData(exchangeForm));
      const returnOption = exchangeForm.elements.returnItem.selectedOptions[0];
      if (!returnOption) return fail('Select an item from the original invoice.');
      const replacementItems = [...exchangeItems.querySelectorAll('.item-row')].map(row => ({
        name: row.querySelector('[name=replacementName]').value,
        quantity: row.querySelector('[name=replacementQuantity]').value,
        rate: row.querySelector('[name=replacementRate]').value
      }));
      const body = {
        invoiceId: values.invoiceId, reason: values.reason,
        replacementDiscount: values.replacementDiscount,
        returnItems: [{ name: values.returnItem, quantity: values.returnQuantity, rate: returnOption.dataset.rate }],
        replacementItems
      };
      const submit = exchangeForm.querySelector('[type=submit]');
      const idempotencyKey = exchangeForm.dataset.idempotencyKey || (exchangeForm.dataset.idempotencyKey = requestId());
      submit.disabled = true;
      try {
        const result = await request('/api/exchanges', {
          method: 'POST', headers: { 'Idempotency-Key': idempotencyKey }, body: JSON.stringify(body)
        });
        delete exchangeForm.dataset.idempotencyKey;
        notify(`Exchange saved · ledger difference ${money(result.difference)}`);
        render();
      } catch (error) { fail(error.message); }
      finally { if (submit.isConnected) submit.disabled = false; }
    });
    form.addEventListener('submit', async e => {
      e.preventDefault();
      const values = Object.fromEntries(new FormData(form));
      const rate = itemSelect.selectedOptions[0]?.dataset.rate;
      const submit = form.querySelector('[type=submit]');
      const idempotencyKey = form.dataset.idempotencyKey || (form.dataset.idempotencyKey = requestId());
      submit.disabled = true;
      try {
        await request('/api/returns', {
          method: 'POST', headers: { 'Idempotency-Key': idempotencyKey },
          body: JSON.stringify({ ...values, items: [{ name: values.itemName, quantity: values.quantity, rate }] })
        });
        delete form.dataset.idempotencyKey;
        render();
      } catch (error) { fail(error.message); }
      finally { if (submit.isConnected) submit.disabled = false; }
    });
    document.querySelectorAll('.reverse-return').forEach(button => button.addEventListener('click', async () => {
      const reason = prompt('Reason for reversing this return:');
      if (!reason) return;
      try { await request(`/api/returns/${button.dataset.id}/reverse`, { method: 'POST', body: JSON.stringify({ reason }) }); render(); }
      catch (error) { fail(error.message); }
    }));
    document.querySelectorAll('.reverse-exchange').forEach(button => button.addEventListener('click', async () => {
      const reason = prompt('Reason for reversing this exchange? The replacement invoice must not have payments or returns.');
      if (!reason) return;
      try { await request(`/api/exchanges/${button.dataset.id}/reverse`, { method: 'POST', body: JSON.stringify({ reason }) }); render(); }
      catch (error) { fail(error.message); }
    }));
  }
  async function reports() {
    shell(`<section class="panel"><div class="fields"><div class="field"><label>Report</label><select id="report-type"><option value="sales">Sales</option><option value="purchases">Purchases</option><option value="receivables">Receivables</option><option value="payables">Payables</option><option value="payments">Payments</option><option value="returns">Returns / refunds</option><option value="exchanges">Exchanges</option><option value="expenses">Expenses</option><option value="payroll">Payroll</option><option value="cashbook">Cash Book</option><option value="bankbook">Bank Book</option><option value="history">Transaction History</option><option value="journal">Digital Journal</option><option value="trial-balance">Trial Balance</option><option value="profit-loss">Profit &amp; Loss</option><option value="balance-sheet">Balance Sheet</option></select></div><div class="field"><label>From</label><input id="from" type="date"></div><div class="field"><label>To</label><input id="to" type="date"></div></div><div class="actions"><button class="primary" id="load">Run report</button></div><div id="report"></div></section>`);
    document.querySelector('#load').addEventListener('click', async () => {
      try {
        const query = new URLSearchParams({ from: document.querySelector('#from').value, to: document.querySelector('#to').value });
        const reportType = document.querySelector('#report-type');
        const [result, company] = await Promise.all([
          getData(`/api/reports/${reportType.value}?${query}`),
          getData('/api/company-profile')
        ]);
        const area = document.querySelector('#report');
        const rows = Array.isArray(result) ? result : Array.isArray(result.rows) ? result.rows : [result];
        const labels = rows.length ? Object.keys(rows[0]) : [];
        const from = document.querySelector('#from').value;
        const to = document.querySelector('#to').value;
        const dateRange = from && to ? `${from} to ${to}` : from ? `From ${from}` : to ? `Through ${to}` : 'All dates';
        const reportHeading = `<header class="report-heading"><h2>${esc(company.companyName)}</h2><h3>${esc(reportType.selectedOptions[0].textContent)}</h3><p>${esc(dateRange)}</p></header>`;
        area.innerHTML = rows.length ? `${reportHeading}<div class="actions"><button class="secondary" id="csv">Download CSV</button><button class="secondary" id="excel">Download Excel XML</button><button class="secondary" id="print">Print / Save PDF</button></div>${!Array.isArray(result) && result.balanced !== undefined ? `<p class="notice">${result.balanced ? 'Balanced' : 'OUT OF BALANCE'}${result.debit !== undefined ? ` · Debits ${money(result.debit)} · Credits ${money(result.credit)}` : ''}</p>` : ''}${table(rows, labels, labels)}` : '<div class="empty">No records in this range</div>';
        if (rows.length) {
          document.querySelector('#csv').addEventListener('click', () => {
            const reportName = document.querySelector('#report-type').value;
            const filename = `${reportName}-${document.querySelector('#from').value || 'all'}-${document.querySelector('#to').value || 'all'}`;
            downloadCsv(`${filename}.csv`, rows);
          });
          document.querySelector('#excel').addEventListener('click', () => {
            const filename = `${document.querySelector('#report-type').value}-${document.querySelector('#from').value || 'all'}-${document.querySelector('#to').value || 'all'}.xml`;
            downloadExcelXml(filename, rows, labels);
          });
          document.querySelector('#print').addEventListener('click', () => window.print());
        }
      } catch (error) { fail(error.message); }
    });
  }
  async function notifications() {
    shell(`<section class="panel"><h2>Notifications</h2><form id="notification-filter" class="fields">
      <div class="field"><label>Search message, type or ID</label><input name="q" maxlength="100"></div>
      <div class="field"><label>Type</label><input name="type" maxlength="80"></div>
      <div class="field"><label>Status</label><select name="status"><option value="">All</option><option value="true">Unread</option><option value="false">Read</option></select></div>
      <div class="field"><label>From</label><input name="from" type="date"></div>
      <div class="field"><label>To</label><input name="to" type="date"></div>
      <button class="primary">Filter notifications</button></form><div id="notification-results"></div></section>`);
    const form = document.querySelector('#notification-filter');
    const load = async () => {
      const query = new URLSearchParams();
      for (const [key, value] of new FormData(form)) {
        if (key === 'status' && value) query.set('unread', String(value));
        else if (String(value).trim()) query.set(key, String(value).trim());
      }
      const rows = await getData(`/api/notifications${query.size ? `?${query}` : ''}`);
      const results = document.querySelector('#notification-results');
      results.innerHTML = rows.length
        ? `<p>${rows.length} matching notification${rows.length === 1 ? '' : 's'}</p><div class="table-wrap"><table><thead><tr><th>Created</th><th>Type</th><th>Notification</th><th>Status</th><th>Action</th></tr></thead><tbody>${rows.map(row => `<tr><td>${esc(row.createdAt)}</td><td>${esc(row.type)}</td><td>${esc(row.message)}</td><td>${row.read ? 'Read' : 'Unread'}</td><td>${row.read ? '' : `<button class="secondary mark-read" data-id="${esc(row.id)}">Mark read</button>`}</td></tr>`).join('')}</tbody></table></div>`
        : '<div class="empty">No notifications match these filters</div>';
      results.querySelectorAll('.mark-read').forEach(button => button.addEventListener('click', async () => {
        try {
          await request(`/api/notifications/${button.dataset.id}/read`, { method: 'POST', body: '{}' });
          await load();
        } catch (error) { fail(error.message); }
      }));
    };
    form.addEventListener('submit', async event => {
      event.preventDefault();
      try { await load(); } catch (error) { fail(error.message); }
    });
    try { await load(); } catch (error) { fail(error.message); }
  }
  async function expenses() {
    const [categories, entries, financialAccounts] = await Promise.all([
      getData('/api/expense-categories'), getData('/api/expenses'), getData('/api/financial-accounts')
    ]);
    const accountsFor = method => financialAccounts.filter(account => account.type === method && account.active)
      .map(account => `<option value="${esc(account.id)}">${esc(account.name)} · ${money(account.balance)}</option>`).join('');
    shell(`<section class="panel"><h2>Record expense</h2><form id="expense-form" class="fields">
      <div class="field"><label>Category</label><select name="categoryId" required>${categories.map(category => `<option value="${esc(category.id)}">${esc(category.name)}</option>`).join('')}</select></div>
      <div class="field"><label>Description</label><input name="description" maxlength="500" required></div>
      <div class="field"><label>Amount</label><input name="amount" type="number" min="0.01" step="0.01" required></div>
      <div class="field"><label>Date</label><input name="date" type="date" value="${new Date().toISOString().slice(0, 10)}" required></div>
      <div class="field"><label>Payment method</label><select name="method"><option value="cash">Cash</option><option value="bank">Bank</option></select></div>
      <div class="field"><label>Cash / bank account</label><select name="accountId">${accountsFor('cash')}</select></div>
      <div class="field"><label>Reference</label><input name="reference" maxlength="120"></div>
      <button class="primary">Save expense</button></form></section>
      ${state.user.role === 'Admin' ? `<section class="panel"><h2>Add expense category</h2><form id="expense-category-form" class="fields"><div class="field"><label>Category name</label><input name="name" maxlength="100" required></div><button class="secondary">Add category</button></form></section>` : ''}
      <section class="panel"><h2>Expense history</h2>${entries.length ? `<div class="table-wrap"><table><thead><tr><th>Date</th><th>Category</th><th>Description</th><th>Amount</th><th>Account</th><th>Status</th>${state.user.role === 'Admin' ? '<th>Action</th>' : ''}</tr></thead><tbody>${entries.map(entry => `<tr><td>${esc(entry.date)}</td><td>${esc(entry.categoryName)}</td><td>${esc(entry.description)}</td><td>${money(entry.amount)}</td><td>${esc(financialAccounts.find(account => account.id === entry.accountId)?.name || entry.method)}</td><td>${entry.reversedAt ? 'Reversed' : 'Posted'}</td>${state.user.role === 'Admin' ? `<td>${entry.reversedAt ? '' : `<button class="secondary reverse-expense" data-id="${esc(entry.id)}">Reverse</button>`}</td>` : ''}</tr>`).join('')}</tbody></table></div>` : '<div class="empty">No expenses recorded</div>'}</section>`);
    const form = document.querySelector('#expense-form');
    const updateAccounts = () => {
      const select = form.elements.accountId, previous = select.value;
      select.innerHTML = accountsFor(form.elements.method.value);
      if ([...select.options].some(option => option.value === previous)) select.value = previous;
    };
    form.elements.method.addEventListener('change', updateAccounts);
    form.addEventListener('submit', async event => {
      event.preventDefault();
      const idempotencyKey = form.dataset.idempotencyKey || (form.dataset.idempotencyKey = requestId());
      try {
        await request('/api/expenses', { method: 'POST', headers: { 'Idempotency-Key': idempotencyKey }, body: JSON.stringify(Object.fromEntries(new FormData(form))) });
        await render();
        notify('Expense saved');
      } catch (error) { fail(error.message); }
    });
    document.querySelector('#expense-category-form')?.addEventListener('submit', async event => {
      event.preventDefault();
      try { await request('/api/expense-categories', { method: 'POST', body: JSON.stringify(Object.fromEntries(new FormData(event.currentTarget))) }); render(); }
      catch (error) { fail(error.message); }
    });
    document.querySelectorAll('.reverse-expense').forEach(button => button.addEventListener('click', async () => {
      const reason = prompt('Reason for reversing this expense:');
      if (!reason) return;
      try { await request(`/api/expenses/${encodeURIComponent(button.dataset.id)}/reverse`, { method: 'POST', body: JSON.stringify({ reason }) }); render(); }
      catch (error) { fail(error.message); }
    }));
  }
  async function employees() {
    const [employeeRecords, payrollRecords, financialAccounts] = await Promise.all([
      getData('/api/employees'), getData('/api/payroll'), getData('/api/financial-accounts')
    ]);
    const accountsFor = method => financialAccounts.filter(account => account.type === method && account.active)
      .map(account => `<option value="${esc(account.id)}">${esc(account.name)} · ${money(account.balance)}</option>`).join('');
    shell(`${state.user.role === 'Admin' ? `<section class="panel"><h2>Add employee record</h2><form id="employee-form" class="fields">
      <div class="field"><label>Name</label><input name="name" maxlength="160" required></div>
      <div class="field"><label>Employee number</label><input name="employeeNumber" maxlength="40"></div>
      <div class="field"><label>Role / position</label><input name="role" maxlength="100"></div>
      <div class="field"><label>Monthly salary</label><input name="monthlySalary" type="number" min="0" step="0.01" value="0"></div>
      <button class="primary">Save employee</button></form></section>` : ''}
      <section class="panel"><h2>Employees</h2>${employeeRecords.length ? `<div class="table-wrap"><table><thead><tr><th>Name</th><th>Employee number</th><th>Role</th><th>Monthly salary</th><th>Active</th>${state.user.role === 'Admin' ? '<th>Action</th>' : ''}</tr></thead><tbody>${employeeRecords.map(employee => `<tr><td>${esc(employee.name)}</td><td>${esc(employee.employeeNumber)}</td><td>${esc(employee.role)}</td><td>${money(employee.monthlySalary)}</td><td>${employee.active ? 'Yes' : 'No'}</td>${state.user.role === 'Admin' ? `<td><button class="secondary toggle-employee" data-id="${esc(employee.id)}" data-active="${employee.active}">${employee.active ? 'Deactivate' : 'Activate'}</button></td>` : ''}</tr>`).join('')}</tbody></table></div>` : '<div class="empty">No employee records</div>'}</section>
      <section class="panel"><h2>Salary payments and advances</h2><form id="payroll-form" class="fields">
      <div class="field"><label>Employee</label><select name="employeeId" required>${employeeRecords.filter(employee => employee.active).map(employee => `<option value="${esc(employee.id)}">${esc(employee.name)} · ${money(employee.monthlySalary)}</option>`).join('')}</select></div>
      <div class="field"><label>Transaction</label><select name="kind"><option value="salary-payment">Salary payment</option><option value="salary-advance">Salary advance</option></select></div>
      <div class="field"><label>Gross salary / advance</label><input name="amount" type="number" min="0.01" step="0.01" required></div>
      <div class="field"><label>Advance deduction</label><input name="advanceDeduction" type="number" min="0" step="0.01" value="0"></div>
      <div class="field"><label>Pay period</label><input name="period" maxlength="30" placeholder="YYYY-MM"></div>
      <div class="field"><label>Date</label><input name="date" type="date" value="${new Date().toISOString().slice(0, 10)}" required></div>
      <div class="field"><label>Payment method</label><select name="method"><option value="cash">Cash</option><option value="bank">Bank</option></select></div>
      <div class="field"><label>Cash / bank account</label><select name="accountId">${accountsFor('cash')}</select></div>
      <div class="field"><label>Reference</label><input name="reference" maxlength="120"></div><button class="primary">Save payroll transaction</button></form></section>
      <section class="panel"><h2>Payroll history</h2>${payrollRecords.length ? `<div class="table-wrap"><table><thead><tr><th>Date</th><th>Employee</th><th>Type</th><th>Gross / advance</th><th>Advance deducted</th><th>Paid</th><th>Status</th>${state.user.role === 'Admin' ? '<th>Action</th>' : ''}</tr></thead><tbody>${payrollRecords.map(record => `<tr><td>${esc(record.date)}</td><td>${esc(record.employeeName)}</td><td>${esc(record.kind)}</td><td>${money(record.amount)}</td><td>${money(record.advanceDeduction)}</td><td>${money(record.netPaid)}</td><td>${record.reversedAt ? 'Reversed' : 'Posted'}</td>${state.user.role === 'Admin' ? `<td>${record.reversedAt ? '' : `<button class="secondary reverse-payroll" data-id="${esc(record.id)}">Reverse</button>`}</td>` : ''}</tr>`).join('')}</tbody></table></div>` : '<div class="empty">No payroll transactions</div>'}</section>`);
    document.querySelector('#employee-form')?.addEventListener('submit', async event => {
      event.preventDefault();
      try { await request('/api/employees', { method: 'POST', body: JSON.stringify(Object.fromEntries(new FormData(event.currentTarget))) }); render(); }
      catch (error) { fail(error.message); }
    });
    document.querySelectorAll('.toggle-employee').forEach(button => button.addEventListener('click', async () => {
      const employee = employeeRecords.find(item => item.id === button.dataset.id);
      try {
        await request(`/api/employees/${encodeURIComponent(employee.id)}`, {
          method: 'PUT', body: JSON.stringify({ ...employee, active: button.dataset.active !== 'true' })
        });
        render();
      } catch (error) { fail(error.message); }
    }));
    const payrollForm = document.querySelector('#payroll-form');
    const updatePayrollAccounts = () => {
      const select = payrollForm.elements.accountId, previous = select.value;
      select.innerHTML = accountsFor(payrollForm.elements.method.value);
      if ([...select.options].some(option => option.value === previous)) select.value = previous;
    };
    payrollForm.elements.method.addEventListener('change', updatePayrollAccounts);
    payrollForm.addEventListener('submit', async event => {
      event.preventDefault();
      const idempotencyKey = payrollForm.dataset.idempotencyKey || (payrollForm.dataset.idempotencyKey = requestId());
      try {
        await request('/api/payroll', { method: 'POST', headers: { 'Idempotency-Key': idempotencyKey }, body: JSON.stringify(Object.fromEntries(new FormData(payrollForm))) });
        render();
      } catch (error) { fail(error.message); }
    });
    document.querySelectorAll('.reverse-payroll').forEach(button => button.addEventListener('click', async () => {
      const reason = prompt('Reason for reversing this payroll transaction:');
      if (!reason) return;
      try { await request(`/api/payroll/${encodeURIComponent(button.dataset.id)}/reverse`, { method: 'POST', body: JSON.stringify({ reason }) }); render(); }
      catch (error) { fail(error.message); }
    }));
  }
  async function settings() {
    const [value, printerInfo] = await Promise.all([
      getData('/api/settings'),
      state.user.role === 'Admin' ? getData('/api/printers') : Promise.resolve({ available: false, printers: [] })
    ]);
    const savedPrinterOption = value.printerName && !printerInfo.printers.includes(value.printerName)
      ? `<option value="${esc(value.printerName)}" selected>${esc(value.printerName)} (not detected)</option>` : '';
    const printerSetting = state.user.role === 'Admin' ? `<div class="field"><label>Windows host printer</label><select name="printerName"><option value="">Not configured</option>${savedPrinterOption}${printerInfo.printers.map(printer => `<option value="${esc(printer)}" ${value.printerName === printer ? 'selected' : ''}>${esc(printer)}</option>`).join('')}</select><small>${printerInfo.available ? 'Printing is handled by this Windows host.' : 'Host USB printer selection is available when running on Windows.'}</small></div>` : '';
    let companyLogo = value.companyLogo || '';
    const logoSetting = state.user.role === 'Admin' ? `<div class="field"><label>Company logo (PNG, JPEG, or WebP; max 500 KB)</label><input id="company-logo-file" type="file" accept="image/png,image/jpeg,image/webp"><img id="company-logo-preview" alt="Company logo preview" src="${esc(companyLogo)}" style="max-width:180px;max-height:100px;${companyLogo ? '' : 'display:none'}"><button class="secondary" type="button" id="company-logo-clear">Clear logo</button></div>` : '';
    shell(`<section class="panel"><form id="settings-form" class="fields"><div class="field"><label>Company name</label><input name="companyName" value="${esc(value.companyName)}"></div><div class="field"><label>Sales invoice prefix</label><input name="salesInvoicePrefix" value="${esc(value.salesInvoicePrefix || 'SAL')}" minlength="2" maxlength="8" pattern="[A-Za-z0-9]{2,8}" required></div><div class="field"><label>Purchase invoice prefix</label><input name="purchaseInvoicePrefix" value="${esc(value.purchaseInvoicePrefix || 'PUR')}" minlength="2" maxlength="8" pattern="[A-Za-z0-9]{2,8}" required></div><div class="field"><label>Automatic ledger posting</label><select name="autoLedgerPosting"><option value="true" ${value.autoLedgerPosting ? 'selected' : ''}>On</option><option value="false" ${!value.autoLedgerPosting ? 'selected' : ''}>Off</option></select></div><div class="field"><label>Posting delay (hours)</label><input name="postingDelayHours" type="number" min="1" max="720" step="1" value="${esc(value.postingDelayHours || 24)}"></div><div class="field"><label>Automatic backup interval (hours)</label><input name="backupIntervalHours" type="number" min="1" max="720" step="1" value="${esc(value.backupIntervalHours || 24)}"></div><div class="field"><label>Backup retention (copies)</label><input name="backupRetentionCount" type="number" min="1" max="365" step="1" value="${esc(value.backupRetentionCount || 30)}"></div>${printerSetting}${logoSetting}<button class="primary">Save settings</button>${state.user.role === 'Admin' ? '<button class="secondary" type="button" id="printer-test">Test selected printer</button>' : ''}</form><p class="sub">Last automatic backup: ${esc(value.lastAutomaticBackupAt || 'Not yet created')}</p><p class="sub">Prefix changes apply to new invoices only; existing invoice numbers are retained.</p></section>
      <section class="panel"><h2>Local data backup</h2><p class="sub">Backups are stored outside public web assets in the host data directory.</p><div class="actions"><button class="primary" id="backup-create">Create backup</button><button class="secondary" id="backup-list">Show backups</button></div><div id="backup-listing"></div></section>`);
    document.querySelector('#settings-form').addEventListener('submit', async e => {
      e.preventDefault(); const v = Object.fromEntries(new FormData(e.currentTarget)); v.autoLedgerPosting = v.autoLedgerPosting === 'true'; v.companyLogo = companyLogo;
      try { await request('/api/settings', { method: 'PUT', body: JSON.stringify(v) }); notify('Settings saved'); } catch (error) { fail(error.message); }
    });
    document.querySelector('#company-logo-file')?.addEventListener('change', event => {
      const file = event.currentTarget.files[0];
      if (!file) return;
      if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || file.size > 512 * 1024) {
        event.currentTarget.value = '';
        return fail('Choose a PNG, JPEG, or WebP image smaller than 500 KB.');
      }
      const reader = new FileReader();
      reader.addEventListener('load', () => {
        companyLogo = String(reader.result);
        const preview = document.querySelector('#company-logo-preview');
        preview.src = companyLogo;
        preview.style.display = 'block';
      });
      reader.addEventListener('error', () => fail('The logo file could not be read.'));
      reader.readAsDataURL(file);
    });
    document.querySelector('#company-logo-clear')?.addEventListener('click', () => {
      companyLogo = '';
      const preview = document.querySelector('#company-logo-preview');
      preview.removeAttribute('src');
      preview.style.display = 'none';
      document.querySelector('#company-logo-file').value = '';
    });
    document.querySelector('#printer-test')?.addEventListener('click', async () => {
      const printerName = document.querySelector('#settings-form').elements.printerName?.value;
      if (!printerName) return fail('Select and save a host printer first.');
      if (!confirm('Print a synthetic test page on the selected host printer?')) return;
      try { await request('/api/printers/test', { method: 'POST', body: JSON.stringify({ printerName }) }); notify('Synthetic printer test sent.'); }
      catch (error) { fail(error.message); }
    });
    document.querySelector('#backup-create').addEventListener('click', async () => {
      try { await request('/api/backups', { method: 'POST', body: '{}' }); notify('Backup created and verified by checksum.'); } catch (error) { fail(error.message); }
    });
    document.querySelector('#backup-list').addEventListener('click', async () => {
      try {
        const backups = await getData('/api/backups');
        const listing = document.querySelector('#backup-listing');
        listing.innerHTML = backups.length ? `<div class="table-wrap"><table><thead><tr><th>Backup</th><th>Created</th><th>Size</th><th>Action</th></tr></thead><tbody>${backups.map(item => `<tr><td>${esc(item.filename)}</td><td>${esc(item.modifiedAt)}</td><td>${esc(item.size)}</td><td><button class="secondary restore" data-file="${esc(item.filename)}">Preview backup</button></td></tr>`).join('')}</tbody></table></div>` : '<div class="empty">No backups yet</div>';
        listing.querySelectorAll('.restore').forEach(button => button.addEventListener('click', async () => {
          if (!button.dataset.previewed) {
            button.disabled = true;
            try {
              const preview = await getData(`/api/backups/${encodeURIComponent(button.dataset.file)}/verify`);
              button.dataset.previewed = 'true';
              button.dataset.createdAt = preview.createdAt;
              button.dataset.collections = String(preview.collections);
              button.dataset.checksum = preview.checksum;
              button.textContent = `Restore (${preview.collections} collections)`;
              button.title = `Verified ${preview.createdAt}; checksum ${preview.checksum}`;
              notify(`Backup verified: ${preview.collections} collections, created ${preview.createdAt}. Click Restore to continue.`);
            } catch (error) { fail(error.message); }
            finally { if (button.isConnected) button.disabled = false; }
            return;
          }
          const previewDetails = `${button.dataset.collections} collections; created ${button.dataset.createdAt}; SHA-256 ${button.dataset.checksum}`;
          if (!confirm(`Restore verified backup?\n${previewDetails}\nCurrent data will be replaced.`)) return;
          button.disabled = true;
          try {
            await request(`/api/backups/${encodeURIComponent(button.dataset.file)}/restore`, { method: 'POST', body: JSON.stringify({ confirm: true }) });
            notify('Backup restored. Reloading current session.'); location.reload();
          } catch (error) { fail(error.message); }
          finally { if (button.isConnected) button.disabled = false; }
        }));
      } catch (error) { fail(error.message); }
    });
  }
  async function companyProfile() {
    const value = await getData('/api/settings');
    shell(`<section class="panel"><form id="profile-form" class="fields"><div class="field"><label>Company name</label><input name="companyName" value="${esc(value.companyName || 'MASHALLAH AUTO SPARE PARTS')}"></div><div class="field"><label>Phone</label><input name="phone" value="${esc(value.phone)}"></div><div class="field"><label>Address</label><textarea name="address">${esc(value.address)}</textarea></div><div class="field"><label>Currency</label><select name="currency"><option value="PKR" ${!value.currency || value.currency === 'PKR' ? 'selected' : ''}>PKR</option><option value="USD" ${value.currency === 'USD' ? 'selected' : ''}>USD</option></select><small>Changing currency changes display labels only; it does not convert existing balances. Set it before recording transactions.</small></div><div class="field"><label>Company logo</label>${value.companyLogo ? `<img src="${esc(value.companyLogo)}" alt="Company logo" style="max-width:180px;max-height:100px">` : '<span>Not uploaded</span>'} <button type="button" class="secondary" data-page="settings">Manage logo in Settings</button></div><button class="primary">Save profile</button></form></section>`);
    document.querySelector('#profile-form').addEventListener('submit', async e => {
      e.preventDefault(); const current = await getData('/api/settings');
      try {
        const updated = await request('/api/settings', { method: 'PUT', body: JSON.stringify({ ...current, ...Object.fromEntries(new FormData(e.currentTarget)) }) });
        currency = updated.currency || 'PKR';
        notify('Company profile saved');
        render();
      }
      catch (error) { fail(error.message); }
    });
  }
  async function history() {
    shell(`<section class="panel"><h2>Transaction history</h2><form id="history-filter" class="fields">
      <div class="field"><label>Search user, action, entity type or ID</label><input name="q" maxlength="100"></div>
      <div class="field"><label>Exact action</label><input name="action" maxlength="80" placeholder="e.g. sale.created"></div>
      <div class="field"><label>Entity type</label><input name="entityType" maxlength="80"></div>
      <div class="field"><label>From</label><input name="from" type="date"></div>
      <div class="field"><label>To</label><input name="to" type="date"></div>
      <button class="primary">Filter history</button></form><div id="history-results"></div></section>`);
    const form = document.querySelector('#history-filter');
    const load = async () => {
      const query = new URLSearchParams();
      for (const [key, value] of new FormData(form)) if (String(value).trim()) query.set(key, String(value).trim());
      const rows = await getData(`/api/history${query.size ? `?${query}` : ''}`);
      const results = document.querySelector('#history-results');
      results.innerHTML = `${rows.length ? '<div class="actions"><button class="secondary" id="history-csv">Download CSV</button><button class="secondary" id="history-excel">Download Excel XML</button></div>' : ''}<p>${rows.length} matching event${rows.length === 1 ? '' : 's'}</p>${table(rows, ['timestamp', 'username', 'action', 'entityType', 'entityId'], ['Time', 'User', 'Action', 'Type', 'ID'])}`;
      results.querySelector('#history-csv')?.addEventListener('click', () => {
        downloadCsv(
          `transaction-history-${form.elements.from.value || 'all'}-${form.elements.to.value || 'all'}.csv`,
          rows, ['timestamp', 'username', 'action', 'entityType', 'entityId', 'reason']
        );
      });
      results.querySelector('#history-excel')?.addEventListener('click', () => {
        downloadExcelXml(
          `transaction-history-${form.elements.from.value || 'all'}-${form.elements.to.value || 'all'}.xml`,
          rows, ['timestamp', 'username', 'action', 'entityType', 'entityId', 'reason']
        );
      });
    };
    form.addEventListener('submit', async event => {
      event.preventDefault();
      try { await load(); } catch (error) { fail(error.message); }
    });
    try { await load(); } catch (error) { fail(error.message); }
  }
  async function users() {
    const [usersList, permissions] = await Promise.all([getData('/api/users'), getData('/api/permissions')]);
    shell(`<section class="panel"><h2>Create user</h2><form id="user-form" class="fields">
      <div class="field"><label>Username</label><input name="username" required minlength="3"></div>
      <div class="field"><label>Initial password (12+ characters)</label><input name="password" type="password" minlength="12" required></div>
      <div class="field"><label>Role</label><select name="role"><option>Employee</option><option>Admin</option></select></div>
      <fieldset class="permissions"><legend>Employee permissions</legend>${permissions.map(permission => `<label><input type="checkbox" name="permissions" value="${esc(permission)}"> ${esc(permission)}</label>`).join('')}</fieldset>
      <button class="primary">Create user</button></form></section>
      <section class="panel"><h2>Users</h2>${usersList.length ? `<div class="table-wrap"><table><thead><tr><th>Username</th><th>Role</th><th>Active</th><th>Actions</th></tr></thead><tbody>${usersList.map(user => `<tr><td>${esc(user.username)}</td><td>${esc(user.role)}</td><td>${user.active ? 'Yes' : 'No'}</td><td><button class="secondary manage-user" data-id="${esc(user.id)}">Manage</button></td></tr>`).join('')}</tbody></table></div>` : '<div class="empty">No users</div>'}<div id="user-editor"></div></section>`);
    const permissionInputs = () => [...document.querySelectorAll('#user-form [name=permissions]:checked')].map(input => input.value);
    document.querySelector('#user-form').addEventListener('submit', async e => {
      e.preventDefault();
      const values = Object.fromEntries(new FormData(e.currentTarget));
      try {
        await request('/api/users', { method: 'POST', body: JSON.stringify({ ...values, permissions: permissionInputs() }) });
        render();
      } catch (error) { fail(error.message); }
    });
    document.querySelectorAll('.manage-user').forEach(button => button.addEventListener('click', () => {
      const user = usersList.find(item => item.id === button.dataset.id);
      document.querySelector('#user-editor').innerHTML = `<form id="user-edit" class="fields">
        <h2>${esc(user.username)} · Manage</h2><input type="hidden" name="id" value="${esc(user.id)}">
        <div class="field"><label>Username</label><input name="username" value="${esc(user.username)}" required></div>
        <div class="field"><label>Role</label><select name="role"><option ${user.role === 'Employee' ? 'selected' : ''}>Employee</option><option ${user.role === 'Admin' ? 'selected' : ''}>Admin</option></select></div>
        <div class="field"><label>Status</label><select name="active"><option value="true" ${user.active ? 'selected' : ''}>Active</option><option value="false" ${!user.active ? 'selected' : ''}>Inactive</option></select></div>
        <div class="field"><label>Reset password (leave blank to keep current)</label><input name="password" type="password" minlength="12"></div>
        <fieldset class="permissions"><legend>Permissions (Admin always has full access)</legend>${permissions.map(permission => `<label><input type="checkbox" name="permissions" value="${esc(permission)}" ${user.permissions.includes(permission) ? 'checked' : ''}> ${esc(permission)}</label>`).join('')}</fieldset>
        <button class="primary">Save user</button></form>`;
      const edit = document.querySelector('#user-edit');
      edit.addEventListener('submit', async e => {
        e.preventDefault();
        const values = Object.fromEntries(new FormData(edit));
        const permissionsSet = [...edit.querySelectorAll('[name=permissions]:checked')].map(input => input.value);
        const payload = { username: values.username, role: values.role, active: values.active === 'true', permissions: permissionsSet };
        if (values.password) payload.password = values.password;
        try { await request(`/api/users/${encodeURIComponent(values.id)}`, { method: 'PUT', body: JSON.stringify(payload) }); render(); }
        catch (error) { fail(error.message); }
      });
    }));
  }
  async function render() {
    if (!state.user) return;
    try {
      if (state.page === 'dashboard') return await renderDashboard();
      if (state.page === 'sale-new') return await invoiceForm('sales');
      if (state.page === 'purchase-new') return await invoiceForm('purchases');
      if (state.page === 'sales' || state.page === 'purchases') return await invoiceList(state.page);
      if (state.page === 'accounts') return await accounts();
      if (state.page === 'inventory') return shell('<section class="panel"><h2>Inventory / Stock</h2><p class="sub">Stock management is intentionally deferred. Sales and purchases do not create or change stock records.</p></section>');
      if (state.page === 'payments') return await payments();
      if (state.page === 'returns') return await returnsPage();
      if (state.page === 'expenses') return await expenses();
      if (state.page === 'employees') return await employees();
      if (state.page === 'journal') return await journal();
      if (state.page === 'reports') return await reports();
      if (state.page === 'settings') return await settings();
      if (state.page === 'company-profile') return await companyProfile();
      if (state.page === 'history') return await history();
      if (state.page === 'search') {
        const results = await getData(`/api/search?q=${encodeURIComponent(state.searchQuery || '')}`);
        return shell(`<section class="panel"><h2>Search results for “${esc(state.searchQuery)}”</h2>${table(results, ['type', 'label', 'detail'], ['Record type', 'Reference / party', 'Date / detail'])}</section>`);
      }
      if (state.page === 'notifications') return await notifications();
      if (state.page === 'users') return await users();
    } catch (error) {
      shell(`<section class="panel"><div class="notice error">${esc(error.message)}</div><button class="secondary" id="reload">Reload</button></section>`);
      document.querySelector('#reload').addEventListener('click', () => location.reload());
    }
  }
  async function init() {
    try {
      const sessionInfo = await request('/api/session');
      currency = sessionInfo.currency || 'PKR';
      if (sessionInfo.setupRequired) return authScreen(true);
      if (!sessionInfo.user) return authScreen(false);
      state.user = sessionInfo.user; state.csrf = sessionInfo.csrfToken;
      render();
    } catch (_error) { authScreen(false); }
  }
  init();
})();

(() => {
  const app = document.querySelector('#app');
  const money = n => new Intl.NumberFormat(undefined, { style: 'currency', currency: 'PKR' }).format(Number(n || 0));
  const requestId = () => globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
  const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const nav = [
    ['dashboard', 'Dashboard'], ['sale-new', 'Add Sale / Digital Journal'], ['sales', 'All Sale Invoices'],
    ['purchase-new', 'Add Purchase'], ['purchases', 'All Purchase Invoices'], ['accounts', 'Accounts / Ledgers'],
    ['payments', 'Payments'], ['returns', 'Returns / Exchanges'], ['journal', 'Digital Journal'], ['reports', 'Reports'],
    ['users', 'User Management'], ['notifications', 'Notifications'], ['settings', 'Settings'],
    ['company-profile', 'Company Profile'], ['history', 'Transaction History']
  ];
  const navPermission = {
    dashboard: 'dashboard', 'sale-new': 'sales.add', sales: 'sales.view',
    'purchase-new': 'purchases.add', purchases: 'purchases.view', accounts: 'accounts',
    payments: 'payments', returns: 'returns', journal: 'sales.view', reports: 'reports',
    users: 'users', notifications: 'notifications', settings: 'settings',
    'company-profile': 'settings', history: 'history'
  };
  let state = { user: null, csrf: null, page: 'dashboard', parties: [], sales: [], purchases: [] };
  const request = async (url, options = {}) => {
    const response = await fetch(url, {
      ...options, credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', ...(state.csrf ? { 'X-CSRF-Token': state.csrf } : {}), ...(options.headers || {}) }
    });
    document.querySelectorAll('.statement').forEach(button => button.addEventListener('click', async () => {
      try {
        const statement = await getData(`/api/ledger/${button.dataset.id}`);
        const target = document.querySelector('#ledger');
        target.innerHTML = `<h2 style="margin-top:20px">${esc(statement.party.name)} · Running balance ${money(statement.currentBalance)}</h2>${table(statement.records, ['date', 'type', 'reference', 'debit', 'credit', 'balance'], ['Date', 'Entry', 'Reference', 'Debit', 'Credit', 'Balance'])}`;
      } catch (error) { fail(error.message); }
    }));
    document.querySelectorAll('.receive').forEach(button => button.addEventListener('click', () => { state.page = 'payments'; render(); }));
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
  const escapeCsv = value => `"${String(value ?? '').replaceAll('"', '""')}"`;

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
      <nav class="nav">${nav.filter(([key]) => state.user.role === 'Admin' || state.user.permissions?.includes(navPermission[key])).map(([key, label]) => `<button data-page="${key}" class="${state.page === key ? 'active' : ''}">${label}</button>`).join('')}</nav>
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
      <section class="panel"><h2>Recent purchases</h2>${table(data.recentPurchases, ['invoiceNumber', 'invoiceDate', 'partyName', 'total', 'remaining'], ['Invoice', 'Date', 'Supplier', 'Total', 'Remaining'])}</section>`);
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
    const parties = await getData('/api/parties').catch(() => []);
    const options = parties.filter(p => p.type === (isSale ? 'customer' : 'supplier') || p.type === 'both')
      .map(p => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('');
    shell(`<section class="panel"><form id="invoice-form">
      <div class="fields"><div class="field"><label>${isSale ? 'Customer account' : 'Supplier'}</label><select name="partyId"><option value="">${isSale ? 'Choose account or temporary customer' : 'Choose supplier'}</option>${options}</select></div>
      ${isSale ? `<div class="field"><label>Customer type</label><select name="customerType"><option value="permanent">Permanent account</option><option value="temporary">Temporary customer</option></select></div>` : ''}
      ${isSale ? '<div class="field"><label>Temporary customer name</label><input name="customerName"></div><div class="field"><label>Mobile</label><input name="mobile"></div>' : ''}
      <div class="field"><label>Invoice date</label><input name="invoiceDate" type="date" value="${new Date().toISOString().slice(0, 10)}" required></div>
      <div class="field"><label>Discount</label><input name="discount" type="number" min="0" step="0.01" value="0"></div>
      <div class="field"><label>Initial payment</label><input name="paidAmount" type="number" min="0" step="0.01" value="0"></div>
      <div class="field"><label>Payment method</label><select name="paymentMethod"><option value="cash">Cash</option><option value="bank">Bank</option></select></div>
      </div><h2 style="margin-top:22px">Items</h2><div id="items"><div class="item-row"><input name="itemName" placeholder="Item name" required><input name="quantity" type="number" min="0.01" step="0.01" placeholder="Qty" required><input name="rate" type="number" min="0" step="0.01" placeholder="Rate" required><output>—</output><button type="button" class="secondary remove">×</button></div></div>
      <button type="button" class="secondary" id="add-item">Add item</button><div class="field" style="margin-top:15px"><label>Notes</label><textarea name="notes"></textarea></div>
      <div class="actions"><button class="primary" type="submit">Save ${isSale ? 'sale' : 'purchase'}</button></div></form></section>`);
    const itemContainer = document.querySelector('#items');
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
    const rows = await getData(`/api/${kind}`);
    const labels = kind === 'sales' ? ['Invoice', 'Date', 'Customer', 'Total', 'Paid', 'Remaining', 'Status'] : ['Invoice', 'Date', 'Supplier', 'Total', 'Paid', 'Remaining', 'Status'];
    const keys = ['invoiceNumber', 'invoiceDate', 'partyName', 'total', 'paid', 'remaining', 'paymentStatus'];
    shell(`<div class="actions"><button id="print" class="secondary">Print this report</button></div><section class="panel">${table(rows, keys, labels)}</section>`);
    document.querySelector('#print').addEventListener('click', () => window.print());
  }
  async function accounts() {
    const parties = await getData('/api/parties');
    shell(`<div class="actions"><button class="primary" id="add-party">Add party</button></div><section class="panel"><h2>Party accounts</h2>${parties.length ? `<div class="table-wrap"><table><thead><tr><th>Name</th><th>Type</th><th>Mobile</th><th>Opening</th><th>Direction</th><th>Status</th><th>Actions</th></tr></thead><tbody>${parties.map(p => `<tr><td>${esc(p.name)}</td><td>${esc(p.type)}</td><td>${esc(p.mobile)}</td><td>${money(p.openingBalance)}</td><td>${esc(p.openingDirection)}</td><td>${esc(p.status)}</td><td><button class="secondary statement" data-id="${esc(p.id)}">Statement</button> <button class="secondary receive" data-id="${esc(p.id)}">Payments</button></td></tr>`).join('')}</tbody></table></div>` : '<div class="empty">No party accounts yet</div>'}<div id="ledger"></div></section>`);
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
    const [parties, sales, purchases, paymentsList] = await Promise.all([getData('/api/parties'), getData('/api/sales'), getData('/api/purchases'), getData('/api/payments')]);
    shell(`<section class="panel"><form id="payment-form"><div class="fields three">
      <div class="field"><label>Payment type</label><select name="direction"><option value="receipt">Receive from customer</option><option value="supplier-payment">Pay supplier</option></select></div>
      <div class="field"><label>Party</label><select name="partyId" required>${parties.map(p => `<option value="${esc(p.id)}">${esc(p.name)} (${esc(p.type)})</option>`).join('')}</select></div>
      <div class="field"><label>Outstanding invoices (choose one or more)</label><select name="invoiceId" multiple size="4"></select></div>
      <div class="field"><label>Amount</label><input name="amount" type="number" min="0.01" step="0.01" required></div>
      <div class="field"><label>Method</label><select name="method"><option value="cash">Cash</option><option value="bank">Bank</option></select></div>
      <div class="field"><label>Reference</label><input name="reference"></div></div><div class="actions"><button class="primary">Record payment</button></div></form></section>
      <section class="panel"><h2>Payments</h2>${paymentsList.length ? `<div class="table-wrap"><table><thead><tr><th>Date</th><th>Type</th><th>Party</th><th>Amount</th><th>Method</th><th>Reference</th><th>Status</th>${state.user.role === 'Admin' ? '<th>Action</th>' : ''}</tr></thead><tbody>${paymentsList.map(p => `<tr><td>${esc(p.date)}</td><td>${esc(p.direction)}</td><td>${esc(p.partyName)}</td><td>${money(p.amount)}</td><td>${esc(p.method)}</td><td>${esc(p.reference)}</td><td>${p.reversedAt ? 'Reversed' : 'Posted'}</td>${state.user.role === 'Admin' ? `<td>${p.reversedAt ? '' : `<button class="secondary reverse-payment" data-id="${esc(p.id)}">Reverse</button>`}</td>` : ''}</tr>`).join('')}</tbody></table></div>` : '<div class="empty">No records yet</div>'}</section>`);
    const form = document.querySelector('#payment-form');
    const updateInvoices = () => {
      const direction = form.elements.direction.value, partyId = form.elements.partyId.value;
      const pool = direction === 'receipt' ? sales : purchases;
      form.elements.invoiceId.innerHTML = pool.filter(i => i.partyId === partyId && i.remaining > 0 && !i.voidedAt).map(i => `<option value="${esc(i.id)}" data-remaining="${esc(i.remaining)}">${esc(i.invoiceNumber)} · due ${money(i.remaining)}</option>`).join('');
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
      if (!allocations.length || remaining > 0) return fail('Select invoices covering the full payment amount.');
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
    const rows = await getData('/api/journal');
    shell(`<section class="panel"><h2>Active follow-up and ledger workflow</h2>${rows.length ? `<div class="table-wrap"><table><thead><tr><th>Invoice</th><th>Customer</th><th>Due</th><th>Outstanding</th><th>Type</th><th>Action</th></tr></thead><tbody>${rows.map(r => `<tr><td>${esc(r.invoice?.invoiceNumber)}</td><td>${esc(r.party?.name)}</td><td>${esc(r.dueAt)}</td><td>${money(r.invoice?.remaining)}</td><td>${esc(r.customerType)}</td><td>${r.customerType === 'permanent' ? `<button class="secondary post" data-id="${esc(r.id)}">Move to ledger</button>` : 'Follow-up'}</td></tr>`).join('')}</tbody></table></div>` : '<div class="empty">No active follow-ups</div>'}</section>`);
    app.querySelectorAll('.post').forEach(button => button.addEventListener('click', async () => {
      if (!confirm('Post this workflow entry to the ledger? The original invoice remains unchanged.')) return;
      try { await request(`/api/journal/${button.dataset.id}/post`, { method: 'POST', body: '{}' }); render(); } catch (error) { fail(error.message); }
    }));
  }
  async function returnsPage() {
    const [sales, purchases, entries] = await Promise.all([getData('/api/sales'), getData('/api/purchases'), getData('/api/returns')]);
    shell(`<section class="panel"><form id="return-form">
      <div class="fields three"><div class="field"><label>Return type</label><select name="kind"><option value="sales-return">Customer sales return</option><option value="purchase-return">Supplier purchase return</option></select></div>
      <div class="field"><label>Original invoice</label><select name="invoiceId" required></select></div><div class="field"><label>Adjustment</label><select name="disposition"><option value="credit">Account credit</option><option value="refund">Cash/bank refund</option></select></div>
      <div class="field"><label>Item</label><select name="itemName" required></select></div><div class="field"><label>Return quantity</label><input name="quantity" type="number" min="0.01" step="0.01" required></div>
      <div class="field"><label>Reason</label><input name="reason" maxlength="500" required></div><div class="field"><label>Refund method</label><select name="method"><option value="cash">Cash</option><option value="bank">Bank</option></select></div></div>
      <div class="actions"><button class="primary">Record return</button></div></form></section>
      <section class="panel"><h2>Return history</h2>${entries.length ? `<div class="table-wrap"><table><thead><tr><th>Date</th><th>Type</th><th>Invoice</th><th>Party</th><th>Total</th><th>Adjustment</th><th>Reason</th>${state.user.role === 'Admin' ? '<th>Action</th>' : ''}</tr></thead><tbody>${entries.map(r => `<tr><td>${esc(r.date)}</td><td>${esc(r.kind)}</td><td>${esc(r.invoiceNumber)}</td><td>${esc(r.partyName)}</td><td>${money(r.total)}</td><td>${esc(r.disposition)}</td><td>${esc(r.reason)}</td>${state.user.role === 'Admin' ? `<td>${r.reversedAt ? 'Reversed' : `<button class="secondary reverse-return" data-id="${esc(r.id)}">Reverse</button>`}</td>` : ''}</tr>`).join('')}</tbody></table></div>` : '<div class="empty">No records yet</div>'}</section>`);
    const form = document.querySelector('#return-form');
    const invoiceSelect = form.elements.invoiceId, itemSelect = form.elements.itemName;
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
    form.elements.kind.addEventListener('change', () => {
      form.elements.disposition.querySelector('[value="refund"]').disabled = form.elements.kind.value === 'purchase-return';
      if (form.elements.kind.value === 'purchase-return') form.elements.disposition.value = 'credit';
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
  }
  async function reports() {
    shell(`<section class="panel"><div class="fields"><div class="field"><label>Report</label><select id="report-type"><option value="sales">Sales</option><option value="purchases">Purchases</option><option value="receivables">Receivables</option><option value="payables">Payables</option><option value="payments">Payments</option><option value="cashbook">Cash Book</option><option value="history">Transaction History</option><option value="returns">Returns</option><option value="journal">Digital Journal</option></select></div><div class="field"><label>From</label><input id="from" type="date"></div><div class="field"><label>To</label><input id="to" type="date"></div></div><div class="actions"><button class="primary" id="load">Run report</button></div><div id="report"></div></section>`);
    document.querySelector('#load').addEventListener('click', async () => {
      try {
        const query = new URLSearchParams({ from: document.querySelector('#from').value, to: document.querySelector('#to').value });
        const rows = await getData(`/api/reports/${document.querySelector('#report-type').value}?${query}`);
        const area = document.querySelector('#report');
        area.innerHTML = rows.length ? `<div class="actions"><button class="secondary" id="csv">Download CSV</button><button class="secondary" id="print">Print / Save PDF</button></div>${table(rows, Object.keys(rows[0]), Object.keys(rows[0]))}` : '<div class="empty">No records in this range</div>';
        if (rows.length) {
          document.querySelector('#csv').addEventListener('click', () => {
            const keys = Object.keys(rows[0]), content = [keys.map(escapeCsv).join(','), ...rows.map(row => keys.map(k => escapeCsv(typeof row[k] === 'object' ? JSON.stringify(row[k]) : row[k])).join(','))].join('\n');
            const link = document.createElement('a'); link.href = URL.createObjectURL(new Blob([content], { type: 'text/csv' })); link.download = 'report.csv'; link.click(); URL.revokeObjectURL(link.href);
          });
          document.querySelector('#print').addEventListener('click', () => window.print());
        }
      } catch (error) { fail(error.message); }
    });
  }
  async function settings() {
    const value = await getData('/api/settings');
    shell(`<section class="panel"><form id="settings-form" class="fields"><div class="field"><label>Company name</label><input name="companyName" value="${esc(value.companyName)}"></div><div class="field"><label>Automatic ledger posting</label><select name="autoLedgerPosting"><option value="true" ${value.autoLedgerPosting ? 'selected' : ''}>On</option><option value="false" ${!value.autoLedgerPosting ? 'selected' : ''}>Off</option></select></div><div class="field"><label>Posting delay (hours)</label><input name="postingDelayHours" type="number" min="1" max="720" value="${esc(value.postingDelayHours || 24)}"></div><button class="primary">Save settings</button></form></section>
      <section class="panel"><h2>Local data backup</h2><p class="sub">Backups are stored outside public web assets in the host data directory.</p><div class="actions"><button class="primary" id="backup-create">Create backup</button><button class="secondary" id="backup-list">Show backups</button></div><div id="backup-listing"></div></section>`);
    document.querySelector('#settings-form').addEventListener('submit', async e => {
      e.preventDefault(); const v = Object.fromEntries(new FormData(e.currentTarget)); v.autoLedgerPosting = v.autoLedgerPosting === 'true';
      try { await request('/api/settings', { method: 'PUT', body: JSON.stringify(v) }); notify('Settings saved'); } catch (error) { fail(error.message); }
    });
    document.querySelector('#backup-create').addEventListener('click', async () => {
      try { await request('/api/backups', { method: 'POST', body: '{}' }); notify('Backup created and verified by checksum.'); } catch (error) { fail(error.message); }
    });
    document.querySelector('#backup-list').addEventListener('click', async () => {
      try {
        const backups = await getData('/api/backups');
        const listing = document.querySelector('#backup-listing');
        listing.innerHTML = backups.length ? `<div class="table-wrap"><table><thead><tr><th>Backup</th><th>Created</th><th>Size</th><th>Action</th></tr></thead><tbody>${backups.map(item => `<tr><td>${esc(item.filename)}</td><td>${esc(item.modifiedAt)}</td><td>${esc(item.size)}</td><td><button class="secondary restore" data-file="${esc(item.filename)}">Verify and restore</button></td></tr>`).join('')}</tbody></table></div>` : '<div class="empty">No backups yet</div>';
        listing.querySelectorAll('.restore').forEach(button => button.addEventListener('click', async () => {
          if (!confirm('Restore this backup? Current data will be replaced.')) return;
          try {
            await getData(`/api/backups/${encodeURIComponent(button.dataset.file)}/verify`);
            await request(`/api/backups/${encodeURIComponent(button.dataset.file)}/restore`, { method: 'POST', body: JSON.stringify({ confirm: true }) });
            notify('Backup restored. Reloading current session.'); location.reload();
          } catch (error) { fail(error.message); }
        }));
      } catch (error) { fail(error.message); }
    });
  }
  async function companyProfile() {
    const value = await getData('/api/settings');
    shell(`<section class="panel"><form id="profile-form" class="fields"><div class="field"><label>Company name</label><input name="companyName" value="${esc(value.companyName || 'MASHALLAH AUTO SPARE PARTS')}"></div><div class="field"><label>Phone</label><input name="phone" value="${esc(value.phone)}"></div><div class="field"><label>Address</label><textarea name="address">${esc(value.address)}</textarea></div><div class="field"><label>Currency</label><select name="currency"><option value="PKR" ${!value.currency || value.currency === 'PKR' ? 'selected' : ''}>PKR</option><option value="USD" ${value.currency === 'USD' ? 'selected' : ''}>USD</option></select></div><button class="primary">Save profile</button></form></section>`);
    document.querySelector('#profile-form').addEventListener('submit', async e => {
      e.preventDefault(); const current = await getData('/api/settings');
      try { await request('/api/settings', { method: 'PUT', body: JSON.stringify({ ...current, ...Object.fromEntries(new FormData(e.currentTarget)) }) }); notify('Company profile saved'); }
      catch (error) { fail(error.message); }
    });
  }
  async function simpleList(url, columns, labels) { const rows = await getData(url); shell(`<section class="panel">${table(rows, columns, labels)}</section>`); }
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
      if (state.page === 'payments') return await payments();
      if (state.page === 'returns') return await returnsPage();
      if (state.page === 'journal') return await journal();
      if (state.page === 'reports') return await reports();
      if (state.page === 'settings') return await settings();
      if (state.page === 'company-profile') return await companyProfile();
      if (state.page === 'history') return await simpleList('/api/history', ['timestamp', 'username', 'action', 'entityType', 'entityId'], ['Time', 'User', 'Action', 'Type', 'ID']);
      if (state.page === 'search') {
        const results = await getData(`/api/search?q=${encodeURIComponent(state.searchQuery || '')}`);
        return shell(`<section class="panel"><h2>Search results for “${esc(state.searchQuery)}”</h2>${table(results, ['type', 'label', 'detail'], ['Record type', 'Reference / party', 'Date / detail'])}</section>`);
      }
      if (state.page === 'notifications') {
        const rows = await getData('/api/notifications');
        shell(`<section class="panel">${rows.length ? `<div class="table-wrap"><table><thead><tr><th>Created</th><th>Notification</th><th>Status</th><th>Action</th></tr></thead><tbody>${rows.map(row => `<tr><td>${esc(row.createdAt)}</td><td>${esc(row.message)}</td><td>${row.read ? 'Read' : 'Unread'}</td><td>${row.read ? '' : `<button class="secondary mark-read" data-id="${esc(row.id)}">Mark read</button>`}</td></tr>`).join('')}</tbody></table></div>` : '<div class="empty">No notifications</div>'}</section>`);
        app.querySelectorAll('.mark-read').forEach(button => button.addEventListener('click', async () => {
          try { await request(`/api/notifications/${button.dataset.id}/read`, { method: 'POST', body: '{}' }); render(); } catch (error) { fail(error.message); }
        }));
        return;
      }
      if (state.page === 'users') return await users();
    } catch (error) {
      shell(`<section class="panel"><div class="notice error">${esc(error.message)}</div><button class="secondary" id="reload">Reload</button></section>`);
      document.querySelector('#reload').addEventListener('click', () => location.reload());
    }
  }
  async function init() {
    try {
      const sessionInfo = await request('/api/session');
      if (sessionInfo.setupRequired) return authScreen(true);
      if (!sessionInfo.user) return authScreen(false);
      state.user = sessionInfo.user; state.csrf = sessionInfo.csrfToken;
      render();
    } catch (_error) { authScreen(false); }
  }
  init();
})();

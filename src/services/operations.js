const accounting = require('./accounting');

const id = accounting.id;
const amount = accounting.amount;
const sum = accounting.sum;
const event = accounting.event;

async function ensureDefaultExpenseCategories(store) {
  const existing = store.read('expenseCategories');
  if (existing.length) return;
  const now = new Date().toISOString();
  await store.transaction({
    expenseCategories: [
      { id: 'expense-rent', name: 'Rent', active: true, createdAt: now, createdBy: 'system' },
      { id: 'expense-utilities', name: 'Utilities', active: true, createdAt: now, createdBy: 'system' },
      { id: 'expense-fuel', name: 'Fuel and transport', active: true, createdAt: now, createdBy: 'system' },
      { id: 'expense-maintenance', name: 'Maintenance', active: true, createdAt: now, createdBy: 'system' },
      { id: 'expense-other', name: 'Other', active: true, createdAt: now, createdBy: 'system' }
    ]
  });
}

async function createExpenseCategoryLocked(store, body, user) {
  const name = String(body.name || '').trim();
  if (!name || name.length > 100) throw Object.assign(new Error('Category name must contain 1–100 characters'), { status: 400 });
  const categories = store.read('expenseCategories');
  if (categories.some(category => category.name.toLowerCase() === name.toLowerCase())) {
    throw Object.assign(new Error('An expense category with this name already exists'), { status: 409 });
  }
  const category = { id: id(), name, active: true, createdAt: new Date().toISOString(), createdBy: user.id };
  await store.transaction({
    expenseCategories: [...categories, category],
    notifications: [...store.read('notifications'), accounting.notification(
      'expense-category-created', category.id, `Expense category created: ${name}`, category.createdAt
    )],
    audit: [...store.read('audit'), event(user, 'expense-category.created', 'expense-category', category.id, { newValues: category })]
  });
  return category;
}

async function createExpenseLocked(store, body, user, idempotencyKey) {
  if (!idempotencyKey || idempotencyKey.length > 100) throw Object.assign(new Error('Idempotency-Key is required'), { status: 400 });
  const previous = store.read('expenses').find(expense => expense.idempotencyKey === idempotencyKey);
  if (previous) return previous;
  const category = store.read('expenseCategories').find(item => item.id === body.categoryId && item.active);
  if (!category) throw Object.assign(new Error('Select an active expense category'), { status: 400 });
  const value = amount(body.amount, 'Expense amount');
  if (value <= 0) throw Object.assign(new Error('Expense amount must be greater than zero'), { status: 400 });
  const description = String(body.description || '').trim();
  if (!description || description.length > 500) throw Object.assign(new Error('Expense description must contain 1–500 characters'), { status: 400 });
  const method = body.method === 'bank' ? 'bank' : 'cash';
  const account = accounting.resolveFinancialAccount(store, body.accountId, method);
  const date = body.date ? new Date(body.date) : new Date();
  if (Number.isNaN(date.getTime())) throw Object.assign(new Error('Expense date is invalid'), { status: 400 });
  const expense = {
    id: id(), transactionId: id(), idempotencyKey, categoryId: category.id, categoryName: category.name,
    description, amount: value, method, accountId: account.id, date: date.toISOString(),
    reference: String(body.reference || '').slice(0, 120), creatorId: user.id, creator: user.username,
    reversedAt: null
  };
  const cashbook = [...store.read('cashbook'), {
    id: id(), expenseId: expense.id, accountId: account.id, type: method,
    direction: 'out', amount: value, date: expense.date, description, creatorId: user.id
  }];
  const accountingEntries = [...store.read('accountingEntries'), accounting.accountingEntry(user, 'expense', expense.id, expense.date, description, [
    accounting.accountingLine(`expense:${category.id}`, 'debit', value),
    accounting.accountingLine(method, 'credit', value, { accountId: account.id })
  ])];
  await store.transaction({
    expenses: [...store.read('expenses'), expense], cashbook, accountingEntries,
    notifications: [...store.read('notifications'), accounting.notification(
      'expense-recorded', expense.id, `Expense of ${value.toFixed(2)} recorded: ${description}`, expense.date
    )],
    audit: [...store.read('audit'), event(user, 'expense.created', 'expense', expense.id, { newValues: expense })]
  });
  return expense;
}

async function reverseExpenseLocked(store, expenseId, reason, user) {
  const reasonText = String(reason || '').trim();
  if (!reasonText || reasonText.length > 500) throw Object.assign(new Error('A reversal reason of 1–500 characters is required'), { status: 400 });
  const expenses = store.read('expenses');
  const expense = expenses.find(item => item.id === expenseId);
  if (!expense || expense.reversedAt) throw Object.assign(new Error('Expense not found or already reversed'), { status: 404 });
  const now = new Date().toISOString();
  const reversed = { ...expense, reversedAt: now, reversedBy: user.id, reversalReason: reasonText };
  const cashbook = [...store.read('cashbook'), {
    id: id(), expenseId: expense.id, accountId: expense.accountId, type: expense.method,
    direction: 'in', amount: expense.amount, date: now, description: `Expense reversal: ${reasonText}`, creatorId: user.id
  }];
  const original = store.read('accountingEntries').filter(entry => entry.sourceType === 'expense' && entry.sourceId === expense.id).at(-1);
  if (!original) throw Object.assign(new Error('Original expense accounting entry is missing'), { status: 409 });
  const accountingEntries = [...store.read('accountingEntries'), accounting.accountingEntry(user, 'expense.reversal', expense.id, now, reasonText,
    original.lines.map(line => ({ ...line, debit: line.credit, credit: line.debit })))];
  await store.transaction({
    expenses: expenses.map(item => item.id === expense.id ? reversed : item),
    cashbook, accountingEntries,
    notifications: [...store.read('notifications'), accounting.notification(
      'transaction-reversed', expense.id, `Expense for ${expense.description} reversed: ${reasonText}`, now
    )],
    audit: [...store.read('audit'), event(user, 'expense.reversed', 'expense', expense.id, { reason: reasonText, previousValues: expense, newValues: reversed })]
  });
  return reversed;
}

async function createEmployeeLocked(store, body, user) {
  const name = String(body.name || '').trim();
  if (!name || name.length > 160) throw Object.assign(new Error('Employee name must contain 1–160 characters'), { status: 400 });
  const salary = amount(body.monthlySalary || 0, 'Monthly salary');
  const employee = {
    id: id(), name, employeeNumber: String(body.employeeNumber || '').trim().slice(0, 40),
    role: String(body.role || '').trim().slice(0, 100),
    monthlySalary: salary, active: true, createdAt: new Date().toISOString(), createdBy: user.id
  };
  await store.transaction({
    employees: [...store.read('employees'), employee],
    notifications: [...store.read('notifications'), accounting.notification(
      'employee-created', employee.id, `Employee record created: ${name}`, employee.createdAt
    )],
    audit: [...store.read('audit'), event(user, 'employee.created', 'employee', employee.id, { newValues: employee })]
  });
  return employee;
}

async function updateEmployeeLocked(store, employeeId, body, user) {
  const employees = store.read('employees');
  const current = employees.find(employee => employee.id === employeeId);
  if (!current) throw Object.assign(new Error('Employee not found'), { status: 404 });
  const name = body.name === undefined ? current.name : String(body.name).trim();
  const active = body.active === undefined ? current.active : body.active;
  if (!name || name.length > 160 || typeof active !== 'boolean') {
    throw Object.assign(new Error('Employee name and active status are invalid'), { status: 400 });
  }
  const updated = {
    ...current, name, active,
    role: body.role === undefined ? current.role : String(body.role).trim().slice(0, 100),
    employeeNumber: body.employeeNumber === undefined ? current.employeeNumber : String(body.employeeNumber).trim().slice(0, 40),
    monthlySalary: body.monthlySalary === undefined ? current.monthlySalary : amount(body.monthlySalary, 'Monthly salary'),
    updatedAt: new Date().toISOString(), updatedBy: user.id
  };
  await store.transaction({
    employees: employees.map(employee => employee.id === current.id ? updated : employee),
    notifications: [...store.read('notifications'), accounting.notification(
      'employee-updated', updated.id, `Employee record updated: ${updated.name}`, updated.updatedAt
    )],
    audit: [...store.read('audit'), event(user, 'employee.updated', 'employee', employeeId, { previousValues: current, newValues: updated })]
  });
  return updated;
}

function availableEmployeeAdvances(store, employeeId) {
  const active = store.read('payroll').filter(record => record.employeeId === employeeId && !record.reversedAt);
  const advances = active.filter(record => record.kind === 'salary-advance').reduce((total, record) => total + record.amount, 0);
  const applied = active.filter(record => record.kind === 'salary-payment').reduce((total, record) => total + Number(record.advanceDeduction || 0), 0);
  return accounting.money(advances - applied);
}

async function createPayrollRecordLocked(store, body, user, idempotencyKey) {
  if (!idempotencyKey || idempotencyKey.length > 100) throw Object.assign(new Error('Idempotency-Key is required'), { status: 400 });
  const previous = store.read('payroll').find(record => record.idempotencyKey === idempotencyKey);
  if (previous) return previous;
  const employee = store.read('employees').find(item => item.id === body.employeeId && item.active);
  if (!employee) throw Object.assign(new Error('Select an active employee'), { status: 400 });
  const kind = body.kind;
  if (!['salary-advance', 'salary-payment'].includes(kind)) throw Object.assign(new Error('Payroll kind must be salary-advance or salary-payment'), { status: 400 });
  const value = amount(body.amount, 'Amount');
  if (value <= 0) throw Object.assign(new Error('Amount must be greater than zero'), { status: 400 });
  const date = body.date ? new Date(body.date) : new Date();
  if (Number.isNaN(date.getTime())) throw Object.assign(new Error('Payroll date is invalid'), { status: 400 });
  const advanceDeduction = kind === 'salary-payment' ? amount(body.advanceDeduction || 0, 'Advance deduction') : 0;
  let advanceAllocations = [];
  if (advanceDeduction) {
    let remainingAdvance = advanceDeduction;
    const activeRecords = store.read('payroll').filter(record => record.employeeId === employee.id && record.kind === 'salary-advance' && !record.reversedAt);
    const usage = new Map();
    for (const payment of store.read('payroll').filter(record => record.kind === 'salary-payment' && !record.reversedAt)) {
      for (const allocation of payment.advanceAllocations || []) usage.set(allocation.advanceId, (usage.get(allocation.advanceId) || 0) + allocation.amount);
    }
    for (const advance of activeRecords) {
      const available = accounting.money(advance.amount - (usage.get(advance.id) || 0));
      const allocation = Math.min(available, remainingAdvance);
      if (allocation > 0) {
        advanceAllocations.push({ advanceId: advance.id, amount: allocation });
        remainingAdvance = accounting.money(remainingAdvance - allocation);
      }
    }
    if (remainingAdvance > 0 || availableEmployeeAdvances(store, employee.id) < advanceDeduction) {
      throw Object.assign(new Error('Advance deduction exceeds this employee’s available salary advances'), { status: 400 });
    }
  }
  const netPaid = kind === 'salary-advance' ? value : accounting.money(value - advanceDeduction);
  if (kind === 'salary-payment' && netPaid < 0) throw Object.assign(new Error('Advance deduction cannot exceed salary amount'), { status: 400 });
  const method = body.method === 'bank' ? 'bank' : 'cash';
  const account = netPaid > 0 ? accounting.resolveFinancialAccount(store, body.accountId, method) : null;
  const record = {
    id: id(), transactionId: id(), idempotencyKey, employeeId: employee.id, employeeName: employee.name,
    kind, amount: value, advanceDeduction, advanceAllocations, netPaid,
    method, accountId: account?.id || null, date: date.toISOString(),
    period: String(body.period || '').slice(0, 30), reference: String(body.reference || '').slice(0, 120),
    creatorId: user.id, creator: user.username, reversedAt: null
  };
  const cashbook = store.read('cashbook');
  if (netPaid > 0) cashbook.push({
    id: id(), payrollId: record.id, accountId: account.id, type: method,
    direction: 'out', amount: netPaid, date: record.date, description: `${kind}: ${employee.name}`, creatorId: user.id
  });
  const lines = kind === 'salary-advance'
    ? [accounting.accountingLine('employee-advances', 'debit', value, { employeeId: employee.id }), accounting.accountingLine(method, 'credit', value, { accountId: account.id })]
    : [accounting.accountingLine('payroll:salary', 'debit', value, { employeeId: employee.id })];
  if (kind === 'salary-payment' && advanceDeduction > 0) {
    lines.push(accounting.accountingLine('employee-advances', 'credit', advanceDeduction, { employeeId: employee.id }));
  }
  if (kind === 'salary-payment' && netPaid > 0) {
    lines.push(accounting.accountingLine(method, 'credit', netPaid, { accountId: account.id }));
  }
  const accountingEntries = [...store.read('accountingEntries'), accounting.accountingEntry(user, 'payroll', record.id, record.date, `${kind}: ${employee.name}`, lines)];
  await store.transaction({
    payroll: [...store.read('payroll'), record], cashbook, accountingEntries,
    notifications: [...store.read('notifications'), accounting.notification(
      'payroll-recorded', record.id, `${kind === 'salary-advance' ? 'Salary advance' : 'Salary payment'} of ${value.toFixed(2)} recorded for ${employee.name}`,
      record.date
    )],
    audit: [...store.read('audit'), event(user, `payroll.${kind}`, 'payroll', record.id, { newValues: record })]
  });
  return record;
}

async function reversePayrollRecordLocked(store, payrollId, reason, user) {
  const reasonText = String(reason || '').trim();
  if (!reasonText || reasonText.length > 500) throw Object.assign(new Error('A reversal reason of 1–500 characters is required'), { status: 400 });
  const payroll = store.read('payroll');
  const record = payroll.find(item => item.id === payrollId);
  if (!record || record.reversedAt) throw Object.assign(new Error('Payroll record not found or already reversed'), { status: 404 });
  if (record.kind === 'salary-advance' && payroll.some(item => item.kind === 'salary-payment' && !item.reversedAt &&
      (item.advanceAllocations || []).some(allocation => allocation.advanceId === record.id))) {
    throw Object.assign(new Error('Reverse salary payments using this advance before reversing the advance'), { status: 409 });
  }
  const now = new Date().toISOString();
  const reversed = { ...record, reversedAt: now, reversedBy: user.id, reversalReason: reasonText };
  const cashbook = store.read('cashbook');
  const updatedCashbook = record.netPaid > 0 ? [...cashbook, {
    id: id(), payrollId: record.id, accountId: record.accountId, type: record.method,
    direction: 'in', amount: record.netPaid, date: now, description: `Payroll reversal: ${reasonText}`, creatorId: user.id
  }] : cashbook;
  const original = store.read('accountingEntries').filter(entry => entry.sourceType === 'payroll' && entry.sourceId === record.id).at(-1);
  if (!original) throw Object.assign(new Error('Original payroll accounting entry is missing'), { status: 409 });
  const accountingEntries = [...store.read('accountingEntries'), accounting.accountingEntry(user, 'payroll.reversal', record.id, now, reasonText,
    original.lines.map(line => ({ ...line, debit: line.credit, credit: line.debit })))];
  await store.transaction({
    payroll: payroll.map(item => item.id === record.id ? reversed : item),
    cashbook: updatedCashbook, accountingEntries,
    notifications: [...store.read('notifications'), accounting.notification(
      'transaction-reversed', record.id, `Payroll record for ${record.employeeName} reversed: ${reasonText}`, now
    )],
    audit: [...store.read('audit'), event(user, 'payroll.reversed', 'payroll', record.id, { reason: reasonText, previousValues: record, newValues: reversed })]
  });
  return reversed;
}

const createExpenseCategory = (...args) => args[0].exclusive(() => createExpenseCategoryLocked(...args));
const createExpense = (...args) => args[0].exclusive(() => createExpenseLocked(...args));
const reverseExpense = (...args) => args[0].exclusive(() => reverseExpenseLocked(...args));
const createEmployee = (...args) => args[0].exclusive(() => createEmployeeLocked(...args));
const updateEmployee = (...args) => args[0].exclusive(() => updateEmployeeLocked(...args));
const createPayrollRecord = (...args) => args[0].exclusive(() => createPayrollRecordLocked(...args));
const reversePayrollRecord = (...args) => args[0].exclusive(() => reversePayrollRecordLocked(...args));

module.exports = {
  ensureDefaultExpenseCategories, createExpenseCategory, createExpense, reverseExpense,
  createEmployee, updateEmployee, createPayrollRecord, reversePayrollRecord, availableEmployeeAdvances
};

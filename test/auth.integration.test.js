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
  assert.equal((await fetch(`${base}/api/dashboard`, { headers: { Cookie: cookie } })).status, 200);
  const employeeCreate = await fetch(`${base}/api/users`, {
    method: 'POST',
    headers: { Cookie: cookie, 'Content-Type': 'application/json', 'X-CSRF-Token': session.csrfToken },
    body: JSON.stringify({ username: 'staff-member', password: 'synthetic-employee-pass-2026' })
  });
  assert.equal(employeeCreate.status, 201);
  const employeeLogin = await fetch(`${base}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'staff-member', password: 'synthetic-employee-pass-2026' })
  });
  assert.equal(employeeLogin.status, 200);
  const employeeSession = await employeeLogin.json();
  const employeeCookie = employeeLogin.headers.get('set-cookie').split(';')[0];
  assert.equal((await fetch(`${base}/api/dashboard`, { headers: { Cookie: employeeCookie } })).status, 403);
  assert.equal((await fetch(`${base}/api/parties`, { headers: { Cookie: employeeCookie } })).status, 403);
  assert.equal((await fetch(`${base}/api/parties`, {
    method: 'POST', headers: { Cookie: employeeCookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'No CSRF', type: 'customer' })
  })).status, 403);
  const permissionUpdate = await fetch(`${base}/api/users/${employeeSession.user.id}`, {
    method: 'PUT',
    headers: { Cookie: cookie, 'Content-Type': 'application/json', 'X-CSRF-Token': session.csrfToken },
    body: JSON.stringify({ username: 'staff-member', role: 'Employee', active: true, permissions: ['dashboard'] })
  });
  assert.equal(permissionUpdate.status, 200);
  assert.equal((await fetch(`${base}/api/dashboard`, { headers: { Cookie: employeeCookie } })).status, 200);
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

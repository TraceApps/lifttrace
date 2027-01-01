/**
 * An email an account set itself links nothing, against the real server
 * (server/index.js on a scratch database, 127.0.0.1 only) and the real
 * resolveUser() on that database.
 *
 * - An address an account put in its own Profile never receives someone
 *   else's first single sign-on.
 * - An address that came with the account (registration, an invitation)
 *   still links, as before.
 * - A new account whose address the identity provider didn't vouch for is
 *   not linked to by a later sign-in that does prove the address.
 */
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import crypto from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const serverRequire = createRequire(new URL('../server/package.json', import.meta.url));
let ready = false;
try { serverRequire('better-sqlite3'); ready = true; } catch { /* server packages missing: skip */ }

const SERVER_DIR = fileURLToPath(new URL('../server/', import.meta.url));
const freePort = () => new Promise((res) => { const s = createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => res(p)); }); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PW = 'Str0ng-Pass-77!x';
const PW2 = 'An0ther-Pass-88!y';

// A recovery token copied from the examples: public, so it recovers nothing.
const WEAK_TOKEN = 'my-secret-recovery-phrase';
let srv;
async function boot() {
  const dir = mkdtempSync(join(tmpdir(), 'self-set-email-'));
  const port = await freePort();
  const keep = ['PATH', 'HOME', 'TMPDIR', 'TEMP', 'TMP', 'LANG', 'SystemRoot', 'NODE_OPTIONS'];
  const env = {
    ...Object.fromEntries(keep.filter((k) => process.env[k] != null).map((k) => [k, process.env[k]])),
    PORT: String(port), DB_PATH: join(dir, 'app.db'), UPLOADS_PATH: join(dir, 'uploads'), BACKUPS_PATH: join(dir, 'backups'),
    JWT_SECRET: 'self-set-email-test-0123456789abcdef012', INSECURE_COOKIES: '1', NODE_ENV: 'test', UPDATE_CHECK: 'off',
    PUBLIC_URL: `http://127.0.0.1:${port}`, RECOVERY_TOKEN: WEAK_TOKEN,
  };
  const proc = spawn(process.execPath, ['index.js'], { cwd: SERVER_DIR, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  proc.stdout.on('data', (d) => { log += d; });
  proc.stderr.on('data', (d) => { log += d; });
  srv = { proc, port, dir, env };
  for (let i = 0; i < 150; i++) {
    try { if ((await call('GET', '/api/auth/status')).status === 200) return; } catch { /* not up yet */ }
    await sleep(100);
  }
  throw new Error(`server did not start: ${log}`);
}

let _ip = 40;
async function call(method, path, body, token) {
  const headers = { 'Content-Type': 'application/json', 'X-Forwarded-For': `127.0.0.${_ip}` };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
    headers['X-CSRF-Token'] = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()).csrf || '';
  }
  const res = await fetch(`http://127.0.0.1:${srv.port}${path}`, { method, headers, body: body == null ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let data; try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data };
}
function db() {
  const Database = serverRequire('better-sqlite3');
  return new Database(join(srv.dir, 'app.db'));
}
async function signIn(username, password = PW) {
  const r = await call('POST', '/api/auth/login', { username, password });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return r.data.token;
}
async function invite(token, role = 'admin') {
  const r = await call('POST', '/api/auth/invite', { role }, token);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return new URL(r.data.inviteUrl.replace('/#/', '/')).searchParams.get('token');
}
const accept = (token, username) => call('POST', '/api/auth/accept-invite', { token, username, password: PW });
const valid = (token, type = 'invite') => call('GET', `/api/auth/validate-token?type=${type}&token=${token}`);
const idOf = (username) => { const d = db(); try { return d.prepare('SELECT id FROM users WHERE username = ?').get(username).id; } finally { d.close(); } };

// resolveUser() as the sign-in callback calls it, on the server's database.
function resolve(claimsList) {
  const code = `
    import db from './db.js';
    import { resolveUser } from './lib/oidc.js';
    db.pragma('foreign_keys = OFF');
    const provider = { id: 1, display_name: 'Test', auto_link_verified_email: 1, auto_register_new_users: 1 };
    const out = [];
    for (const claims of ${JSON.stringify(claimsList)}) {
      try { const r = resolveUser(provider, claims); out.push({ user: r.user.username, created: r.created, linked: r.linked }); }
      catch (e) { out.push({ error: e.message }); }
    }
    console.log('RESULT ' + JSON.stringify(out));
  `;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { cwd: SERVER_DIR, env: srv.env, encoding: 'utf8' });
  const line = (r.stdout || '').split('\n').find((l) => l.startsWith('RESULT '));
  assert.ok(line, `no result: ${r.stdout} ${r.stderr}`);
  return JSON.parse(line.slice(7));
}

test('an email an account set itself links nothing', { skip: !ready && 'server packages not installed' }, async (t) => {
  await boot();
  t.after(async () => {
    if (srv.proc.exitCode == null) await new Promise((r) => { srv.proc.once('exit', r); srv.proc.kill(); });
    rmSync(srv.dir, { recursive: true, force: true });
  });

  const reg = await call('POST', '/api/auth/register', { username: 'sam', password: PW, email: 'sam@example.test' });
  assert.equal(reg.status, 200, JSON.stringify(reg.data));
  const sam = await signIn('sam');
  const made = await accept(await invite(sam, 'member'), 'kim');
  assert.equal(made.status, 200, JSON.stringify(made.data));
  const kim = await signIn('kim');

  await t.test('an address set in Profile does not receive that person\'s single sign-on', async () => {
    const put = await call('PUT', '/api/auth/profile', { full_name: 'Kim', email: 'Alex@Example.test' }, kim);
    assert.equal(put.status, 200, JSON.stringify(put.data));
    const [r] = resolve([{ sub: 'alex-1', email: 'alex@example.test', email_verified: true, preferred_username: 'alex' }]);
    assert.match(r.error || '', /set this email itself/, JSON.stringify(r));
    const d = db();
    try { assert.equal(d.prepare('SELECT COUNT(*) n FROM user_oidc_links').get().n, 0); } finally { d.close(); }
  });

  await t.test('an address that came with the account still links', async () => {
    const [r] = resolve([{ sub: 'sam-1', email: 'sam@example.test', email_verified: true }]);
    assert.deepEqual(r, { user: 'sam', created: false, linked: true });
  });

  await t.test('changing the address back to the one it had is no change', async () => {
    assert.equal((await call('PUT', '/api/auth/profile', { full_name: 'Sam', email: 'other@example.test' }, sam)).status, 200);
    assert.equal((await call('PUT', '/api/auth/profile', { full_name: 'Sam', email: 'sam@example.test' }, sam)).status, 200);
    const d = db();
    try { assert.equal(d.prepare('SELECT COUNT(*) n FROM user_email_changes WHERE user_id = ?').get(idOf('sam')).n, 0); } finally { d.close(); }
  });

  await t.test('an address nobody vouched for is not linked to later', async () => {
    const [first, later] = resolve([
      { sub: 'jordan-1', email: 'jordan@example.test', email_verified: false, preferred_username: 'jordan' },
      { sub: 'jordan-2', email: 'jordan@example.test', email_verified: true, preferred_username: 'jordan2' },
    ]);
    assert.equal(first.created, true, JSON.stringify(first));
    assert.match(later.error || '', /set this email itself/, JSON.stringify(later));
  });

  await t.test('a recovery token copied from the examples recovers nothing', async () => {
    const r = await call('POST', '/api/auth/recover', { token: WEAK_TOKEN });
    assert.equal(r.status, 503, JSON.stringify(r.data));
    const d = db();
    try { assert.ok(d.prepare('SELECT COUNT(*) n FROM users').get().n >= 2); } finally { d.close(); }
  });
});

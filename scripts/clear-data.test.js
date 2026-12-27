/**
 * Clear All Data takes everything its text names (workouts, cardio, programs,
 * body stats, chat history) and nothing else, on a server without accounts
 * (rows have no owner), on one with them, and on a phone without a server.
 */
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer as netServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const serverRequire = createRequire(new URL('../server/package.json', import.meta.url));
let ready = false;
try { const D = serverRequire('better-sqlite3'); new D(':memory:').close(); ready = true; } catch { /* server packages missing: skip */ }
const skip = !ready && 'server packages missing';

const freePort = () => new Promise((res) => { const s = netServer(); s.listen(0, () => { const p = s.address().port; s.close(() => res(p)); }); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const cleanEnv = () => {
  const keep = ['PATH', 'HOME', 'TMPDIR', 'TEMP', 'TMP', 'LANG', 'SystemRoot', 'NODE_OPTIONS'];
  return Object.fromEntries(keep.filter((k) => process.env[k] != null).map((k) => [k, process.env[k]]));
};
const PW = 'Str0ng-Pass-77!x';
const JWT_SECRET = 'clear-data-test-0123456789abcdef01234567';
const serverDir = fileURLToPath(new URL('../server/', import.meta.url));

function server() {
  const s = { tok: {}, ids: {} };
  s.dir = mkdtempSync(join(tmpdir(), 'lt-clear-data-'));
  s.env = () => ({ ...cleanEnv(), DB_PATH: join(s.dir, 'lt.db'), UPLOADS_PATH: join(s.dir, 'uploads'), BACKUPS_PATH: join(s.dir, 'backups'), JWT_SECRET, INSECURE_COOKIES: '1', NODE_ENV: 'test', LOG_LEVEL: 'error', UPDATE_CHECK: 'off', PUBLIC_API_ENABLED: '1' });
  s.boot = async () => {
    const port = await freePort();
    s.base = `http://127.0.0.1:${port}`;
    s.proc = spawn(process.execPath, ['index.js'], { cwd: serverDir, env: { ...s.env(), PORT: String(port) }, stdio: ['ignore', 'ignore', process.env.SRV_LOG ? 'inherit' : 'ignore'] });
    for (let i = 0; i < 300; i++) {
      try { if ((await fetch(s.base + '/api/auth/status')).ok) return; } catch { /* not up yet */ }
      await sleep(100);
    }
    throw new Error('server did not start');
  };
  s.stop = async () => { const p = s.proc; s.proc = null; if (p && p.exitCode == null && p.signalCode == null) await new Promise((r) => { p.once('exit', r); p.kill(); }); };
  s.call = async (who, method, path, body) => {
    const h = { 'Content-Type': 'application/json' };
    if (who) h.Authorization = `Bearer ${s.tok[who]}`;
    const r = await fetch(s.base + path, { method, headers: h, body: body == null ? undefined : JSON.stringify(body) });
    const t = await r.text(); let data; try { data = JSON.parse(t); } catch { data = t; }
    return { status: r.status, data };
  };
  s.ok = async (...a) => { const r = await s.call(...a); assert.ok(r.status < 300, `${a[1]} ${a[2]} -> ${r.status} ${JSON.stringify(r.data).slice(0, 200)}`); return r.data; };
  s.db = () => new (serverRequire('better-sqlite3'))(join(s.dir, 'lt.db'));
  s.sql = (fn) => { const d = s.db(); try { return fn(d); } finally { d.close(); } };
  s.sign = (id, username, role) => serverRequire('jsonwebtoken').sign({ id, username, role }, JWT_SECRET, { expiresIn: '1h' });
  s.setup = async () => {
    await s.boot();
    await s.ok(null, 'POST', '/api/auth/register', { username: 'admin', password: PW, full_name: 'Ada Admin' });
    s.tok.admin = (await s.ok(null, 'POST', '/api/auth/login', { username: 'admin', password: PW })).token;
    const lifter = (await s.ok('admin', 'POST', '/api/auth/register', { username: 'lifter', password: PW, full_name: 'Lee Lifter', role: 'member' })).user;
    const coach = (await s.ok('admin', 'POST', '/api/auth/register', { username: 'coach', password: PW, full_name: 'Cory Coach', role: 'trainer' })).user;
    s.ids.lifter = lifter.id; s.ids.coach = coach.id;
    s.tok.lifter = s.sign(lifter.id, 'lifter', lifter.role);
    s.tok.coach = s.sign(coach.id, 'coach', coach.role);
  };
  s.backup = async () => (await s.ok('admin', 'POST', '/api/full-backup')).filename;
  s.restore = async (filename) => s.ok('admin', 'POST', `/api/full-backup/${encodeURIComponent(filename)}/restore`);
  // A backup file, its database.json changed by `edit`, restored by upload.
  s.uploadRestore = async (zipPath, edit = () => {}) => {
    const AdmZip = serverRequire('adm-zip');
    const zip = new AdmZip(zipPath);
    const data = JSON.parse(zip.readAsText('database.json'));
    edit(data);
    zip.updateFile('database.json', Buffer.from(JSON.stringify(data)));
    const form = new FormData();
    form.append('backup', new Blob([zip.toBuffer()], { type: 'application/zip' }), 'backup.zip');
    const r = await fetch(s.base + '/api/full-backup/upload-restore', { method: 'POST', headers: { Authorization: `Bearer ${s.tok.admin}` }, body: form });
    assert.ok(r.ok, await r.text());
  };
  s.close = async () => { await s.stop(); rmSync(s.dir, { recursive: true, force: true }); };
  return s;
}

const TABLES = ['workout_log', 'cardio_log', 'body_stats_log', 'excused_days', 'ai_chat_history', 'body_stat_media', 'set_media'];
const fill = (d, user) => {
  d.prepare(`INSERT INTO workout_log (user_id, date, name) VALUES (?, '2026-05-01', 'W')`).run(user);
  d.prepare(`INSERT INTO cardio_log (user_id, date, activity, duration_min) VALUES (?, '2026-05-01', 'Run', 30)`).run(user);
  d.prepare(`INSERT INTO body_stats_log (user_id, date, stats) VALUES (?, '2026-05-01', '{"weight":80}')`).run(user);
  d.prepare(`INSERT INTO excused_days (user_id, date, reason) VALUES (?, '2026-05-02', 'travel')`).run(user);
  d.prepare(`INSERT INTO ai_chat_history (user_id, role, content) VALUES (?, 'user', 'hi')`).run(user);
  d.prepare(`INSERT INTO body_stat_media (user_id, date, url) VALUES (?, '2026-05-01', 'progress/none.jpg')`).run(user);
  d.prepare(`INSERT INTO set_media (user_id, date, url) VALUES (?, '2026-05-01', 'set-media/none.mp4')`).run(user);
  const p = d.prepare(`INSERT INTO programs (name, created_by, visibility) VALUES ('Mine', ?, 'shared')`).run(user).lastInsertRowid;
  d.prepare(`INSERT INTO workout_templates (program_id, name, exercises) VALUES (?, 'Day', '[]')`).run(p);
};
const left = (d, user) => [...TABLES.map((t) => d.prepare(`SELECT COUNT(*) AS n FROM ${t} WHERE user_id IS ?`).get(user).n),
  d.prepare(`SELECT COUNT(*) AS n FROM programs WHERE name = 'Mine' AND created_by IS ?`).get(user).n];
const kept = (d) => [d.prepare(`SELECT COUNT(*) AS n FROM programs WHERE name <> 'Mine'`).get().n, d.prepare(`SELECT COUNT(*) AS n FROM exercises`).get().n];

test('without accounts', { skip }, async () => {
  const s = server();
  try {
    await s.boot();
    s.sql((d) => { fill(d, null); d.prepare(`INSERT INTO exercises (name, source) VALUES ('Curl', 'custom')`).run(); });
    const before = s.sql(kept);
    assert.equal(before[0], 3, 'the starter programs');
    assert.equal((await s.call(null, 'DELETE', '/api/settings/clear-data')).status, 200);
    assert.deepEqual(s.sql((d) => left(d, null)), [0, 0, 0, 0, 0, 0, 0, 0]);
    assert.deepEqual(s.sql(kept), before, 'starter programs and exercises stay');
  } finally { await s.close(); }
});

test("with accounts, only the one's own", { skip }, async () => {
  const s = server();
  try {
    await s.setup();
    s.sql((d) => { fill(d, s.ids.lifter); fill(d, s.ids.coach); });
    await s.ok('lifter', 'DELETE', '/api/settings/clear-data');
    assert.deepEqual(s.sql((d) => left(d, s.ids.lifter)), [0, 0, 0, 0, 0, 0, 0, 0]);
    assert.deepEqual(s.sql((d) => left(d, s.ids.coach)), [1, 1, 1, 1, 1, 1, 1, 1], 'someone else keeps theirs');
    assert.equal((await s.call(null, 'DELETE', '/api/settings/clear-data')).status, 401, 'signed out: refused');
  } finally { await s.close(); }
});

test('on a phone without a server', { skip }, () => {
  const script = `
    const store = new Map(); globalThis.window = globalThis;
    globalThis.addEventListener ??= () => {}; globalThis.dispatchEvent = () => true;
    globalThis.document = { addEventListener() {}, visibilityState: 'visible' };
    globalThis.location = { origin: 'http://localhost', href: 'http://localhost/' };
    Object.defineProperty(globalThis, 'localStorage', { value: { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: k => store.delete(k), key: () => null, length: 0 }, configurable: true });
    const { getDb, dbRun, dbQuery } = await import('./src/lib/db-native.js'); await getDb();
    const { LtApiNative: api } = await import('./src/lib/api-native.js');
    await api.handle('PUT', '/api/workout/2026-05-01', { exercises: [] }, {});
    await api.handle('POST', '/api/cardio', { date: '2026-05-01', activity: 'Run', duration_min: 30 }, {});
    await api.handle('PUT', '/api/body-stats/2026-05-01', { stats: { weight: 80 } }, {});
    const p = await api.handle('POST', '/api/programs', { name: 'Mine' }, {});
    await dbRun("INSERT INTO workout_templates (program_id, name) VALUES (?, 'Day')", [p.id]);
    await dbRun("INSERT INTO programs (name, visibility) VALUES ('Starter', 'shared')", []);
    // Kept from a server the phone was connected to: by its account 5, and by none.
    await dbRun("INSERT INTO programs (name, visibility, created_by) VALUES ('Kept', 'private', 5)", []);
    await dbRun("INSERT INTO programs (name, visibility) VALUES ('Kept too', 'private')", []);
    await dbRun("INSERT INTO ai_chat_history (user_id, role, content) VALUES (1, 'user', 'hi')", []);
    await api.handle('POST', '/api/exercises', { name: 'Curl' }, {});
    const count = async () => { const o = {}; for (const t of ['workout_log', 'cardio_log', 'body_stats_log', 'ai_chat_history', 'workout_templates', 'programs', 'exercises']) o[t] = (await dbQuery('SELECT COUNT(*) AS n FROM ' + t, []))[0].n; return Object.values(o); };
    const before = await count();
    await api.handle('DELETE', '/api/settings/clear-data', null, {});
    console.log(JSON.stringify([before, await count()]));
    process.exit(0);
  `;
  const out = execFileSync(process.execPath, ['--import', './scripts/android-sync/register.mjs', '--input-type=module', '-e', script], { cwd: new URL('..', import.meta.url), encoding: 'utf8' });
  assert.deepEqual(JSON.parse(out.trim().split('\n').pop()), [[1, 1, 1, 1, 1, 4, 1], [0, 0, 0, 0, 0, 1, 1]]);
});

/**
 * What a full backup restore brings back, and what devices learn of it,
 * against the real server on a scratch database:
 *
 * - The order of a day's workouts (session_seq, issue #76).
 * - A coach note's set video, the moment in it, and the exercise it is on
 *   (coach_feedback media_id, media_time_sec, exercise_uuid).
 * - Coach messages, progress photos and set videos reach devices as
 *   restored: a row changed after the backup is sent again as it was, and
 *   one made after the backup is sent as deleted, so no device keeps it.
 *   The same for every table the pull lists rows of.
 * - API tokens, webhooks and pending invites survive the restore.
 * - A backup from before these columns restores.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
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
const JWT_SECRET = 'restore-gaps-test-0123456789abcdef01234567';
const serverDir = fileURLToPath(new URL('../server/', import.meta.url));

function server() {
  const s = { tok: {}, ids: {} };
  s.dir = mkdtempSync(join(tmpdir(), 'lt-restore-gaps-'));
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

const ex = (uuid, sets) => ({ uuid, exercise_id: null, name: 'Bench Press', sets: sets.map((u, i) => ({ uuid: u, reps: 5 + i, weight: 100 })) });

let S;
test.before(async () => {
  if (!ready) return;
  S = server();
  await S.setup();
});
test.after(async () => { await S?.close(); });

test("a day's workouts keep their order (session_seq)", { skip }, async () => {
  const u = S.ids.lifter, date = '2026-04-01';
  // Three sessions, their order not the order they were made in (a phone
  // that sends session_seq with a session made offline).
  const ids = S.sql((d) => [2, 0, 1].map((seq, i) => d.prepare(
    `INSERT INTO workout_log (user_id, date, name, exercises, session_seq) VALUES (?, ?, ?, '[]', ?)`,
  ).run(u, date, `Session ${i}`, seq).lastInsertRowid));
  const order = async () => (await S.ok('lifter', 'GET', `/api/workout/${date}/sessions`)).sessions.map((w) => w.name);
  const before = await order();
  assert.deepEqual(before, ['Session 1', 'Session 2', 'Session 0']);
  const filename = await S.backup();
  await S.restore(filename);
  assert.deepEqual(S.sql((d) => ids.map((id) => d.prepare('SELECT session_seq FROM workout_log WHERE id = ?').get(id).session_seq)), [2, 0, 1]);
  assert.deepEqual(await order(), before, 'the same order after the restore');
});

test("a coach note keeps its set video, the moment in it, and its exercise", { skip }, async () => {
  const { lifter, coach } = S.ids;
  const row = S.sql((d) => {
    const w = d.prepare(`INSERT INTO workout_log (user_id, date, name, exercises) VALUES (?, '2026-04-02', 'Video Day', ?)`).run(lifter, JSON.stringify([ex('fe1', ['fs1'])])).lastInsertRowid;
    const m = d.prepare(`INSERT INTO set_media (user_id, workout_id, date, exercise_uuid, set_uuid, url, mime) VALUES (?, ?, '2026-04-02', 'fe1', 'fs1', 'set-media/x.mp4', 'video/mp4')`).run(lifter, w).lastInsertRowid;
    const f = d.prepare(`INSERT INTO coach_feedback (trainer_id, member_id, workout_id, exercise_idx, note, media_id, media_time_sec, exercise_uuid) VALUES (?, ?, ?, 0, 'Knees out at 0:04', ?, 4.5, 'fe1')`).run(coach, lifter, w, m).lastInsertRowid;
    return d.prepare('SELECT id, media_id, media_time_sec, exercise_uuid FROM coach_feedback WHERE id = ?').get(f);
  });
  const filename = await S.backup();
  await S.restore(filename);
  assert.deepEqual(S.sql((d) => d.prepare('SELECT id, media_id, media_time_sec, exercise_uuid FROM coach_feedback WHERE id = ?').get(row.id)), row);
});

// A pairing and its conversation, as the coaching routes keep them.
function pairUp() {
  const { lifter, coach } = S.ids;
  return S.sql((d) => {
    const existing = d.prepare(`SELECT id FROM coach_clients WHERE coach_id = ? AND client_id = ? AND status = 'active'`).get(coach, lifter);
    if (existing) return existing.id;
    const id = d.prepare(`INSERT INTO coach_clients (coach_id, client_id, status, responded_at) VALUES (?, ?, 'active', datetime('now'))`).run(coach, lifter).lastInsertRowid;
    d.prepare('UPDATE users SET trainer_id = ? WHERE id = ?').run(coach, lifter);
    return id;
  });
}
const say = (pairing, sender, uuid, body) => S.sql((d) => d.prepare(
  `INSERT INTO coach_messages (uuid, pairing_id, sender_id, body) VALUES (?, ?, ?, ?)`,
).run(uuid, pairing, sender, body).lastInsertRowid);

test('coach messages: a phone and the web get the restored conversation', { skip }, async () => {
  const { lifter, coach } = S.ids;
  const pairing = pairUp();
  say(pairing, coach, 'm-kept', 'Good week');
  say(pairing, lifter, 'm-edited', 'Thanks coach');
  await sleep(1100); // a phone's cursor is later than the backup's rows
  const filename = await S.backup();
  // After the backup: one message deleted, one sent.
  await S.ok('lifter', 'DELETE', '/api/coaching/messages/m-edited');
  say(pairing, coach, 'm-after', 'Sent after the backup');
  const pull = async (since) => S.ok('lifter', 'GET', `/api/sync/pull?coaching=1${since ? `&since=${encodeURIComponent(since)}` : ''}`);
  const cursor = (await pull()).server_time;
  const webCursor = (await S.ok('lifter', 'GET', `/api/coaching/pairings/${pairing}/messages`)).server_time;
  await sleep(1100);
  await S.restore(filename);

  const live = S.sql((d) => d.prepare('SELECT uuid, body, deleted_at FROM coach_messages WHERE pairing_id = ? ORDER BY id').all(pairing));
  assert.deepEqual(live.filter((m) => !m.deleted_at).map((m) => m.uuid), ['m-kept', 'm-edited'], 'the server holds the backup');
  for (const got of [(await pull(cursor)).coach_messages, (await S.ok('lifter', 'GET', `/api/coaching/pairings/${pairing}/messages?since=${encodeURIComponent(webCursor)}`)).messages]) {
    const byUuid = Object.fromEntries(got.map((m) => [m.uuid, m]));
    assert.equal(byUuid['m-edited']?.body, 'Thanks coach', 'the message deleted after the backup comes back to the device');
    assert.ok(!byUuid['m-edited'].deleted_at);
    assert.ok(byUuid['m-after'], 'the message sent after the backup reaches the device');
    assert.ok(byUuid['m-after'].deleted_at, 'as deleted');
    assert.equal(byUuid['m-after'].body, null);
  }
  // Read, unread and the conversation itself are as backed up.
  assert.equal((await S.ok('lifter', 'GET', `/api/coaching/pairings/${pairing}/messages`)).messages.filter((m) => !m.deleted_at).length, 2);
});

test('progress photos and set videos: devices get the restored rows', { skip }, async () => {
  const u = S.ids.lifter;
  const [photoKept, clipKept] = S.sql((d) => [
    d.prepare(`INSERT INTO body_stat_media (user_id, date, url, created_at) VALUES (?, '2026-04-03', 'progress/a.jpg', datetime('now'))`).run(u).lastInsertRowid,
    d.prepare(`INSERT INTO set_media (user_id, date, url, created_at) VALUES (?, '2026-04-03', 'set-media/a.mp4', datetime('now'))`).run(u).lastInsertRowid,
  ]);
  await sleep(1100); // a phone's cursor is later than the backup's rows
  const filename = await S.backup();
  // After the backup: the kept ones deleted, new ones added.
  const [photoNew, clipNew] = S.sql((d) => {
    d.prepare(`UPDATE body_stat_media SET deleted_at = datetime('now') WHERE id = ?`).run(photoKept);
    d.prepare(`UPDATE set_media SET deleted_at = datetime('now') WHERE id = ?`).run(clipKept);
    return [
      d.prepare(`INSERT INTO body_stat_media (user_id, date, url, created_at) VALUES (?, '2026-04-04', 'progress/b.jpg', datetime('now'))`).run(u).lastInsertRowid,
      d.prepare(`INSERT INTO set_media (user_id, date, url, created_at) VALUES (?, '2026-04-04', 'set-media/b.mp4', datetime('now'))`).run(u).lastInsertRowid,
    ];
  });
  const cursor = (await S.ok('lifter', 'GET', '/api/sync/pull')).server_time;
  await sleep(1100);
  await S.restore(filename);
  const p = await S.ok('lifter', 'GET', `/api/sync/pull?since=${encodeURIComponent(cursor)}`);
  const find = (list, id) => list.find((r) => r.id === id);
  assert.ok(find(p.body_stat_media, photoKept) && !find(p.body_stat_media, photoKept).deleted_at, 'the photo deleted after the backup comes back to devices');
  assert.ok(find(p.set_media, clipKept) && !find(p.set_media, clipKept).deleted_at, 'the video deleted after the backup comes back to devices');
  assert.ok(find(p.body_stat_media, photoNew)?.deleted_at, 'the photo added after the backup is sent as deleted');
  assert.ok(find(p.set_media, clipNew)?.deleted_at, 'the video added after the backup is sent as deleted');
  // And on the server they are as backed up.
  assert.deepEqual(S.sql((d) => d.prepare('SELECT id FROM body_stat_media WHERE deleted_at IS NULL ORDER BY id').all().map((r) => r.id)), [photoKept]);
  assert.deepEqual(S.sql((d) => d.prepare('SELECT id FROM set_media WHERE deleted_at IS NULL AND date >= ? ORDER BY id').all('2026-04-03').map((r) => r.id)), [clipKept]);
});

test('every row a device pulls that the restore took away is sent as gone', { skip }, async () => {
  const u = S.ids.lifter;
  const filename = await S.backup();
  // Made after the backup, one of each.
  await S.ok('lifter', 'PUT', '/api/workout/2026-04-10', { name: 'After Day', exercises: [ex('ga', ['gs'])] });
  const made = S.sql((d) => {
    const ins = (sql, ...a) => d.prepare(sql).run(...a).lastInsertRowid;
    const prog = ins('INSERT INTO programs (name, created_by) VALUES (?, ?)', 'After Program', u);
    return {
      workout_log: d.prepare(`SELECT id FROM workout_log WHERE date = '2026-04-10'`).get().id,
      exercises: ins('INSERT INTO exercises (name, is_global, created_by) VALUES (?, 0, ?)', 'After Curl', u),
      programs: prog,
      workout_templates: ins('INSERT INTO workout_templates (program_id, name, exercises) VALUES (?, ?, ?)', prog, 'After Day', '[]'),
      program_assignments: ins('INSERT INTO program_assignments (program_id, assigned_to, assigned_by) VALUES (?, ?, ?)', prog, u, u),
      body_stats_log: ins('INSERT INTO body_stats_log (user_id, date, stats) VALUES (?, ?, ?)', u, '2026-04-10', '{"weight":81}'),
      ai_chat_history: ins('INSERT INTO ai_chat_history (user_id, role, content) VALUES (?, ?, ?)', u, 'user', 'after'),
      excused_days: ins(`INSERT INTO excused_days (user_id, date, reason) VALUES (?, '2026-04-11', 'sick')`, u),
      body_stat_media: ins(`INSERT INTO body_stat_media (user_id, date, url) VALUES (?, '2026-04-10', 'progress/c.jpg')`, u),
      set_media: ins(`INSERT INTO set_media (user_id, date, url) VALUES (?, '2026-04-10', 'set-media/c.mp4')`, u),
    };
  });
  const cursor = (await S.ok('lifter', 'GET', '/api/sync/pull')).server_time;
  await sleep(1100);
  await S.restore(filename);
  const p = await S.ok('lifter', 'GET', `/api/sync/pull?since=${encodeURIComponent(cursor)}`);
  for (const [t, id] of Object.entries(made)) {
    const rows = (p[t] || []).filter((r) => r.id === id);
    assert.ok(rows.length && rows.every((r) => r.deleted_at), `${t}: the row made after the backup is sent as gone`);
  }
  for (const [t, id] of Object.entries(made)) {
    assert.equal(S.sql((d) => d.prepare(`SELECT COUNT(*) AS n FROM ${t} WHERE id = ? AND deleted_at IS NULL`).get(id).n), 0, `${t}: not alive on the server`);
  }
});

test('API tokens, webhooks and pending invites survive a restore', { skip }, async () => {
  const u = S.ids.lifter;
  const made = await S.ok('admin', 'POST', '/api/admin/api-tokens', { name: 'Home Assistant', scopes: ['mcp:read'], password: PW });
  assert.ok(made.raw);
  S.sql((d) => {
    d.prepare(`INSERT INTO webhooks (user_id, url, secret_encrypted, events, enabled) VALUES (?, 'https://example.com/hook', 'x', '["workout.logged"]', 1)`).run(u);
    d.prepare(`INSERT INTO invite_tokens (token, email, role, created_by, expires_at) VALUES ('inv-1', 'new@example.com', 'member', ?, datetime('now', '+7 days'))`).run(S.ids.lifter);
  });
  const before = S.sql((d) => ({
    tokens: d.prepare('SELECT id, user_id, name, token_hash, scopes FROM api_tokens ORDER BY id').all(),
    hooks: d.prepare('SELECT id, user_id, url, secret_encrypted, events, enabled FROM webhooks ORDER BY id').all(),
    invites: d.prepare('SELECT token, email, role, created_by, expires_at, used FROM invite_tokens ORDER BY token').all(),
  }));
  const filename = await S.backup();
  await S.restore(filename);
  const after = S.sql((d) => ({
    tokens: d.prepare('SELECT id, user_id, name, token_hash, scopes FROM api_tokens ORDER BY id').all(),
    hooks: d.prepare('SELECT id, user_id, url, secret_encrypted, events, enabled FROM webhooks ORDER BY id').all(),
    invites: d.prepare('SELECT token, email, role, created_by, expires_at, used FROM invite_tokens ORDER BY token').all(),
  }));
  assert.deepEqual(after, before);
  // The token still signs in.
  const r = await fetch(S.base + '/api/v1/workouts/recent', { headers: { Authorization: `Bearer ${made.raw}` } });
  assert.equal(r.status, 200);
});

test('a backup from before these columns restores', { skip }, async () => {
  const filename = await S.backup();
  await S.uploadRestore(join(S.dir, 'backups', filename), (data) => {
    for (const w of data.workout_log) delete w.session_seq;
    for (const f of data.coach_feedback) { delete f.media_id; delete f.media_time_sec; delete f.exercise_uuid; }
    delete data.api_tokens; delete data.webhooks;
  });
  assert.equal(S.sql((d) => d.prepare('SELECT COUNT(*) AS n FROM workout_log WHERE session_seq != 0').get().n), 0);
  assert.ok(S.sql((d) => d.prepare('SELECT COUNT(*) AS n FROM coach_feedback').get().n) >= 1);
});

test('an email not confirmed yet is still unconfirmed after a restore', { skip }, async () => {
  const u = S.ids.lifter;
  const row = { user_id: u, email: 'new@example.com', previous_email: 'old@example.com', changed_at: 1767225600000 };
  S.sql((d) => {
    d.prepare('UPDATE users SET email = ? WHERE id = ?').run(row.email, u);
    d.prepare('INSERT INTO user_email_changes (user_id, email, previous_email, changed_at) VALUES (@user_id, @email, @previous_email, @changed_at)').run(row);
  });
  const filename = await S.backup();
  const held = () => S.sql((d) => d.prepare('SELECT * FROM user_email_changes').all());
  S.sql((d) => d.prepare('DELETE FROM user_email_changes').run());
  await S.restore(filename);
  // Whether it was confirmed is kept too: here, not yet.
  const kept = { ...row, confirmed_at: null, confirmed_email: null };
  assert.deepEqual(held(), [kept]);
  await S.restore(filename);
  assert.deepEqual(held(), [kept], 'once');
  // One it has confirmed comes back confirmed: still the account's own word for its email.
  S.sql((d) => d.prepare('UPDATE user_email_changes SET confirmed_at = 1767225700000, confirmed_email = email').run());
  const confirmed = await S.backup();
  S.sql((d) => d.prepare('DELETE FROM user_email_changes').run());
  await S.restore(confirmed);
  assert.deepEqual(held(), [{ ...row, confirmed_at: 1767225700000, confirmed_email: row.email }]);
  S.sql((d) => d.prepare('UPDATE user_email_changes SET confirmed_at = NULL, confirmed_email = NULL').run());
  // A backup from before it was kept has none, and still restores.
  await S.uploadRestore(join(S.dir, 'backups', filename), (data) => { delete data.user_email_changes; });
  assert.deepEqual(held(), []);
});

// Every table is in the backup and every column comes back, so a column or
// table added later can't go missing from a restore without this failing.
// Left out on purpose: updated_at where the restore leaves it to the
// trigger (now), so devices pull the rows again; users.trainer_id, set by
// a second pass, and users.session_version, kept by keepSessionVersions
// (lib/session-version.js); and short-lived or server-kept tables.
// Minutes-to-days state: sign-in hand-offs, link grants
// (lib/link-grant.js), replay keys of creates (lib/create-keys.js),
// which sessions Sign Out ended (lib/ended-sessions.js), and the server's
// own deletion records.
const NOT_BACKED_UP = new Set(['oauth_state', 'sync_deletions', 'create_keys', 'oidc_link_grants', 'ended_sessions']);
const NOT_RESTORED = new Set([...NOT_BACKED_UP, 'password_reset_tokens']);
const LEFT_TO_TRIGGER = {
  updated_at: ['ai_chat_history', 'body_stats_log', 'excused_days', 'exercises', 'program_assignments', 'programs', 'user_settings', 'workout_log', 'workout_templates', 'body_stat_media', 'set_media'],
  trainer_id: ['users'],
  session_version: ['users'],
};
test('every table is backed up and every column restored', { skip }, async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('../server/routes/full-backup.js', import.meta.url), 'utf8');
  const dump = src.slice(src.indexOf('function dumpDatabase'));
  const restore = src.slice(src.indexOf('function restoreFromZip'), src.indexOf('function dumpDatabase'));
  const written = {};
  for (const m of restore.matchAll(/INSERT(?:\s+OR\s+\w+)?\s+INTO\s+(\w+)\s*\(([^)]*)\)/g)) {
    for (const c of m[2].split(',').map((x) => x.trim()).filter(Boolean)) (written[m[1]] ||= new Set()).add(c);
  }
  // _insertKnown writes every column the table has now.
  for (const m of restore.matchAll(/_insertKnown\('(\w+)'/g)) written[m[1]] = { has: () => true };
  const tables = S.sql((d) => d.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`).all().map((r) => r.name));
  for (const t of tables) {
    if (NOT_BACKED_UP.has(t)) continue;
    assert.match(dump, new RegExp(`\\b${t}:`), `${t} is in the backup`);
    if (NOT_RESTORED.has(t)) continue;
    assert.ok(written[t], `${t} is restored`);
    for (const { name } of S.sql((d) => d.prepare(`PRAGMA table_info(${t})`).all())) {
      if (LEFT_TO_TRIGGER[name]?.includes(t)) continue;
      assert.ok(written[t].has(name), `${t}.${name} is restored`);
    }
  }
});

test('a backup with accounts restored on a server without them keeps nothing of that server', { skip }, async () => {
  const S1 = server();
  try {
    await S1.boot();
    // Without accounts: a progress photo and a set video of the one user.
    S1.sql((d) => {
      d.prepare(`INSERT INTO body_stat_media (id, user_id, date, url) VALUES (9001, NULL, '2026-04-20', 'progress/solo.jpg')`).run();
      d.prepare(`INSERT INTO set_media (id, user_id, date, url) VALUES (9001, NULL, '2026-04-20', 'set-media/solo.mp4')`).run();
    });
    await S1.uploadRestore(join(S.dir, 'backups', await S.backup()));
    // Not put back as deleted rows with no account, which a start-up would
    // hand to one of the restored accounts.
    assert.equal(S1.sql((d) => d.prepare(`SELECT COUNT(*) AS n FROM body_stat_media WHERE url = 'progress/solo.jpg'`).get().n), 0);
    assert.equal(S1.sql((d) => d.prepare(`SELECT COUNT(*) AS n FROM set_media WHERE url = 'set-media/solo.mp4'`).get().n), 0);
  } finally { await S1.close(); }
});

test("restored on a server with its own library, workouts still name their own exercises", { skip }, async () => {
  const lib = (d, id, name, ext, global = 1) => d.prepare(`INSERT INTO exercises (id, name, source, external_id, is_global) VALUES (?, ?, ?, ?, ?)`).run(id, name, global ? 'wger' : 'custom', ext, global);
  const uid = S.ids.lifter;
  S.sql((d) => {
    lib(d, 7001, 'Library Squat', 501); lib(d, 7002, 'Library Row', 502); lib(d, 7003, 'My Curl', null, 0); lib(d, 7004, 'Library Dip', 504);
    const entries = JSON.stringify([7001, 7002, 7003, 7004].map((id) => ({ uuid: `lib${id}`, exercise_id: id, name: 'x', sets: [] })));
    d.prepare(`INSERT INTO workout_log (user_id, date, name, exercises) VALUES (?, '2026-05-01', 'Library Day', ?)`).run(uid, entries);
    const p = d.prepare(`INSERT INTO programs (name, created_by) VALUES ('Library Plan', ?)`).run(uid).lastInsertRowid;
    d.prepare(`INSERT INTO workout_templates (program_id, name, exercises) VALUES (?, 'Library Day', ?)`).run(p, entries);
    const put = d.prepare(`INSERT OR REPLACE INTO user_settings (user_id, key, value) VALUES (?, ?, ?)`);
    put.run(uid, 'favoriteExercises', '[7003,7001]'); put.run(uid, 'restPerExercise', '{"7003":90,"7002":60}');
  });
  let zip;
  const names = (s) => s.sql((d) => {
    const nameOf = (id) => d.prepare('SELECT name FROM exercises WHERE id = ?').get(id)?.name;
    const of = (table) => JSON.parse(d.prepare(`SELECT exercises FROM ${table} WHERE name = 'Library Day'`).get().exercises).map((e) => nameOf(e.exercise_id));
    const setting = (key) => JSON.parse(d.prepare('SELECT value FROM user_settings WHERE user_id = ? AND key = ?').get(uid, key).value);
    return { log: of('workout_log'), day: of('workout_templates'), fav: setting('favoriteExercises').map(nameOf), rest: Object.fromEntries(Object.entries(setting('restPerExercise')).map(([id, v]) => [nameOf(id), v])) };
  });
  // One imported long ago, without its catalog's id.
  S.sql((d) => d.prepare('UPDATE exercises SET external_id = NULL WHERE id = 7004').run());
  const mine = ['Library Squat', 'Library Row', 'My Curl', 'Library Dip'];
  const want = { log: mine, day: mine, fav: ['My Curl', 'Library Squat'], rest: { 'My Curl': 90, 'Library Row': 60 } };
  assert.deepEqual(names(S), want);
  zip = join(S.dir, 'backups', await S.backup());

  const S1 = server();
  try {
    await S1.boot();
    // Imported in another order there; 7002 and 7003 are something else.
    S1.sql((d) => { lib(d, 7002, 'Library Squat', 501); lib(d, 7003, 'Other Lift', 599); lib(d, 7001, 'Library Row', 502); lib(d, 7009, 'Library Dip', 504); });
    await S1.uploadRestore(zip);
    assert.deepEqual(names(S1), want);
    const count = () => S1.sql((d) => d.prepare('SELECT COUNT(*) AS n FROM exercises').get().n);
    const before = count();
    assert.equal(S1.sql((d) => d.prepare(`SELECT COUNT(*) AS n FROM exercises WHERE name = 'Library Dip'`).get().n), 1, 'known by its name too');
    assert.equal(S1.sql((d) => d.prepare('SELECT name FROM exercises WHERE id = 7003').get().name), 'Other Lift', "that server's own library stays");
    S1.tok.admin = S.tok.admin;
    await S1.uploadRestore(zip);
    assert.deepEqual(names(S1), want, 'the same after a second restore');
    assert.equal(count(), before, 'which adds nothing');
  } finally { await S1.close(); }

  // Back on the server it came from, nothing moves, renamed or not.
  S.sql((d) => d.prepare(`UPDATE exercises SET name = 'Renamed Dip' WHERE id = 7004`).run());
  const ids = () => S.sql((d) => d.prepare(`SELECT exercises FROM workout_log WHERE name = 'Library Day'`).get().exercises);
  const idsBefore = ids();
  await S.uploadRestore(zip);
  assert.equal(ids(), idsBefore);
});

test('a library cleared and imported again stays whole on another server', { skip }, async () => {
  // The first import, from before exercises kept their catalog's id, was
  // cleared; the second is the one in use, with the user's tips.
  S.sql((d) => {
    const put = d.prepare(`INSERT INTO exercises (id, name, source, external_id, is_global, tips, deleted_at) VALUES (?, ?, 'free-db', ?, 1, ?, ?)`);
    for (let i = 0; i < 5; i++) { put.run(8000 + i, `Again ${i}`, null, null, '2026-01-01 00:00:00'); put.run(8100 + i, `Again ${i}`, 900 + i, 'mine', null); }
    d.prepare(`INSERT INTO workout_log (user_id, date, name, exercises) VALUES (?, '2026-05-02', 'Again Day', '[{"uuid":"ag1","exercise_id":8101,"name":"x","sets":[]}]')`).run(S.ids.lifter);
  });
  const zip = join(S.dir, 'backups', await S.backup());
  const check = async (prepare) => {
    const S1 = server();
    try {
      await S1.boot();
      S1.sql(prepare);
      await S1.uploadRestore(zip);
      return S1.sql((d) => {
        const id = JSON.parse(d.prepare(`SELECT exercises FROM workout_log WHERE name = 'Again Day'`).get().exercises)[0].exercise_id;
        return { live: d.prepare(`SELECT COUNT(*) AS n FROM exercises WHERE name LIKE 'Again %' AND deleted_at IS NULL AND tips = 'mine'`).get().n, used: d.prepare('SELECT name, tips, deleted_at FROM exercises WHERE id = ?').get(id) };
      });
    } finally { await S1.close(); }
  };
  const want = { live: 5, used: { name: 'Again 1', tips: 'mine', deleted_at: null } };
  assert.deepEqual(await check(() => {}), want, 'an empty server');
  assert.deepEqual(await check((d) => { for (let i = 0; i < 5; i++) d.prepare(`INSERT INTO exercises (id, name, source, is_global, created_at, deleted_at) VALUES (?, ?, 'free-db', 1, '2026-01-02 00:00:00', '2026-02-02 00:00:00')`).run(8100 + i, `Again ${i}`); }), want, 'one with a cleared library of its own');
});

test('a library cleared or edited after the backup comes back as it was', { skip }, async () => {
  S.sql((d) => d.prepare(`INSERT INTO exercises (id, name, source, external_id, is_global, tips) VALUES (8200, 'Cleared Lift', 'wger', 8200, 1, 'my tip')`).run());
  const zip = join(S.dir, 'backups', await S.backup());
  const row = (s, id) => s.sql((d) => d.prepare('SELECT name, tips, deleted_at FROM exercises WHERE id = ?').get(id));
  const want = { name: 'Cleared Lift', tips: 'my tip', deleted_at: null };
  S.sql((d) => d.prepare(`UPDATE exercises SET deleted_at = datetime('now'), tips = 'later' WHERE id = 8200`).run());
  await S.uploadRestore(zip);
  assert.deepEqual(row(S, 8200), want, 'on the same server');
  const S1 = server();
  try {
    await S1.boot();
    S1.sql((d) => d.prepare(`INSERT INTO exercises (id, name, source, external_id, is_global, deleted_at) VALUES (55001, 'Cleared Lift', 'wger', 8200, 1, datetime('now'))`).run());
    await S1.uploadRestore(zip);
    assert.deepEqual(row(S1, 55001), want, 'on another one, under its id there');
  } finally { await S1.close(); }
});

test("a library cleared in the backup stays in use on another server that has the same ids", { skip }, async () => {
  const put = (s, created, deleted) => s.sql((d) => d.prepare(`INSERT INTO exercises (id, name, source, external_id, is_global, created_at, deleted_at) VALUES (8300, 'Kept Lift', 'wger', 8300, 1, ?, ?)`).run(created, deleted));
  put(S, '2026-01-01 00:00:00', '2026-02-01 00:00:00');
  const zip = join(S.dir, 'backups', await S.backup());
  const S1 = server();
  try {
    await S1.boot();
    put(S1, '2026-03-01 00:00:00', null);
    await S1.uploadRestore(zip);
    assert.equal(S1.sql((d) => d.prepare('SELECT deleted_at FROM exercises WHERE id = 8300').get()).deleted_at, null);
  } finally { await S1.close(); }
});

test("a file that isn't LiftTrace's, or is damaged, changes nothing", { skip }, async () => {
  const AdmZip = serverRequire('adm-zip');
  const S1 = server();
  try {
    await S1.setup();
    const all = () => S1.sql((d) => d.prepare('SELECT username FROM users ORDER BY id').all().map((u) => u.username));
    const before = all();
    const send = async (zip) => {
      const form = new FormData();
      form.append('backup', new Blob([zip]), 'b.zip');
      const r = await fetch(S1.base + '/api/full-backup/upload-restore', { method: 'POST', headers: { Authorization: `Bearer ${S1.tok.admin}` }, body: form });
      return [r.status, (await r.json()).error];
    };
    const other = new AdmZip();
    other.addFile('database.json', Buffer.from(JSON.stringify({ users: [{ id: 1, username: 'x', password_hash: 'x', full_name: null, nickname: null, email: null, birthday: null, gender: null, avatar_url: null, role: 'admin', created_at: '2026-01-01' }], notes: [], recipes: [], app_config: [] })));
    const answer = await send(other.toBuffer());
    assert.deepEqual(all(), before, 'the accounts stay');
    assert.deepEqual(answer, [400, 'This is not a LiftTrace backup. Nothing was changed.']);

    // A picture whose bytes no longer match their checksum.
    const zip = new AdmZip(join(S1.dir, 'backups', await S1.backup()));
    const data = JSON.parse(zip.readAsText('database.json'));
    zip.updateFile('database.json', Buffer.from(JSON.stringify({ ...data, users: data.users.slice(0, 1) })));
    const mark = Buffer.from('PICTURE-BYTES-PICTURE-BYTES');
    zip.addFile('images/a.jpg', mark);
    zip.getEntry('images/a.jpg').header.method = 0;
    const bytes = zip.toBuffer();
    const at = bytes.indexOf(mark);
    assert.ok(at > 0, 'stored as it is');
    bytes[at] ^= 0xff;
    assert.equal((await send(bytes))[0], 500);
    assert.deepEqual(all(), before);
  } finally { await S1.close(); }
});

test('a sign-in provider comes back from a backup made before its newer columns', { skip }, async () => {
  S.sql((d) => d.prepare(`INSERT INTO oidc_providers (issuer_url, client_id, redirect_uris, display_name) VALUES ('https://idp.example.com', 'lt', '[]', 'Old IdP')`).run());
  const zip = join(S.dir, 'backups', await S.backup());
  await S.uploadRestore(zip, (data) => { for (const p of data.oidc_providers) { delete p.logo_url; delete p.request_timeout_ms; } });
  assert.equal(S.sql((d) => d.prepare('SELECT display_name FROM oidc_providers').get())?.display_name, 'Old IdP');
});

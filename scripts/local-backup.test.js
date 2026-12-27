/**
 * The Android app's own backup, without a server: everything it keeps comes
 * back, through the app's real code (local-backup.js, db-native.js) on the
 * SQLite shim from scripts/android-sync.
 *
 * - Every local table is in the backup, or listed here with the reason.
 * - A round trip brings back every row and setting; twice adds nothing.
 * - An older backup restores, one that can't be read changes nothing.
 * - No key or password is in the file.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const LEFT_OUT = {
  coach_messages: 'only with a server, which keeps them',
  sync_meta: "this phone's sync bookkeeping",
  sync_queue: 'changes on their way to a server: none without one',
  id_remap: 'empty outside one sync transaction',
};
const TABLES = [...read('src/lib/local-backup.js').match(/const TABLES = \[([\s\S]*?)\n\];/)[1].matchAll(/^\s*'([a-z_]+)'/gm)].map((m) => m[1]);

test('every table on the phone is in its backup', () => {
  const schema = new Set([...read('src/lib/db-native.js').matchAll(/CREATE TABLE IF NOT EXISTS (\w+) \(/g)].map((m) => m[1]));
  assert.ok(schema.size > 15, 'found the schema');
  for (const t of schema) {
    assert.notEqual(TABLES.includes(t), t in LEFT_OUT, `${t}: add it to TABLES in src/lib/local-backup.js, or to LEFT_OUT here with a reason`);
  }
});

test('a phone without a server can make a backup and restore one', () => {
  const page = read('src/components/settings/SettingsBackup.svelte');
  assert.match(page, /await exportBackup\(\)/);
  assert.match(page, /await importBackup\(/);
});

let sqliteOk = true;
try { createRequire(new URL('../server/package.json', import.meta.url))('better-sqlite3'); } catch { sqliteOk = false; }

test('a backup brings back everything the phone had', { skip: !sqliteOk }, () => {
  const script = `
    const store = new Map();
    globalThis.window = globalThis;
    globalThis.addEventListener ??= () => {}; globalThis.removeEventListener ??= () => {}; globalThis.dispatchEvent = () => true;
    globalThis.document = { addEventListener() {}, visibilityState: 'visible' };
    globalThis.location = { origin: 'http://localhost', href: 'http://localhost/' };
    Object.defineProperty(globalThis, 'localStorage', { value: { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: k => store.delete(k), key: i => [...store.keys()][i] ?? null, get length() { return store.size; } }, configurable: true });
    const { Filesystem } = await import('@capacitor/filesystem');
    const files = new Map([['lifttrace-uploads/a.jpg', 'QUJD']]);
    Filesystem.readdir = async ({ path }) => ({ files: [...files.keys()].filter(f => f.startsWith(path + '/')).map(f => ({ name: f.slice(path.length + 1) })) });
    Filesystem.readFile = async ({ path }) => ({ data: files.get(path) });
    Filesystem.writeFile = async ({ path, data }) => { if (globalThis.full) throw new Error('No space left'); files.set(path, data); return { uri: 'file:///' + path }; };
    const { getDb, dbQuery, dbRun } = await import('./src/lib/db-native.js');
    const { buildBackup, importBackup } = await import('./src/lib/local-backup.js');
    const { DB } = await import('./src/lib/db.js');
    await getDb();
    const TABLES = ${JSON.stringify(TABLES)};
    const wipe = async () => { for (const t of TABLES) await dbRun('DELETE FROM ' + t, []); };
    const all = async () => { const o = {}; for (const t of TABLES) o[t] = (await dbQuery('SELECT * FROM ' + t, [])).sort((a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1)); return JSON.stringify(o); };
    await wipe();
    for (const t of TABLES) {
      const cols = await dbQuery('PRAGMA table_info(' + t + ')', []);
      for (const n of [1, 2]) {
        const v = cols.map(c => (/INT|REAL/i.test(c.type) ? n : c.name === 'exercises' ? '[{"uuid":"u' + n + '"}]' : c.name + n));
        await dbRun('INSERT INTO ' + t + ' (' + cols.map(c => c.name) + ') VALUES (' + cols.map(() => '?') + ')', v);
      }
    }
    const put = (k, v) => dbRun('INSERT OR REPLACE INTO user_settings (user_id, key, value) VALUES (1, ?, ?)', [k, JSON.stringify(v)]);
    await put('weightUnit', 'kg'); await put('aiApiKey', 'SECRET-1');
    // A row kept by a Disconnect: its id is in block 3.
    await dbRun('UPDATE cardio_log SET id = -5003700000000002 WHERE id = 2', []);
    DB.setSetting('weightUnit', 'kg'); DB.setSetting('favoriteExercises', [1, 2]);
    DB.setSetting('aiApiKey', 'SECRET-1'); DB.setSetting('radioToken', 'SECRET-2'); DB.setSetting('localBackupSchedule', 'daily');
    const had = await all();
    const json = JSON.stringify(await buildBackup());
    const out = { secrets: /SECRET|localBackup|aiApiKey/.test(json), counts: Object.values(JSON.parse(had)).map(r => r.length) };

    // Changed since: rows gone, one added, a deletion made, settings changed.
    await dbRun('DELETE FROM workout_log', []); await dbRun('DELETE FROM cardio_log', []);
    await dbRun("INSERT INTO workout_tombstones (user_id, date, workout_id, kind, ex_uuid, uuid) VALUES (1, 'date1', 1, 'exercise', '', 'u1')", []);
    DB.setSetting('weightUnit', 'lbs'); DB.setSetting('restDuration', 90); DB.setSetting('localBackupSchedule', 'weekly');
    files.clear();
    await importBackup(json);
    out.back = (await all()) === had;
    out.block = (await dbQuery("SELECT value FROM sync_meta WHERE key = 'id_block'", []))[0].value;
    out.file = files.get('lifttrace-uploads/a.jpg');
    out.settings = ['weightUnit', 'favoriteExercises', 'restDuration', 'aiApiKey', 'localBackupSchedule'].map(k => DB.getSetting(k, null));
    await importBackup(json);
    out.twice = (await all()) === had;

    // Not a backup, one with a row that can't be stored, a full phone: nothing changes.
    const bad = JSON.parse(json); bad.tables.cardio_log[1].activity = null;
    const refused = async (x) => { try { await importBackup(x); return 'restored'; } catch (e) { return e.code === 'NOT_A_BACKUP' ? e.code : 'error'; } };
    out.refused = [await refused('PK not json'), await refused('{"app":"lifttrace"}'), await refused(bad)];
    globalThis.full = true; out.refused.push(await refused(json)); globalThis.full = false;
    out.kept = (await all()) === had;

    // From before cardio, deletions, origins and settings were in it, and
    // with a column this version doesn't have.
    const old = JSON.parse(json);
    for (const t of ['cardio_log', 'workout_tombstones', 'row_origin']) delete old.tables[t];
    old.tables.user_settings.push({ user_id: 1, key: 'radioPassword', value: '"SECRET-OLD"' });
    DB.setSetting('weightUnit', 'lbs');
    delete old.settings; old.tables.workout_log[0].from_the_future = 1;
    await importBackup(old);
    const now = JSON.parse(await all());
    out.old = [now.workout_log.length, now.cardio_log.length, now.workout_tombstones.length, now.row_origin.length, DB.getSetting('weightUnit'), DB.getSetting('radioPassword', null), now.user_settings.some(r => r.key === 'radioPassword')];
    console.log(JSON.stringify(out));
    process.exit(0);
  `;
  const text = execFileSync(process.execPath, ['--import', './scripts/android-sync/register.mjs', '--input-type=module', '-e', script], { cwd: new URL('..', import.meta.url), encoding: 'utf8' });
  const out = JSON.parse(text.trim().split('\n').pop());
  assert.equal(out.secrets, false, 'no key, password or backup schedule in the file');
  assert.ok(out.counts.every((n) => n >= 2), 'every table had rows');
  assert.equal(out.back, true, 'every row came back as it was');
  assert.equal(out.block, '3', 'ids given at the next Connect start after the restored ones');
  assert.equal(out.file, 'QUJD', 'and the pictures');
  assert.deepEqual(out.settings, ['kg', [1, 2], null, 'SECRET-1', 'weekly'], 'settings as they were; the keys and schedule on this phone stay');
  assert.equal(out.twice, true, 'a second restore adds nothing');
  assert.deepEqual(out.refused, ['NOT_A_BACKUP', 'NOT_A_BACKUP', 'error', 'error']);
  assert.equal(out.kept, true, 'a restore that fails changes nothing');
  assert.deepEqual(out.old, [2, 0, 0, 0, 'kg', null, false], 'an older backup restores, settings too, without its passwords');
});

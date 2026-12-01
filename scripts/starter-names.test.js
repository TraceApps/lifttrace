/**
 * Starter programs name their exercises without ids (#171). Loaded, their
 * days were logged by name only, so Auto-Fill Last Weights and the Last row,
 * which look history up by id, never found anything: weight 0, reps from
 * the range ("8-10" read as 8), and no Last row.
 *
 * - nameIndex picks one library exercise per name (accents and case aside,
 *   your own before a catalog's, then the lowest id); linkByName and
 *   withNameIds give name-only exercises that id.
 * - On a real server: history, the progress chart and Records count days
 *   logged by name only as that exercise (one Records row), and starting a
 *   starter day (REST, as MCP) links the ids and fills last session's weights.
 * - The Diary, Trace, the phone and every server reader use the same rule.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer as netServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const { linkByName, nameIndex, withNameIds } = await import('../src/lib/planned-workout.js');
const { foldText } = await import('../src/lib/search-text.js');
const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');

test('a name-only template exercise takes the library id of that name, accents and case aside', () => {
  const library = [{ id: 9, name: 'Bench Press', is_global: 1 }, { id: 4, name: 'bench press', is_global: 1 }, { id: 5, name: 'Développé couché' }, { id: 6, name: 'Front Squat' }];
  const out = linkByName([
    { exercise_name: 'Bench Press', target_reps: '8-10' },
    { exercise_name: 'Developpe Couche' },
    { exercise_name: 'Squat' },
    { exercise_id: 77, exercise_name: 'Bench Press' },
    null,
  ], library, foldText);
  assert.equal(out[0].exercise_id, 4, 'the lowest id when a catalog has the name twice');
  assert.equal(out[0].target_reps, '8-10');
  assert.equal(out[1].exercise_id, 5);
  assert.equal(out[2].exercise_id, undefined, 'only the same name, never a near one (Front Squat)');
  assert.equal(out[3].exercise_id, 77, 'an id already there stays');
  assert.equal(out[4], null);
});

test('your own exercise wins over a catalog one of the same name, and a temporary id comes last', () => {
  const idx = nameIndex([{ id: 3, name: 'Squat', is_global: 1 }, { id: 40, name: 'squat', is_global: 0 }, { id: -2, name: 'Squat', is_global: 0 }], foldText);
  assert.equal(idx.get('squat'), 40);
  assert.equal(nameIndex([{ id: -2, name: 'Row' }, { id: 7, name: 'Row' }], foldText).get('row'), 7);
});

test('withNameIds fills only entries with no id', () => {
  const idx = new Map([['bench press', 4]]);
  const out = withNameIds([{ exercise_name: ' bench PRESS ' }, { exercise_id: '', exercise_name: 'Bench Press' }, { exercise_id: 0, exercise_name: 'Bench Press' }, { exercise_id: 9, exercise_name: 'Bench Press' }, { exercise_name: 'Curl' }], idx, foldText);
  assert.deepEqual(out.map(e => e.exercise_id), [4, 4, 0, 9, undefined]);
});

test('Load Workout, Trace, the phone and the server readers use it', () => {
  assert.match(read('../src/routes/Diary.svelte'), /exs = linkByName\(exs, await LtApi\.getExercises\(\), foldText\)/);
  assert.match(read('../src/lib/aiTools.js'), /exs = linkByName\(exs, await _get\('\/api\/exercises'\), foldText\)/);
  const phone = read('../src/lib/api-native.js');
  assert.match(phone, /return _linkNames\(rows\.map\(_workoutFromRow\)\);/, 'phone statistics and records');
  assert.match(phone, /const workouts = await _linkNames\(rows\.map\(r => \(\{ date: r\.date, exercises: _parseJson\(r\.exercises, \[\]\) \}\)\)\);/, 'phone history');
  assert.match(read('../server/lib/exercise-history.js'), /linkRowNames\(rows, userId\);/);
  assert.equal((read('../server/routes/stats.js').match(/linkRowNames\(rows, userId\);/g) || []).length, 2);
  for (const f of ['../server/lib/mcp/tools/get-records.js', '../server/lib/mcp/tools/get-exercise-progress.js']) assert.match(read(f), /linkRowNames\(rows, userId\);/, f);
  assert.match(read('../server/lib/scheduler.js'), /linkRowNames\(workouts, userId\);/, 'weekly summary');
  assert.match(read('../server/lib/mcp/tools/start-program-workout.js'), /linkRowNames\(\[\{ exercises: tplExercises \}\], userId\)/);
  assert.match(read('../server/routes/exercises.js'), /const visible = visibleExercisesSql\(userId\);/, 'one library rule');
});

const serverRequire = createRequire(new URL('../server/package.json', import.meta.url));
let ready = false;
try { const D = serverRequire('better-sqlite3'); new D(':memory:').close(); ready = true; } catch { /* server packages missing: skip */ }
const opts = { skip: !ready && 'server packages missing', timeout: 60000 };

const freePort = () => new Promise((res) => { const s = netServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const DAY = (n) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
const PW = 'Str0ng-Pass-77!x';

test('on a server: name-only days count in history, and a starter day starts with ids and last weights', opts, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'lt-starter-names-'));
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const keep = ['PATH', 'HOME', 'TMPDIR', 'LANG'];
  const proc = spawn(process.execPath, ['index.js'], {
    cwd: fileURLToPath(new URL('../server/', import.meta.url)),
    env: {
      ...Object.fromEntries(keep.filter((k) => process.env[k] != null).map((k) => [k, process.env[k]])),
      TZ: 'UTC', PORT: String(port), DB_PATH: join(dir, 'lt.db'), UPLOADS_PATH: join(dir, 'uploads'), BACKUPS_PATH: join(dir, 'backups'),
      JWT_SECRET: 'starter-names-test-0123456789abcdef', INSECURE_COOKIES: '1', NODE_ENV: 'test', LOG_LEVEL: 'error', UPDATE_CHECK: 'off',
      PUBLIC_API_ENABLED: '1', PUBLIC_API_WRITE_ENABLED: '1', API_RATE_LIMIT_PER_MIN: '5000',
    },
    stdio: ['ignore', 'ignore', process.env.SRV_LOG ? 'inherit' : 'ignore'],
  });
  try {
    for (let i = 0; i < 300; i++) {
      if (proc.exitCode != null) throw new Error('server exited at startup');
      try { if ((await fetch(base + '/api/auth/status')).ok) break; } catch { /* not up yet */ }
      await sleep(100);
    }
    let auth = null;
    const call = async (method, path, body, token = auth) => {
      const r = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body == null ? undefined : JSON.stringify(body) });
      const data = await r.json().catch(() => null);
      assert.ok(r.status < 300, `${method} ${path} -> ${r.status} ${JSON.stringify(data).slice(0, 200)}`);
      return data;
    };
    auth = (await call('POST', '/api/auth/register', { username: 'rock', password: PW, full_name: 'Rock' })).token;
    const api = (await call('POST', '/api/admin/api-tokens', { name: 'test', scopes: ['mcp:read', 'mcp:write'], password: PW })).raw;

    const programs = await call('GET', '/api/programs');
    const ppl = programs.find(p => p.name === 'Push / Pull / Legs');
    assert.ok(ppl, 'the starter program is there');
    const push = (await call('GET', `/api/programs/${ppl.id}`)).templates.find(t => t.name === 'Push Day');
    assert.ok(push.exercises.every(e => e.exercise_id == null), 'starter exercises are names only');

    const bench = await call('POST', '/api/exercises', { name: 'bench press', category: 'strength' });
    // An older app logged the starter day by name only.
    await call('PUT', `/api/workout/${DAY(-3)}`, { name: 'Push Day', template_id: push.id, program_id: ppl.id,
      exercises: [{ exercise_name: 'Bench Press', sets: [{ weight: 60, reps: 10, completed: true }, { weight: 62.5, reps: 8, completed: true }] }] });

    const history = await call('GET', `/api/workout/history/${bench.id}`);
    assert.deepEqual(history.map(h => [h.date, h.sets.map(s => s.weight)]), [[DAY(-3), [60, 62.5]]], 'the name-only day is in its history');
    const progress = await call('GET', `/api/stats/progress/${bench.id}?start=${DAY(-30)}&end=${DAY(0)}`);
    assert.deepEqual(progress.map(p => p.date), [DAY(-3)], 'and in its progress chart');

    const r = await fetch(`${base}/api/v1/workouts/${DAY(0)}/start`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${api}` }, body: JSON.stringify({ template_id: push.id }) });
    const started = await r.json();
    assert.equal(r.status, 200, JSON.stringify(started).slice(0, 300));
    const w = started.workout || started;
    const b = w.exercises.find(e => e.exercise_name === 'Bench Press');
    assert.equal(b.exercise_id, bench.id, 'started with the library id');
    assert.deepEqual(b.sets.filter(s => !s.warmup).map(s => s.weight), [60, 62.5, 62.5, 62.5], "last session's weights");
    // Logged by id now: Records keeps one Bench Press, old day and new.
    const day = (await call('GET', `/api/workout/${DAY(0)}`)).workout;
    await call('PUT', `/api/workout/${DAY(0)}`, { ...day, exercises: day.exercises.map(e => ({ ...e, sets: e.sets.map(s => ({ ...s, completed: true })) })) });
    const records = (await call('GET', '/api/stats/records')).filter(r => foldText(r.name || r.exerciseName || '').includes('bench'));
    assert.equal(records.length, 1, JSON.stringify(records).slice(0, 300));
  } finally {
    proc.kill();
    await new Promise((r) => (proc.exitCode != null ? r() : proc.once('exit', r)));
    rmSync(dir, { recursive: true, force: true });
  }
});

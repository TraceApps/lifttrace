import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { parseHevy as parseNativeHevy } from '../src/lib/workout-import/hevy.js';
import { matchExercise as matchNative } from '../src/lib/workout-import/common.js';
import { parseHevy as parseServerHevy } from '../server/lib/workout-import/hevy.js';
import { matchExercise as matchServer } from '../server/lib/workout-import/common.js';

function database(t, unit) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`
    CREATE TABLE workout_log (
      id INTEGER PRIMARY KEY, user_id INTEGER, date TEXT NOT NULL,
      name TEXT, notes TEXT, duration_min REAL, exercises TEXT,
      completed INTEGER, created_at TEXT, updated_at TEXT, deleted_at TEXT,
      sync_state TEXT, session_seq INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE user_settings (user_id INTEGER, key TEXT, value TEXT);
    CREATE TABLE exercises (id INTEGER, name TEXT, is_global INTEGER, created_by INTEGER, deleted_at TEXT);
  `);
  db.prepare("INSERT INTO user_settings VALUES (1, 'weightUnit', ?)").run(unit);
  return db;
}

function nativeCommit(db, csv) {
  const source = readFileSync(new URL('../src/lib/api-native.js', import.meta.url), 'utf8');
  const start = source.indexOf("  if (r === 'workout-import') {");
  const end = source.indexOf("  throw new _Unsupported(`No standalone handler", start);
  assert.ok(start >= 0 && end > start);
  // Execute the exact import branch with live SQL; substitute only the
  // native bridge and unrelated CSV module imports.
  const branch = source.slice(start, end).split('\n')
    .filter(line => !line.includes("await import('./workout-import/")).join('\n');
  const deps = {
    ME: 1, _owner: () => null, _now: () => '2026-02-04T09:00:00Z', _Unsupported: Error,
    dbQuery: (sql, params) => db.prepare(sql).all(...params),
    dbRun: (sql, params) => db.prepare(sql).run(...params),
    parseStrong: undefined, parseFitnotes: undefined, parseJefit: undefined,
    parseHevy: parseNativeHevy, matchExercise: matchNative,
  };
  const run = new Function('deps', `const {${Object.keys(deps).join(',')}} = deps;
    return async function(body) { const r = 'workout-import', id = 'commit', m = 'POST'; ${branch} }`)(deps);
  return run(new Map([['source', 'hevy'], ['file', { text: async () => csv }]]));
}

function serverCommit(db, csv) {
  const handlers = new Map();
  const source = readFileSync(new URL('../server/routes/workout-import.js', import.meta.url), 'utf8');
  // Mount the real route handler on a small Express stand-in and supply
  // a disposable DB in place of the application's shared database.
  const body = source.split('\n').filter(line => !line.startsWith('import ') && line !== 'export default router;').join('\n');
  const adapter = {
    Router: () => ({ use() {}, post(path, _, fn) { handlers.set(path, fn); } }),
    multer: Object.assign(() => ({ single() {} }), { memoryStorage() {} }),
    requireAuth: () => {}, wrap: fn => fn, uid: () => 1, parseHevy: parseServerHevy, matchExercise: matchServer,
    logger: { error(...args) { assert.fail(args.join(' ')); } },
    db: {
      prepare: sql => db.prepare(sql),
      transaction: fn => () => {
        db.exec('BEGIN');
        try { fn(); db.exec('COMMIT'); } catch (error) { db.exec('ROLLBACK'); throw error; }
      },
    },
  };
  new Function('deps', `const {${Object.keys(adapter).join(',')}} = deps; ${body}`)(adapter);
  let result;
  const res = { status(code) { assert.equal(code, 200); return this; }, json(value) { result = value; } };
  handlers.get('/commit')({ body: { source: 'hevy' }, file: { buffer: Buffer.from(csv) } }, res);
  return result;
}

const csv = (weightHeader, distanceHeader, weight, distance) => [
  `title,start_time,end_time,exercise_title,${weightHeader},reps,${distanceHeader},duration_seconds`,
  `Workout,"3 Feb 2026, 18:00","3 Feb 2026, 18:30",Bench Press,${weight},5,,`,
  `Workout,"3 Feb 2026, 18:00","3 Feb 2026, 18:30",Outdoor Run,,,${distance},600`,
].join('\n');

const combinations = [
  ['imperial to kg', 'kg', 'weight_lbs', 'distance_miles', 100, 1, 45.36, 1609.344],
  ['imperial to lbs', 'lbs', 'weight_lbs', 'distance_miles', 100, 1, 100, 1609.344],
  ['metric weight, imperial distance', 'kg', 'weight_kg', 'distance_miles', 40, 1, 40, 1609.344],
  ['imperial weight, metric distance', 'lbs', 'weight_lbs', 'distance_km', 100, 1, 100, 1000],
  ['metric control', 'kg', 'weight_kg', 'distance_km', 40, 1, 40, 1000],
];

for (const [runtime, commit] of [['native', nativeCommit], ['server', serverCommit]]) {
  for (const [name, userUnit, weightHeader, distanceHeader, weight, distance, savedWeight, savedDistance] of combinations) {
    test(`${runtime} stores Hevy ${name} values and classification`, async t => {
      const db = database(t, userUnit);
      const result = await commit(db, csv(weightHeader, distanceHeader, weight, distance));
      assert.deepEqual(result, { imported: 1, skipped: 0, replaced: 0 });
      const saved = db.prepare('SELECT exercises, duration_min FROM workout_log').get();
      assert.equal(saved.duration_min, 30);
      const [lift, run] = JSON.parse(saved.exercises);
      assert.equal(lift.sets[0].weight, savedWeight);
      assert.equal(lift.sets[0].reps, 5);
      assert.equal(run.set_type, 'distance');
      assert.equal(run.sets[0].distance_m, savedDistance);
      assert.equal(run.sets[0].duration_sec, 600);
    });
  }
}

const dualColumns = (kg, km) => [
  'title,start_time,end_time,exercise_title,weight_kg,weight_lbs,reps,distance_km,distance_miles,duration_seconds',
  `Workout,"3 Feb 2026, 18:00","3 Feb 2026, 18:30",Bench Press,${kg},100,5,,,`,
  `Workout,"3 Feb 2026, 18:00","3 Feb 2026, 18:30",Outdoor Run,,,,${km},1,600`,
].join('\n');

for (const [runtime, commit] of [['native', nativeCommit], ['server', serverCommit]]) {
  for (const [name, kg, km, expected] of [
    ['falls back on blank metric cells', '', '', [45.36, 1609.344, 'distance']],
    ['prefers populated metric cells', '40', '1', [40, 1000, 'distance']],
    ['preserves explicit metric zeros', '0', '0', [0, 0, 'time']],
  ]) {
    test(`${runtime} ${name} when both unit columns exist`, async t => {
      const db = database(t, 'kg');
      assert.deepEqual(await commit(db, dualColumns(kg, km)), { imported: 1, skipped: 0, replaced: 0 });
      const [lift, run] = JSON.parse(db.prepare('SELECT exercises FROM workout_log').get().exercises);
      assert.deepEqual([lift.sets[0].weight, run.sets[0].distance_m ?? 0, run.set_type], expected);
    });
  }
}

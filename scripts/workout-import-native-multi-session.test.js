import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { parseHevy } from '../src/lib/workout-import/hevy.js';
import { matchExercise } from '../src/lib/workout-import/common.js';

const day = '2026-02-03';
const header = 'title,start_time,end_time,exercise_title,weight_kg,reps';
const row = (name, time, weight, date='03 Feb 2026') => `${name},"${date}, ${time}:00","${date}, ${time}:30",Lift,${weight},5`;
const csv = (...rows) => [header,...rows].join('\n');
const both = csv(row('Morning','08',30),row('Evening','18',40));
const evening = csv(row('Evening','18',55));
// Use the production import branch and parser, with only the Capacitor
// bridge replaced by a real, disposable SQLite database. The schema here
// mirrors the migrated table without the old UNIQUE(user_id, date).
const nativeDb = readFileSync(new URL('../src/lib/db-native.js', import.meta.url), 'utf8');
const schema = nativeDb.match(/CREATE TABLE IF NOT EXISTS workout_log \([\s\S]*?\n    \);/)[0]
  .replace(/,\n      UNIQUE\(user_id, date\)/, '')
  .replace('\n    );', ',\n      session_seq INTEGER NOT NULL DEFAULT 0\n    );');
const source = readFileSync(new URL('../src/lib/api-native.js', import.meta.url), 'utf8');

function harness(t) {
  const from = source.indexOf("  if (r === 'workout-import') {");
  const end = source.indexOf("  throw new _Unsupported(`No standalone handler",from);
  let branch = source.slice(from,end);
  assert.ok(from>0 && end>from);
  branch=branch.split('\n').filter(line=>!line.includes("await import('./workout-import/")).join('\n');
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(schema+"CREATE TABLE user_settings(user_id INTEGER,key TEXT,value TEXT); CREATE TABLE exercises(id INTEGER,name TEXT,is_global INTEGER,created_by INTEGER,deleted_at TEXT); INSERT INTO exercises VALUES(1,'Lift',1,NULL,NULL); INSERT INTO user_settings VALUES(1,'weightUnit','kg');");
  const adapter={
    dbQuery: (sql, values)=>db.prepare(sql).all(...values),
    dbRun: (sql, values)=>db.prepare(sql).run(...values),
    dbExec: (stmts)=>{
      db.exec('BEGIN');
      try {
        for (const {statement,values} of stmts) db.prepare(statement).run(...values);
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
    parseHevy, matchExercise, parseStrong:undefined, parseFitnotes:undefined, parseJefit:undefined,
    ME:1, _owner:()=>null, _now:()=> '2026-02-04T09:00:00Z', _Unsupported:Error,
  };
  const fn=new Function('dep',`const {${Object.keys(adapter).join(',')}}=dep;
    return async function(id, body) { const r='workout-import', m='POST'; ${branch} }`)(adapter);
  return {
    db,
    import: (id,file,mode='skip')=>fn(id,new Map([['source','hevy'],['file',{text:async()=>file}],['onDuplicate',mode]])),
    active: ()=>db.prepare('SELECT * FROM workout_log WHERE deleted_at IS NULL ORDER BY session_seq,id').all(),
  };
}

for (const mode of ['skip', 'replace']) {
  test('native import keeps different names on the same day in ' + mode + ' mode', async t => {
    const h = harness(t);
    assert.deepEqual(await h.import('commit', both, mode), { imported: 2, skipped: 0, replaced: 0 });
    assert.deepEqual(h.active().map(w => [w.name, w.session_seq]), [['Morning', 0], ['Evening', 1]]);
    assert.equal((await h.import('preview', both)).duplicateDates, 2);
    assert.equal((await h.import('preview', csv(row('New', '19', 60)))).duplicateDates, 0);
    assert.deepEqual(await h.import('commit', both), { imported: 0, skipped: 2, replaced: 0 });
  });
}
test('native replace leaves the other session untouched and is atomic for the matching session', async t => {
  const h = harness(t);
  await h.import('commit', both);
  h.db.exec("UPDATE workout_log SET sync_state = 'clean'");
  const [morning, oldEvening] = h.active();
  assert.deepEqual(await h.import('commit', evening, 'replace'), { imported: 1, skipped: 0, replaced: 1 });
  const after = h.active();
  assert.deepEqual(after[0], morning);
  assert.equal(after[1].session_seq, oldEvening.session_seq);
  assert.notEqual(after[1].id, oldEvening.id);
  assert.equal(JSON.parse(after[1].exercises)[0].sets[0].weight, 55);
  const tombstone = h.db.prepare('SELECT deleted_at, sync_state FROM workout_log WHERE id = ?').get(oldEvening.id);
  assert.equal(tombstone.deleted_at, '2026-02-04T09:00:00Z');
  assert.equal(tombstone.sync_state, 'pending');

  h.db.exec("CREATE TRIGGER fail_replace BEFORE INSERT ON workout_log WHEN NEW.name = 'Evening' BEGIN SELECT RAISE(ABORT, 'synthetic write failure'); END");
  await assert.rejects(h.import('commit', evening, 'replace'), /synthetic write failure/);
  assert.deepEqual(h.active(), after);
});
test('native import does not claim whole-file atomicity', async t => {
  const h = harness(t);
  h.db.exec("CREATE TRIGGER fail_second BEFORE INSERT ON workout_log WHEN NEW.name = 'Evening' BEGIN SELECT RAISE(ABORT, 'synthetic write failure'); END");
  await assert.rejects(h.import('commit', both), /synthetic write failure/);
  assert.deepEqual(h.active().map(w => w.name), ['Morning']);
});
test('same-day workouts with the same title retain server name-based deduplication', async t => {
  const h = harness(t);
  const sameName = csv(row('Morning', '08', 30), row('Morning', '18', 40));
  assert.equal(parseHevy(sameName, 'kg').length, 2);
  assert.deepEqual(await h.import('commit', sameName), { imported: 1, skipped: 1, replaced: 0 });
  assert.deepEqual(await h.import('commit', sameName, 'replace'), { imported: 2, skipped: 0, replaced: 2 });
  assert.deepEqual(h.active().map(w => [w.name, w.session_seq]), [['Morning', 0]]);
});
test('native preview checks more than one date batch without double-counting', async t => {
  const h = harness(t);
  const rows = Array.from({ length: 405 }, (_, i) => {
    const date = new Date(Date.UTC(2023, 0, i + 1)).toISOString().slice(0, 10);
    return row('Daily', '08', 30, date);
  });
  const file = csv(...rows);
  assert.equal((await h.import('preview', file)).duplicateDates, 0);
  assert.equal((await h.import('commit', file)).imported, 405);
  assert.equal((await h.import('preview', file)).duplicateDates, 405);
  assert.equal(h.db.prepare('SELECT COUNT(*) AS n FROM workout_log WHERE date = ?').get(day).n, 0);
});

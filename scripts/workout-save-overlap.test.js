/**
 * Diary saves that overlap on a slow connection lose nothing.
 *
 * A save is a read of the workout and then the write. A second one used to
 * start alongside the first, and the two could reach the server in the other
 * order: a set ticked and then unticked came back ticked. Now one that comes
 * due while another is on its way waits for it, and every change made
 * meanwhile goes up as one save.
 *
 * These run the real store (src/stores/workout.js) with its API module
 * swapped for an in-memory server that merges by changed_uuids as the real
 * one does: a set the save doesn't list keeps the server's copy, and a save
 * that arrives after a delete brings the workout back.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import test, { mock } from 'node:test';
import { changedUuidsOf, mergeExercises } from '../src/lib/workout-merge.js';

const STUB = `export const LtApi = globalThis.__ltApi;`;
register('data:text/javascript,' + encodeURIComponent(`
  export async function resolve(specifier, context, next) {
    if (specifier === '../lib/api.js' && context.parentURL?.endsWith('/src/stores/workout.js')) {
      return { url: 'data:text/javascript,' + encodeURIComponent(${JSON.stringify(STUB)}), shortCircuit: true };
    }
    return next(specifier, context);
  }`), import.meta.url);

mock.timers.enable({ apis: ['setTimeout'] });
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
/** Let `ms` go by, 10 at a time so what each step sets off gets to run. */
async function wait(ms) {
  for (let t = 0; t < ms; t += 10) { mock.timers.tick(10); await new Promise(setImmediate); }
}
/** Let time go by until `promise` settles. */
async function until(promise) {
  let settled = false;
  const mark = () => { settled = true; };
  promise.then(mark, mark);
  for (let t = 0; !settled; t += 10) { assert.ok(t < 10000, 'never answered'); await wait(10); }
  return promise;
}

const DAY = '2026-11-20';
const NEXT = '2026-11-21';
let rows = [];
let requests = [];
let writing = 0;
let maxWriting = 0;
// How long the next reads and writes take, in order (then 20ms each).
let getDelays = [];
let putDelays = [];
globalThis.__ltApi = {
  getWorkout: async (d, id = null) => {
    requests.push('GET');
    await sleep(getDelays.shift() ?? 20);
    const w = rows.find(r => !r.deleted && (id != null ? r.id === id : r.date === d));
    return { workout: w ? structuredClone(w) : null };
  },
  getWorkoutSessions: async (d) => ({ sessions: structuredClone(rows.filter(r => r.date === d && !r.deleted)) }),
  getMyPrescriptionForDate: async () => null,
  deleteWorkout: async (d, id) => {
    requests.push('DELETE');
    await sleep(20);
    rows.find(r => r.id === id).deleted = true;
  },
  // Written as it arrives ('lost': stored, but the answer never comes back).
  saveWorkout: async (d, body) => {
    requests.push('PUT');
    maxWriting = Math.max(maxWriting, ++writing);
    const sent = structuredClone(body);
    const ms = putDelays.shift() ?? 20;
    await sleep(ms === 'lost' ? 20 : ms);
    writing--;
    const row = write(d, sent);
    if (ms === 'lost') throw new Error('reply lost');
    return { workout: structuredClone(row) };
  },
};
/** As server/routes/workout.js: the row with that id (deleted too), else the
 *  day's first, else a new one; merged with the server's own code. */
function write(d, sent) {
  let row = sent.new_session ? null
    : rows.find(r => r.id === sent.id && r.date === d) || rows.find(r => r.date === d && !r.deleted);
  if (!row) { row = { id: 100 + rows.length, date: d, exercises: [] }; rows.push(row); }
  const gone = sent.deleted_uuids || {};
  const m = mergeExercises(row.exercises, sent.exercises, gone.exercises || [], row.tombs || [], gone.sets || {}, {}, changedUuidsOf(sent.changed_uuids));
  row.tombs = [...(row.tombs || []), ...m.newTombstoneExerciseUuids];
  Object.assign(row, { exercises: m.merged, name: sent.name, deleted: false });
  return row;
}
globalThis.window = new EventTarget();
const { get } = await import('svelte/store');
const store = await import('../src/stores/workout.js');

const workout = (id, date) => ({
  id, date, name: `W${id}`, completed: 0,
  exercises: [{ uuid: `e${id}`, exercise_id: 1, sets: [0, 1, 2].map(k => ({ uuid: `s${id}${k}`, reps: 8, weight: 60, completed: false })) }],
});
// Two workouts on DAY and one on NEXT; the first is open.
async function start() {
  rows = [workout(1, DAY), workout(2, DAY), workout(3, NEXT)];
  getDelays = []; putDelays = [];
  await until(store.loadWorkout(DAY));
  requests = []; maxWriting = 0;
}
function tick(set, done = true) {
  const w = structuredClone(get(store.todayLog));
  w.exercises[0].sets[set].completed = done;
  return store.saveWorkout(get(store.currentDate), w);
}
// Set 0 ticked, its save on its way for `ms`; set 1 ticked, due and waiting.
async function oneWaiting(ms = 700) {
  await start();
  putDelays = [ms];
  const first = tick(0);
  await wait(400);
  const second = tick(1);
  await wait(400);
  return [first, second];
}
const ticks = (w) => w.exercises[0].sets.map(s => s.completed);
const onServer = (id = 1) => ticks(rows.find(r => r.id === id));
const onScreen = () => ticks(get(store.todayLog));

test('a set ticked then unticked while the first save is slow stays unticked', async () => {
  await start();
  putDelays = [600];
  const first = tick(0);
  await wait(400); // the first save is on its way
  await until(Promise.all([first, tick(0, false)]));
  assert.deepEqual(onServer(), [false, false, false]);
  assert.deepEqual(onScreen(), [false, false, false]);
  assert.equal(maxWriting, 1, 'never two at once');
});

test('a set ticked while the previous save reads the workout stays ticked', async () => {
  await start();
  getDelays = [400];
  const first = tick(0);
  await wait(550); // the first save is reading
  await until(Promise.all([first, tick(1)]));
  assert.deepEqual(onServer(), [true, true, false]);
  assert.deepEqual(onScreen(), [true, true, false]);
});

test('changes made while a save is on its way go up as one', async () => {
  const [first, second] = await oneWaiting();
  const third = tick(2); // still on its timer when the first save is back
  const answers = await until(Promise.all([first, second, third]));
  assert.deepEqual(requests, ['GET', 'PUT', 'GET', 'PUT']);
  assert.deepEqual(onServer(), [true, true, true]);
  assert.deepEqual(answers.map(ticks), [[true, false, false], [true, true, true], [true, true, true]], 'each answered by the save that carried it');
});

test('hiding the page sends what waits at once, and only once', async () => {
  const saves = await oneWaiting();
  await until(store.flushWorkoutSave());
  assert.deepEqual(onServer(), [true, true, false], 'before the first one is there');
  await until(Promise.all(saves));
  assert.deepEqual(onServer(), [true, true, false]);
  assert.equal(requests.filter(r => r === 'PUT').length, 2);
});

// Another workout opened and edited before the first save is back.
const LEAVE = {
  'another day opened': async () => { await store.loadWorkout(NEXT); return 3; },
  'another tab opened': async () => { await store.switchSession(DAY, 2); return 2; },
  'a new workout started': async () => (await store.startNewSession(DAY, { exercises: workout(9).exercises })).id,
  'a workout saved by Trace shown': async () => { store.showWorkout(DAY, structuredClone(rows[1])); return 2; },
};
for (const [how, leave] of Object.entries(LEAVE)) {
  test(`${how} while a change waits: it still goes up`, async () => {
    const saves = await oneWaiting();
    const other = await until(leave());
    const answers = await until(Promise.all([...saves, tick(2)]));
    assert.deepEqual(onServer(1), [true, true, false], 'the workout left');
    assert.deepEqual(onServer(other), [false, false, true], 'the one opened');
    assert.deepEqual(answers.map(w => w.id), [1, 1, other]);
  });
}

test('an edit made on coming back to a workout keeps the change that waited', async () => {
  const saves = await oneWaiting(1200);
  await until(store.switchSession(DAY, 2));
  await wait(100);
  await until(store.switchSession(DAY, 1));
  await until(Promise.all([...saves, tick(2)]));
  assert.deepEqual(onServer(), [true, true, true]);
});

test('a workout deleted with saves on their way stays deleted', async () => {
  await oneWaiting();
  await until(store.deleteSession(DAY, 1));
  await wait(1000);
  assert.deepEqual(requests.filter(r => r !== 'GET'), ['PUT', 'PUT', 'DELETE']);
  assert.equal(rows[0].deleted, true);
});

test('Trace waits for a change that is itself waiting', async () => {
  await oneWaiting();
  await until(store.settlePendingSave(DAY));
  assert.deepEqual(onServer(), [true, true, false]);
});

test('a change waiting when the account changes is dropped, and still answered', async () => {
  const [first, second] = await oneWaiting();
  store.resetWorkoutState();
  assert.deepEqual(ticks(await until(second)), [true, true, false]);
  await until(first);
  await wait(500);
  assert.equal(requests.filter(r => r === 'PUT').length, 1, 'not sent under the next account');
});

test('a save the server never answers holds the next change for 10 seconds, not for good', async () => {
  await start();
  putDelays = [60000];
  const first = tick(0);
  await wait(400);
  await until(tick(1));
  assert.deepEqual(onServer(), [true, true, false]);
  await wait(60000);
  await first;
});

test('a workout can be deleted while its save is never answered', async () => {
  await start();
  putDelays = [60000];
  const first = tick(0);
  await wait(400);
  let done = false;
  store.deleteSession(DAY, 1).then(() => { done = true; });
  await wait(11000);
  assert.equal(done, true);
  assert.equal(rows[0].deleted, true);
  await store.flushWorkoutSave();
  assert.equal(requests.filter(r => r === 'PUT').length, 1, 'not sent again');
  await wait(60000);
  await first;
});

test('a workout left, then deleted from its tab, stays deleted when the page is hidden', async () => {
  for (const before of [100, 400]) { // still on its timer, and on its way
    await start();
    const saved = tick(0);
    await wait(before);
    await until(store.switchSession(DAY, 2));
    await until(saved);
    await until(store.deleteSession(DAY, 1));
    await until(store.flushWorkoutSave());
    assert.equal(rows[0].deleted, true);
  }
});

test('a workout deleted after its save failed stays deleted, and the caller is answered', async () => {
  await start();
  const { saveWorkout } = globalThis.__ltApi;
  globalThis.__ltApi.saveWorkout = async () => { throw new Error('refused'); };
  await assert.rejects(until(tick(0)), /refused/);
  globalThis.__ltApi.saveWorkout = saveWorkout;
  await until(store.deleteSession(DAY, 1));
  await until(store.flushWorkoutSave());
  assert.equal(rows[0].deleted, true);
});

test('hiding the page while the latest change is on its way does not send it twice', async () => {
  await start();
  putDelays = [300];
  const saved = tick(0);
  await wait(400);
  await until(Promise.all([store.flushWorkoutSave(), store.flushWorkoutSave(), saved]));
  assert.equal(requests.filter(r => r === 'PUT').length, 1);
});

test('a browser sends what waits when the page is hidden, not only the Android app', () => {
  const app = readFileSync(new URL('../src/App.svelte', import.meta.url), 'utf8');
  const native = app.indexOf("if (isNative && getNativeMode() === 'server') {\n      try {\n        const sync".replaceAll('\n', app.includes('\r\n') ? '\r\n' : '\n'));
  assert.ok(native > 0);
  for (const ev of ["!== 'hidden'", "'pagehide'"]) {
    const at = app.indexOf(ev);
    assert.ok(at > 0 && at < native, ev);
  }
});

for (const [gap, when] of [[400, 'due while the first save is out'], [900, 'on its timer when the first save is back']]) {
  test(`a set logged on the watch during a save survives the next change, ${when}`, async () => {
    await start();
    putDelays = [700];
    const first = tick(0);
    await wait(360);
    rows[0].exercises[0].sets.push({ uuid: 'watch', reps: 5, weight: 60, completed: true });
    await wait(gap - 360);
    await until(Promise.all([first, tick(1)]));
    assert.deepEqual(onServer(), [true, true, false, true]);
  });
}

test('an exercise added just before leaving and coming back survives the next change', async () => {
  await start();
  const w = structuredClone(get(store.todayLog));
  w.exercises.push({ uuid: 'new', exercise_id: 2, sets: [] });
  const saved = store.saveWorkout(DAY, w);
  await wait(360);
  putDelays = [500];
  await until(store.switchSession(DAY, 2));
  await until(store.switchSession(DAY, 1));
  await until(saved);
  await until(tick(0));
  assert.deepEqual(rows[0].exercises.map(e => e.uuid), ['e1', 'new']);
});

const LEAVE_TWO_OUT = {
  'another tab opened': () => store.switchSession(DAY, 2),
  'the page hidden': () => store.flushWorkoutSave(),
};
for (const [how, leave] of Object.entries(LEAVE_TWO_OUT)) {
  test(`two saves out after ${how}: a delete waits for both`, async () => {
    await oneWaiting(2000);
    await until(leave());
    await until(store.deleteSession(DAY, 1));
    await wait(3000);
    assert.equal(rows[0].deleted, true);
  });
}

test('a new day whose first answer was lost: the workout, deleted, stays deleted', async () => {
  rows = []; putDelays = ['lost'];
  await until(store.loadWorkout(DAY));
  await assert.rejects(until(store.saveWorkout(DAY, { exercises: workout(1).exercises })), /reply lost/);
  await until(store.loadWorkout(DAY));
  await until(store.deleteSession(DAY, get(store.currentSessionId)));
  await until(store.flushWorkoutSave());
  assert.deepEqual(rows.map(r => r.deleted), [true]);
});

test('an exercise removed while a new day is first saved stays removed', async () => {
  rows = []; putDelays = [600];
  await until(store.loadWorkout(DAY));
  const both = [...workout(1).exercises, ...workout(2).exercises];
  const first = store.saveWorkout(DAY, { exercises: both });
  await wait(400);
  const second = store.saveWorkout(DAY, { ...get(store.todayLog), exercises: both.slice(0, 1) });
  await until(Promise.all([first, second]));
  assert.deepEqual(rows.map(r => r.exercises.map(e => e.uuid)), [['e1']]);
});

test('a new workout started right after the first change of a day stays separate', async () => {
  rows = []; putDelays = [];
  await until(store.loadWorkout(DAY));
  const saved = store.saveWorkout(DAY, { exercises: workout(1).exercises });
  await wait(100);
  await until(store.startNewSession(DAY, { exercises: workout(2).exercises }));
  await until(saved);
  assert.deepEqual(rows.map(r => r.exercises.map(e => e.uuid)), [['e1'], ['e2']]);
});

test('a save still reading when the account changes is not sent', async () => {
  await start();
  getDelays = [3000];
  const saved = tick(0);
  await wait(400);
  store.resetWorkoutState();
  await until(saved);
  assert.ok(!requests.includes('PUT'));
});

test('the next account does not wait for the last one', async () => {
  await start();
  putDelays = [60000];
  const old = tick(0);
  await wait(400);
  store.resetWorkoutState();
  await until(store.loadWorkout(NEXT));
  await wait(20);
  await until(Promise.race([tick(1), sleep(1000).then(() => assert.fail('held'))]));
  assert.deepEqual(onServer(3), [false, true, false]);
  await wait(60000);
  await old;
});

test('another day opened while a delete waits stays on screen, with its own tabs', async () => {
  await start();
  putDelays = [3000];
  tick(0);
  await wait(400);
  const deleted = store.deleteSession(DAY, 1);
  await until(store.loadWorkout(NEXT));
  await until(deleted);
  await wait(100);
  assert.equal(get(store.currentDate), NEXT);
  assert.deepEqual(get(store.todaySessions).map(w => w.id), [3]);
});

test('a change still on its timer, then never answered, does not hold a delete for good', async () => {
  await start();
  putDelays = [60000];
  const saved = tick(0);
  let done = false;
  store.deleteSession(DAY, 1).then(() => { done = true; });
  await wait(11000);
  assert.equal(done, true);
  await wait(60000);
  await saved;
});

// An exercise added, then removed again once its save is back.
function add() {
  const w = structuredClone(get(store.todayLog));
  w.exercises.push({ uuid: 'new', exercise_id: 2, sets: [] });
  return store.saveWorkout(DAY, w);
}
async function removedForGood(saves) {
  await until(saves);
  assert.deepEqual(rows[0].exercises.map(e => e.uuid), ['e1', 'new']);
  const w = structuredClone(get(store.todayLog));
  w.exercises = w.exercises.filter(e => e.uuid !== 'new');
  await until(store.saveWorkout(DAY, w));
  assert.deepEqual(rows[0].exercises.map(e => e.uuid), ['e1']);
}

test('an exercise removed after an older answer came in last stays removed', async () => {
  await start();
  putDelays = [2000];
  const first = tick(0);
  await wait(400);
  const second = add();
  await until(store.flushWorkoutSave());
  await removedForGood(Promise.all([first, second]));
});

test('an exercise removed after a tab that did not open stays removed', async () => {
  await start();
  const saved = add();
  await wait(100);
  const { getWorkout } = globalThis.__ltApi;
  globalThis.__ltApi.getWorkout = async (d, id) => { if (id === 2) throw new Error('no answer'); return getWorkout(d, id); };
  await store.switchSession(DAY, 2);
  globalThis.__ltApi.getWorkout = getWorkout;
  await removedForGood(saved);
});

test('another day opened while a new workout waits stays on screen', async () => {
  rows = [workout(3, NEXT)]; putDelays = [3000];
  await until(store.loadWorkout(DAY));
  const saved = store.saveWorkout(DAY, { exercises: workout(1).exercises });
  await wait(400);
  const made = store.startNewSession(DAY, { exercises: workout(2).exercises });
  await until(store.loadWorkout(NEXT));
  await until(Promise.all([saved, made]));
  assert.equal(get(store.currentDate), NEXT);
  assert.equal(get(store.todayLog).id, 3);
  assert.equal(rows.length, 3);
});

test('two changes in quick succession: whoever waits on the first is answered too', async () => {
  await start();
  const first = tick(0);
  await wait(100);
  const answers = await until(Promise.all([first, tick(1)]));
  assert.deepEqual(answers.map(ticks), [[true, true, false], [true, true, false]]);
  assert.equal(requests.filter(r => r === 'PUT').length, 1);
});

test('a set ticked while the delete of its workout is out does not bring it back', async () => {
  await start();
  const { deleteWorkout } = globalThis.__ltApi;
  globalThis.__ltApi.deleteWorkout = async (d, id) => { rows.find(r => r.id === id).deleted = true; await sleep(2000); };
  const deleted = store.deleteSession(DAY, 1);
  await wait(50);
  const saved = tick(0);
  await wait(1000);
  await store.flushWorkoutSave();
  await until(Promise.all([deleted, saved]));
  globalThis.__ltApi.deleteWorkout = deleteWorkout;
  await wait(1000);
  assert.equal(rows[0].deleted, true);
  assert.ok(!requests.includes('PUT'));
  assert.equal(get(store.todayLog).id, 2);
});

for (const leave of [false, true]) {
  test(`a set ticked while a delete that then fails is out is saved${leave ? ', another day opened too' : ''}`, async () => {
    await start();
    const { deleteWorkout } = globalThis.__ltApi;
    globalThis.__ltApi.deleteWorkout = async () => { await sleep(1000); throw new Error('no server'); };
    const deleted = assert.rejects(store.deleteSession(DAY, 1), /no server/);
    await wait(50);
    const saved = tick(0);
    if (leave) await until(store.loadWorkout(NEXT));
    await until(Promise.all([deleted, saved]));
    globalThis.__ltApi.deleteWorkout = deleteWorkout;
    assert.deepEqual(onServer(), [true, false, false]);
  });
}

test('a workout left and opened again before its save was stored shows what was saved', async () => {
  await start();
  putDelays = [300];
  const saved = tick(0);
  await wait(400);
  await until(store.switchSession(DAY, 2));
  await until(store.switchSession(DAY, 1));
  await until(saved);
  assert.deepEqual(onScreen(), [true, false, false]);
});

test('an answer that comes very late never puts an old copy on screen', async () => {
  await start();
  const { saveWorkout } = globalThis.__ltApi;
  globalThis.__ltApi.saveWorkout = async (d, body) => { const answer = await saveWorkout(d, body); await sleep(12000); return answer; };
  const late = tick(0);
  await wait(500);
  globalThis.__ltApi.saveWorkout = saveWorkout;
  await wait(10500);
  await until(tick(0, false));
  await until(late);
  assert.deepEqual(onScreen(), [false, false, false]);
  assert.deepEqual(onServer(), [false, false, false]);
});

test('a slow save never holds up another day, or mixes the two', async () => {
  const saves = await oneWaiting(5000);
  await until(store.loadWorkout(NEXT));
  let opened = false;
  store.loadWorkout(DAY).then(() => { opened = true; });
  await wait(100);
  assert.equal(opened, true);
  assert.equal(get(store.todayLog).id, 1);
  await until(Promise.all([...saves, tick(2)]));
  assert.deepEqual(onServer(1), [true, true, true]);
  assert.deepEqual(rows[2].exercises.map(e => e.uuid), ['e3']);
  assert.deepEqual(rows[0].exercises.map(e => e.uuid), ['e1']);
});

test('a slow save never puts back a workout that was left', async () => {
  const saves = await oneWaiting(1500);
  await until(store.switchSession(DAY, 2));
  const other = tick(1);
  await until(store.switchSession(DAY, 1));
  await until(Promise.all([...saves, other]));
  assert.equal(get(store.todayLog).id, 1);
  assert.deepEqual(onScreen(), [true, true, false]);
  assert.deepEqual(onServer(2), [false, true, false]);
});

test('hiding the page sends every change still waiting', async () => {
  const saves = await oneWaiting(5000);
  await until(store.loadWorkout(NEXT));
  const other = tick(0);
  store.flushWorkoutSave();
  await wait(100);
  assert.deepEqual([onServer(1), onServer(3)], [[true, true, false], [true, false, false]]);
  await until(Promise.all([...saves, other]));
});

test('a set ticked while a delete is out is never sent under the next account', async () => {
  await start();
  const { deleteWorkout } = globalThis.__ltApi;
  globalThis.__ltApi.deleteWorkout = async () => { await sleep(1000); throw new Error('no server'); };
  const deleted = assert.rejects(store.deleteSession(DAY, 1), /no server/);
  await wait(50);
  const saved = tick(0);
  store.resetWorkoutState();
  await until(Promise.all([deleted, saved]));
  globalThis.__ltApi.deleteWorkout = deleteWorkout;
  await wait(500);
  assert.ok(!requests.includes('PUT'));
});

test('whoever waits on a set ticked during a delete is answered once the workout is gone', async () => {
  await start();
  const deleted = store.deleteSession(DAY, 1);
  const saved = tick(0).then(() => get(store.todayLog)?.id);
  await until(deleted);
  assert.equal(await saved, 2);
});

test('a set ticked while the next workout loads after a delete does not bring the deleted one back', async () => {
  await start();
  const deleted = store.deleteSession(DAY, 1);
  await wait(30); // deleted, the day being read again
  assert.equal(rows[0].deleted, true);
  assert.equal(get(store.todayLog), null);
  await until(deleted);
  assert.equal(get(store.todayLog).id, 2);
});

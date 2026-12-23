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
import { register } from 'node:module';
import test, { mock } from 'node:test';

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
  // Written as it arrives.
  saveWorkout: async (d, body) => {
    requests.push('PUT');
    maxWriting = Math.max(maxWriting, ++writing);
    const sent = structuredClone(body);
    await sleep(putDelays.shift() ?? 20);
    writing--;
    let row = sent.new_session ? null : rows.find(r => r.id === sent.id);
    if (!row) { row = { id: 100 + rows.length, date: d, name: sent.name, exercises: sent.exercises }; rows.push(row); }
    row.deleted = false;
    for (const ex of row.exercises) {
      const theirs = sent.exercises.find(e => e.uuid === ex.uuid);
      const changed = sent.changed_uuids?.sets[ex.uuid] || [];
      ex.sets = ex.sets.map(s => (changed.includes(s.uuid) ? theirs.sets.find(x => x.uuid === s.uuid) : s));
    }
    return { workout: structuredClone(row) };
  },
};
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

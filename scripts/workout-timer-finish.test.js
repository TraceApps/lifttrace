import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const diary = readFileSync(new URL('../src/routes/Diary.svelte', import.meta.url), 'utf8');
const first = diary.indexOf('  async function finishWorkout(');
const last = diary.indexOf('    // Kill any rest still counting down.', first);
assert.ok(first !== -1 && last > first);
const finishPrefix = diary.slice(first, last) + '\n}';
const date = '2026-12-05';
const timer = (d = date) => ({ date: d, paused: false });

function fixture(initialTimer) {
  let finishSave;
  const pending = new Promise(resolve => { finishSave = resolve; });
  const calls = [];
  const state = vm.createContext({
    isNative: false, isFuture: false,
    $currentDate: date, $todayLog: { id: 12, duration_min: 12 },
    $timerState: initialTimer, $timerMs: 25 * 60000,
    pauseTimer() { calls.push('pause'); state.$timerState = { ...state.$timerState, paused: true }; },
    resetTimer() { calls.push('reset'); state.$timerState = null; },
    saveWorkout(d, w) { calls.push(['save', d, w.id, w.duration_min, w.completed]); return pending; },
  });
  const finish = vm.runInContext(finishPrefix + '\nfinishWorkout', state);
  return { state, calls, finish, finishSave };
}

test('a timer for another date keeps running and does not change the saved duration', async () => {
  const other = timer('2026-12-04');
  const f = fixture(other);
  const saving = f.finish();
  f.finishSave();
  await saving;
  assert.equal(f.state.$timerState, other);
  assert.deepEqual(f.calls, [['save', date, 12, 12, 1]]);
});

test("the watch's copy of this workout's timer, taken mid-save, is still cleared", async () => {
  const f = fixture(timer());
  const saving = f.finish();
  f.state.$timerState = { ...timer(date), paused: true, fromWatch: true };
  f.finishSave();
  await saving;
  assert.equal(f.state.$timerState, null);
  assert.deepEqual(f.calls, ['pause', ['save', date, 12, 25, 1], 'reset']);
});

test('a timer for another date started during the save keeps running', async () => {
  const f = fixture(null);
  const saving = f.finish();
  const next = timer('2026-12-06');
  f.state.$timerState = next;
  f.finishSave();
  await saving;
  assert.equal(f.state.$timerState, next);
  assert.deepEqual(f.calls, [['save', date, 12, 12, 1]]);
});

test('moving to another day during the save still saves and clears the finished day', async () => {
  const f = fixture(timer());
  const saving = f.finish();
  f.state.$currentDate = '2026-12-06';
  f.finishSave();
  await saving;
  assert.equal(f.state.$timerState, null);
  assert.deepEqual(f.calls, ['pause', ['save', date, 12, 25, 1], 'reset']);
});

test('the timer used for the save is cleared if it is still current', async () => {
  const f = fixture(timer());
  const saving = f.finish();
  f.finishSave();
  await saving;
  assert.equal(f.state.$timerState, null);
  assert.deepEqual(f.calls, ['pause', ['save', date, 12, 25, 1], 'reset']);
});

// Finished at 12 minutes, its timer started again and now at 25.
async function carryOn({ sessions = [{ id: 12 }], ms = 25 * 60000, state = timer(), fails = false } = {}) {
  const f = fixture(state);
  Object.assign(f.state, {
    $todayLog: { id: 12, duration_min: 12, completed: 1 }, $todaySessions: sessions, $timerMs: ms, showSummary: false,
    handleSummaryDurationChange: async (min) => { f.calls.push(['length', min]); },
  });
  if (fails) f.state.handleSummaryDurationChange = async () => { throw new Error('refused'); };
  await f.finish().catch(() => {});
  assert.equal(f.state.showSummary, true);
  return f.calls;
}
const TWO = [{ id: 12 }, { id: 13 }];

test('time added to a finished workout is saved', async () => {
  assert.deepEqual(await carryOn(), [['length', 25], 'reset']);
  assert.deepEqual(await carryOn({ sessions: TWO, state: { ...timer(), workoutId: 12 } }), [['length', 25], 'reset']);
});

test("looking at a finished workout leaves the timer of the day's other one, or another day's, running", async () => {
  assert.deepEqual(await carryOn({ sessions: TWO, state: { ...timer(), workoutId: 13 } }), []);
  assert.deepEqual(await carryOn({ state: timer('2026-12-04') }), []);
});

test("a timer started from zero leaves a finished workout's length, and runs on", async () => {
  assert.deepEqual(await carryOn({ ms: 3 * 60000 }), []);
});

test('when the added time cannot be saved, the timer keeps it and the summary still opens', async () => {
  assert.deepEqual(await carryOn({ fails: true }), []);
});

test('the watch has its say before a finished workout\'s length is changed', () => {
  const sync = finishPrefix.indexOf('await syncWorkoutTimer()');
  assert.ok(sync > 0 && sync < finishPrefix.indexOf('if (wasAlreadyCompleted)'));
});

test('a timer the watch hands back keeps its workout, a new one started there does not take it', async () => {
  const kept = new Map();
  globalThis.localStorage ??= { getItem: k => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, String(v)), removeItem: k => kept.delete(k) };
  globalThis.requestAnimationFrame ??= () => 1;
  globalThis.cancelAnimationFrame ??= () => {};
  const { get } = await import('svelte/store');
  const t = await import('../src/stores/workoutTimer.js');
  const id = () => get(t.timerState).workoutId ?? null;
  t.startTimer(date, 0, 12);
  t.adoptTimer({ ...get(t.timerState), workoutId: undefined, paused: true, pausedElapsed: 60 });
  assert.equal(id(), 12);
  t.adoptTimer({ date, startTime: Date.now() + 5000, baseElapsed: 0, paused: false });
  assert.equal(id(), null);
  t.resetTimer();
});

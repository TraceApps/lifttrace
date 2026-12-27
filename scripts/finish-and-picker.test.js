/**
 * Finish Workout Automatically (#160), and what Add Exercise keeps when it
 * closes (#161).
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (p) => readFileSync(new URL(`../src/${p}`, import.meta.url), 'utf8');
const diary = read('routes/Diary.svelte');
const settings = read('stores/settings.js');
const picker = read('components/exercises/ExercisePicker.svelte');

test('ticking the last set finishes the workout unless that is turned off', async () => {
  assert.match(settings, /autoFinishWorkout = createSettingStore\('autoFinishWorkout', true\)/, 'on by default');
  const synced = settings.slice(settings.indexOf('SERVER_SETTINGS = new Set(['));
  assert.match(synced.slice(0, synced.indexOf(']);')), /'autoFinishWorkout'/, 'follows the account');
  const auto = diary.indexOf('finishWorkout({ auto: true })');
  assert.equal(auto, diary.lastIndexOf('finishWorkout({ auto: true })'), 'one place finishes on its own');
  // The check as it runs, once the tick is saved.
  const from = diary.lastIndexOf('    if (setJustCompleted', auto);
  const check = diary.slice(from, diary.indexOf('\n    }\n', auto) + 7);
  const done = (completed) => [{ sets: [{ completed }] }];
  const finishes = async (over = {}) => {
    const v = { setJustCompleted: true, isFuture: false, $autoFinishWorkout: true, updated: done(true), day: 'd', $currentDate: 'd', saved: { id: 1 }, $todayLog: { id: 1, exercises: done(true) }, ...over };
    let n = 0;
    await new Function(...Object.keys(v), 'finishWorkout', `return (async () => { ${check} })()`)(...Object.values(v), async () => { n++; });
    return n;
  };
  assert.equal(await finishes(), 1);
  assert.equal(await finishes({ $todayLog: { exercises: done(true) } }), 1, "a new day's workout, still without its id");
  assert.equal(await finishes({ $autoFinishWorkout: false }), 0, 'turned off');
  assert.equal(await finishes({ isFuture: true }), 0);
  assert.equal(await finishes({ updated: done(false) }), 0, 'a set still to do');
  assert.equal(await finishes({ $todayLog: { id: 1, exercises: done(false) } }), 0, 'unticked again while it was saving');
  assert.equal(await finishes({ $todayLog: { id: 2, exercises: done(true) } }), 0, 'another workout opened meanwhile');
  assert.equal(await finishes({ $currentDate: 'e' }), 0, 'another day opened meanwhile');
});

test('Add Exercise, closed after an add, forgets the search and keeps the filters', () => {
  // The handler as it runs, on a stand-in for the browser's storage.
  const body = picker.match(/onDestroy\(\(\) => \{\n([\s\S]*?)\n  \}\);/)[1];
  const close = (added) => {
    let kept = JSON.stringify({ search: 'press', category: 'chest', equipment: 'Barbell' });
    new Function('addedThisSessionIds', 'sessionStorage', 'FS_KEY', 'selectedCategory', 'selectedEquipment', body)(
      new Set(added), { setItem: (_k, v) => { kept = v; } }, 'k', 'chest', 'Barbell');
    return JSON.parse(kept);
  };
  assert.deepEqual(close([7]), { category: 'chest', equipment: 'Barbell' });
  assert.deepEqual(close([]), { search: 'press', category: 'chest', equipment: 'Barbell' }, 'nothing added: still looking');
});

test('an exercise added from its details counts as added', () => {
  assert.match(picker, /function handleAddFromInfo\(e\) \{[^}]*select\(e\.detail\);/);
});

test('a superset can hold the same exercise twice', () => {
  // Two rows with the same key stop Svelte from drawing the list.
  assert.match(read('components/diary/SupersetCard.svelte'), /\{#each exercises as ex, i \(ex\.uuid \|\| i\)\}/);
});

/**
 * How long to rest before an exercise: the program's rest, then the one
 * chosen for the exercise in the Diary, then the default. Settings promised
 * a rest per exercise, but nothing ever saved or read one.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { REST_LENGTHS, restLength, ownRest, withOwnRest, restLengthLabel } from '../src/lib/rest-length.js';

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');

test('the program first, then the exercise, then the default', () => {
  const own = { 7: 180 };
  assert.equal(restLength({ exercise_id: 7, rest_sec: 60 }, own, 90), 60);
  assert.equal(restLength({ exercise_id: 7, rest_sec: 0 }, own, 90), 180);
  assert.equal(restLength({ exercise_id: '7' }, own, 90), 180);
  assert.equal(restLength({ exercise_id: 8 }, own, 90), 90);
  assert.equal(restLength({ exercise_id: null }, own, 90), 90);
  assert.equal(restLength({ exercise_id: 7 }, null, 90), 90);
  assert.equal(ownRest(7, { 7: 'x' }), 0);
});

test('choosing a rest keeps the others, and the default clears it', () => {
  const before = { 7: 180, 8: 45 };
  assert.deepEqual(withOwnRest(before, 7, 120), { 7: 120, 8: 45 });
  assert.deepEqual(withOwnRest(before, 7, 0), { 8: 45 });
  assert.deepEqual(withOwnRest(null, 7, 60), { 7: 60 });
  assert.deepEqual(before, { 7: 180, 8: 45 });
});

test('lengths read as minutes from a minute up', () => {
  const short = (s) => `${s}s`;
  assert.deepEqual(REST_LENGTHS.map(s => restLengthLabel(s, short)),
    ['30s', '45s', '1:00', '1:15', '1:30', '2:00', '2:30', '3:00', '4:00', '5:00']);
});

test('the Diary starts the rest with it, and the watch keeps the setting', () => {
  assert.match(read('../src/routes/Diary.svelte'), /durationSec:\s+restLength\(nextEx, \$restPerExercise, \$restDuration\)/);
  assert.match(read('../android/wear/src/main/java/com/lifttrace/app/wear/Pairing.kt'), /KEPT_SETTINGS =\s+listOf\([^)]*"restPerExercise"/);
});

import assert from 'node:assert/strict';
import test from 'node:test';

import { parseHevy as parseServer } from '../server/lib/workout-import/hevy.js';
import { parseHevy as parseNative } from '../src/lib/workout-import/hevy.js';

function csv(start, end, sets = 1) {
  return [
    'title,start_time,end_time,exercise_title,set_index,weight_kg,reps',
    ...Array.from({ length: sets }, (_, i) => `Push A,"${start}","${end}",Bench Press (Barbell),${i},40,10`),
  ].join('\n');
}

for (const [platform, parse] of [['server', parseServer], ['native', parseNative]]) {
  const cases = [
    ['US export', 'Sep 2, 2024, 6:05 PM', 'Sep 2, 2024, 7:10 PM', '2024-09-02', 65],
    ['noon', 'Sep 2, 2024, 12:05 PM', 'Sep 2, 2024, 1:05 PM', '2024-09-02', 60],
    ['midnight', 'Sep 2, 2024, 12:05 AM', 'Sep 2, 2024, 12:35 AM', '2024-09-02', 30],
    ['year-end overnight', 'Dec 31, 2024, 11:45 PM', 'Jan 1, 2025, 12:30 AM', '2024-12-31', 45],
    ['leap day', 'Feb 29, 2024, 6:05 PM', 'Feb 29, 2024, 6:35 PM', '2024-02-29', 30],
    ['day-first fallback', '2 Sep 2024, 18:05', '2 Sep 2024, 19:10', '2024-09-02', 65],
    ['ISO fallback', '2024-09-02T18:05:00', '2024-09-02T19:10:00', '2024-09-02', null],
    ['invalid US end', 'Sep 2, 2024, 6:05 PM', 'Sep 2, 2024, 6:65 PM', '2024-09-02', null],
  ];

  for (const [name, start, end, date, duration] of cases) {
    test(`Hevy (${platform}): ${name} retains the workout date, duration and sets`, () => {
      const workouts = parse(csv(start, end, 2), 'kg');
      assert.equal(workouts.length, 1);
      const [workout] = workouts;
      assert.equal(workout.date, date);
      assert.equal(workout.duration_min, duration);
      assert.deepEqual(workout.exercises[0].sets.map(set => [set.weight, set.reps]), [[40, 10], [40, 10]]);
    });
  }

  for (const start of ['Feb 29, 2025, 6:05 PM', 'Sep 2, 2024, 0:05 PM', 'Sep 2, 2024, 13:05 PM']) {
    test(`Hevy (${platform}): invalid US start ${start} is rejected`, () => {
      assert.deepEqual(parse(csv(start, 'Sep 2, 2024, 7:10 PM'), 'kg'), []);
    });
  }
}

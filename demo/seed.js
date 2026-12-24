// The sample training: eight weeks of Push/Pull/Legs with steady progression,
// today's push day half done, body weight and some cardio. Dates are counted
// from today, so the demo never looks old. The exercises and their pictures
// are from the Free Exercise DB (public domain).
import { dbRun, getDb } from '../src/lib/db-native.js';
import { LtApiNative } from '../src/lib/api-native.js';
import { mapCategory, titleCase } from '../src/lib/exercise-sources/free-db.js';
import EXERCISES from './exercises.json';

const PICTURES = import.meta.glob('./img/*.webp', { eager: true, query: '?url', import: 'default' });
const picture = (id, n) => PICTURES[`./img/${id}-${n}.webp`] || null;

const call = (method, path, body = null, query = {}) => LtApiNative.handle(method, path, body, query);
const pad = n => String(n).padStart(2, '0');
function day(back) {
  const d = new Date(); d.setDate(d.getDate() - back);
  return { date: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`, weekday: d.getDay() };
}

// [exercise, working weight in lb, reps, sets]
const DAYS = {
  push: ['Push', [['Barbell Bench Press - Medium Grip', 185, 5, 4], ['Standing Military Press', 105, 6, 3], ['Barbell Incline Bench Press - Medium Grip', 145, 8, 3], ['Side Lateral Raise', 20, 12, 3], ['Triceps Pushdown', 50, 12, 3]]],
  pull: ['Pull', [['Barbell Deadlift', 275, 5, 3], ['Pullups', 0, 8, 3], ['Bent Over Barbell Row', 155, 8, 3], ['Face Pull', 40, 15, 3], ['Hammer Curls', 30, 10, 3]]],
  legs: ['Legs', [['Barbell Full Squat', 225, 5, 4], ['Romanian Deadlift', 185, 8, 3], ['Leg Press', 360, 10, 3], ['Barbell Walking Lunge', 95, 10, 3], ['Standing Calf Raises', 135, 15, 3]]],
};
const ORDER = ['push', 'pull', 'legs'];

export async function seed() {
  const settings = { localUserName: 'Alex Rivera', setupComplete: true, weightUnit: 'lbs', restTimerEnabled: true };
  for (const [key, value] of Object.entries(settings)) localStorage.setItem(`wl_${key}`, JSON.stringify(value));
  await call('PUT', '/api/settings', settings);

  const ids = {};
  for (const e of EXERCISES) {
    const { lastId } = await dbRun(
      `INSERT INTO exercises (name, category, primary_muscles, secondary_muscles, equipment, instructions, img_url, gif_url, external_id, source, is_global)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'free-db', 1)`,
      [e.name, mapCategory(e.category, e.primaryMuscles), JSON.stringify(e.primaryMuscles.map(titleCase)), JSON.stringify(e.secondaryMuscles.map(titleCase)),
        JSON.stringify(e.equipment ? [titleCase(e.equipment)] : []), e.instructions.join('\n\n'), picture(e.id, 0), picture(e.id, 1), e.id]);
    ids[e.name] = lastId;
  }

  const program = await call('POST', '/api/programs', { name: 'Push Pull Legs', description: 'Three days on repeat, five or so sessions a week. Add weight when every set hits its reps.', goal: 'strength' });
  const templates = {};
  for (const key of ORDER) {
    const [name, list] = DAYS[key];
    templates[key] = (await call('POST', '/api/templates', {
      program_id: program.id, name, day_label: `Day ${ORDER.indexOf(key) + 1}`,
      exercises: list.map(([ex, weight, reps, sets], i) => ({
        uuid: `demo-${key}-${i}`, exercise_id: ids[ex], exercise_name: ex,
        target_sets: sets, target_reps: String(reps), target_weight: weight || null, rest_sec: weight >= 100 ? 150 : 90, sets: [],
      })),
    })).id;
  }
  await call('POST', `/api/programs/${program.id}/activate`, {});

  // Weight goes up about 2% a week, to the nearest 5 lb.
  let n = 0;
  const uid = () => `demo-${++n}`;
  const exercisesFor = (key, week, doneUpTo = Infinity) => DAYS[key][1].map(([name, base, reps, sets], i) => ({
    uuid: uid(), exercise_id: ids[name], exercise_name: name,
    sets: Array.from({ length: sets }, (_, s) => ({
      uuid: uid(), reps: reps - (s === sets - 1 && week % 2 ? 1 : 0), weight: Math.round((base * (0.86 + week * 0.02)) / 5) * 5,
      completed: i < doneUpTo || (i === doneUpTo && s < 2), warmup: false, rpe: null,
    })),
  }));
  const log = (date, key, week, extra, doneUpTo) => call('PUT', `/api/workout/${date}`, {
    name: DAYS[key][0], template_id: templates[key], program_id: program.id, notes: '', exercises: exercisesFor(key, week, doneUpTo), ...extra,
  });

  // The last session before today is always legs, so today's push follows it.
  const trained = [];
  for (let back = 56; back >= 1; back--) if (![0, 3].includes(day(back).weekday)) trained.push(back);
  const skip = trained.length % 3;
  for (const [i, back] of trained.slice(skip).entries()) {
    await log(day(back).date, ORDER[i % 3], Math.floor((56 - back) / 7), { duration_min: 58 + (back % 9), completed: true });
  }
  await log(day(0).date, 'push', 8, { duration_min: 34, completed: false }, 3);

  for (let back = 56; back >= 0; back -= 4) {
    await call('PUT', `/api/body-stats/${day(back).date}`, { stats: { weight: Math.round((186.5 - (56 - back) * 0.06) * 10) / 10 } });
  }
  for (let back = 53; back >= 1; back--) {
    if (day(back).weekday !== 0) continue; // a Sunday run
    await call('POST', '/api/cardio', { date: day(back).date, activity: 'Running', duration_min: 28 + (back % 6), distance: 3.1, distance_unit: 'mi', avg_hr: 148 + (back % 5) });
  }
  await (await getDb()).save();
}

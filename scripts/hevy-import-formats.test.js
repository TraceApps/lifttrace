/**
 * Hevy exports (#174). A file exported from Hevy's website came back as "No
 * workouts found in file": its dates read "Oct 28, 2026, 6:04 PM", and only
 * the app's "28 Oct 2026, 18:04" was read. Dates also follow the language
 * (an app in German writes "13 Okt. 2026"), units follow the account
 * (weight_lbs, distance_miles), the website keeps a note's line breaks inside
 * quotes, and a byte-order mark or semicolons occur. The fixtures below are
 * written here in those shapes.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { parseHevy, hevyDateTime } from '../server/lib/workout-import/hevy.js';
import { parseCsv, csvRecords } from '../server/lib/workout-import/common.js';
import { parseCsv as phoneParseCsv } from '../src/lib/workout-import/common.js';

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const HEAD_KG = '"title","start_time","end_time","description","exercise_title","superset_id","exercise_notes","set_index","set_type","weight_kg","reps","distance_km","duration_seconds","rpe"';
const HEAD_LB = '"title","start_time","end_time","description","exercise_title","superset_id","exercise_notes","set_index","set_type","weight_lbs","reps","distance_miles","duration_seconds","rpe"';
const summary = (w) => w.map(x => ({ date: x.date, name: x.name, min: x.duration_min, notes: x.notes, ex: x.exercises.map(e => [e.exercise_name, e.sets.map(s => [s.weight, s.reps, s.distance_m || 0])]) }));

test('the website export (US): dates with AM/PM, pounds, miles, a note over two lines', () => {
  const csv = [
    HEAD_LB,
    '"Upper B","Oct 28, 2026, 6:04 PM","Oct 28, 2026, 7:10 PM","Felt strong.\r\nNew gym.","Chest Press (Machine)",,"",0,"normal",120,10,,,',
    '"Upper B","Oct 28, 2026, 6:04 PM","Oct 28, 2026, 7:10 PM","Felt strong.\r\nNew gym.","Chest Press (Machine)",,"",1,"normal",130,8,,,',
    '"Cardio","Sept 30, 2026, 12:15 AM","Sept 30, 2026, 12:45 AM","","Rowing Machine",,"",0,"normal",,,1.25,1800,',
  ].join('\r\n') + '\r\n';
  assert.deepEqual(summary(parseHevy(csv, 'kg')), [
    { date: '2026-09-30', name: 'Cardio', min: 30, notes: '', ex: [['Rowing Machine', [[0, 0, 2011.68]]]] },
    { date: '2026-10-28', name: 'Upper B', min: 66, notes: 'Felt strong.\nNew gym.', ex: [['Chest Press (Machine)', [[54.43, 10, 0], [58.97, 8, 0]]]] },
  ]);
  assert.deepEqual(parseHevy(csv, 'lbs')[1].exercises[0].sets.map(s => s.weight), [120, 130], 'pounds stay pounds');
});

test('the app export in German, with a byte-order mark, and in English with a written-out line break', () => {
  const de = '\uFEFF' + [HEAD_KG,
    '"Oberkörper","13 Okt. 2026, 18:04","13 Okt. 2026, 19:00","","Bankdrücken (Langhantel)",,"",0,"normal",80,5,,,',
    '"Oberkörper","13 Okt. 2026, 18:04","13 Okt. 2026, 19:00","","Klimmzug",,"",0,"normal",,8,,,',
  ].join('\r\n');
  assert.deepEqual(summary(parseHevy(de, 'kg')), [
    { date: '2026-10-13', name: 'Oberkörper', min: 56, notes: '', ex: [['Bankdrücken (Langhantel)', [[80, 5, 0]]], ['Klimmzug', [[0, 8, 0]]]] },
  ]);
  const en = [HEAD_KG, '"Push A","28 Oct 2026, 18:04","28 Oct 2026, 19:06","Slept badly\\nstill moved well","Bench Press (Barbell)",,"",0,"normal",80,5,,,8'].join('\n');
  const [w] = parseHevy(en, 'kg');
  assert.equal(w.notes, 'Slept badly\nstill moved well');
  assert.equal(w.duration_min, 62);
  assert.equal(w.exercises[0].sets[0].rpe, 8);
});

test('a semicolon-separated export', () => {
  const csv = [HEAD_KG.replace(/,/g, ';'), '"Legs";"26.01.2024, 18:03";"26.01.2024, 19:03";"";"Squat";;"";0;"normal";100;5;;;'].join('\n');
  assert.deepEqual(summary(parseHevy(csv, 'kg')), [{ date: '2024-01-26', name: 'Legs', min: 60, notes: '', ex: [['Squat', [[100, 5, 0]]]] }]);
});

test('every date shape Hevy writes reads as the same day and time', () => {
  const want = { date: '2024-01-26', minutes: 18 * 60 + 3 };
  for (const raw of [
    '26 Jan 2024, 18:03', '26 janv. 2024, 18:03', '26 de jan. de 2024, 18:03', '26 янв. 2024 г., 18:03',
    '26 Oca 2024 18:03', '26 1月 2024, 18:03', '26 1월 2024, 18:03', '26 ene 2024, 18:03', '26 gen 2024, 18:03',
    '26 sty 2024, 18:03', '26 Jan. 2024, 18:03',
    'Jan 26, 2024, 6:03 PM', 'Jan 26, 2024, 6:03\u202fPM', 'Jan 26, 2024, 6:03 p.m.', 'Jan 26, 2024, 6:03 p. m.',
    '26.01.2024, 18:03', '2024/01/26 18:03', '2024. 1. 26. 오후 6:03', '2024年1月26日 下午6:03', '2024年1月26日 晚上6:03',
    '2024-01-26 18:03:00', '2024-01-26T18:03', '٢٦ يناير ٢٠٢٤, 18:03',
  ]) {
    assert.deepEqual(hevyDateTime(raw), want, raw);
  }
  assert.deepEqual(hevyDateTime('Sept 3, 2024, 12:30 AM'), { date: '2024-09-03', minutes: 30 });
  assert.deepEqual(hevyDateTime('2024年1月26日 中午12:10'), { date: '2024-01-26', minutes: 12 * 60 + 10 });
  assert.deepEqual(hevyDateTime('26 Jan 2024'), { date: '2024-01-26', minutes: null });
  assert.deepEqual(hevyDateTime('Jan 26, 2024, 6:03PM'), { date: '2024-01-26', minutes: 18 * 60 + 3 }, 'no space before PM');
  for (const bad of ['', 'yesterday', '31 Foo 2024, 10:00', '2024-13-01', '30 Feb 2026, 10:00', '2026-04-31']) assert.equal(hevyDateTime(bad), null, bad);
});

test('every English and German month reads (no month word dropped as shared by two languages)', () => {
  const en = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const de = ['Jan.', 'Feb.', 'März', 'Apr.', 'Mai', 'Juni', 'Juli', 'Aug.', 'Sept.', 'Okt.', 'Nov.', 'Dez.'];
  en.forEach((m, i) => assert.equal(hevyDateTime(`5 ${m} 2025, 10:00`)?.date, `2025-${String(i + 1).padStart(2, '0')}-05`, m));
  de.forEach((m, i) => assert.equal(hevyDateTime(`5 ${m} 2025, 10:00`)?.date, `2025-${String(i + 1).padStart(2, '0')}-05`, m));
});

test('slash dates with the year last follow what the file shows, and are refused when it shows nothing', () => {
  const file = (dates) => [HEAD_KG, ...dates.map(d => `"W","${d}, 10:00","${d}, 11:00","","Squat",,"",0,"normal",100,5,,,`)].join('\n');
  assert.deepEqual(parseHevy(file(['03/12/2023', '25/12/2023']), 'kg').map(w => w.date), ['2023-12-03', '2023-12-25'], 'day first');
  assert.deepEqual(parseHevy(file(['03/12/2023', '12/25/2023']), 'kg').map(w => w.date), ['2023-03-12', '2023-12-25'], 'month first');
  assert.throws(() => parseHevy(file(['03/12/2023']), 'kg'), /dates in this Hevy file couldn't be read/);
});

test('the CSV reader keeps line breaks inside quotes, drops a byte-order mark and blank lines, on server and phone', () => {
  const csv = '\uFEFF"a","b"\r\n"x ""q""","line one\r\nline two"\r\n\r\n  \r\n1,2';
  const want = [{ a: 'x "q"', b: 'line one\nline two' }, { a: '1', b: '2' }];
  assert.deepEqual(parseCsv(csv, ','), want);
  assert.deepEqual(phoneParseCsv(csv, ','), want);
  assert.deepEqual(csvRecords('a,b\n,,\n', ','), [['a', 'b'], ['', '', '']], 'a row of empty fields is still a row');
  // A quote in the middle of a field is just a quote: it can't swallow the rows after it.
  assert.deepEqual(parseCsv('name,reps\nBox Jump 24",5\nSquat,8\n', ','), [{ name: 'Box Jump 24"', reps: '5' }, { name: 'Squat', reps: '8' }]);
});

test('the phone imports with the same Hevy parser', () => {
  assert.equal(read('../src/lib/workout-import/hevy.js'), read('../server/lib/workout-import/hevy.js'));
  const fn = (s) => s.slice(s.indexOf('export function csvRecords'), s.indexOf('const KG_TO_LBS'));
  assert.equal(fn(read('../src/lib/workout-import/common.js')), fn(read('../server/lib/workout-import/common.js')));
});

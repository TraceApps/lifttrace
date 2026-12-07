import { parseCsv, convertWeight } from './common.js';

/**
 * Hevy CSV export format:
 *   title,start_time,end_time,description,exercise_title,superset_id,
 *   exercise_notes,set_index,set_type,weight_kg,reps,distance_km,
 *   duration_seconds,rpe
 *
 * One row per set. Start/end times give us workout duration. Has superset_id
 * which we preserve.
 *
 * Hevy publishes no spec, and the file varies (lifttrace#174):
 * - Units follow the account: weight_kg or weight_lbs, distance_km or
 *   distance_miles.
 * - Dates follow the language and where it was exported: the app writes
 *   "28 Oct 2026, 18:04" with the month in the app's language ("13 Okt.
 *   2026", "26 янв. 2024 г.", "26 1月 2024"), the website "Oct 28, 2026,
 *   6:04 PM", "26.01.2024, 18:03", "2024/01/26 18:03" or "2024年1月26日
 *   下午6:03". A spreadsheet that saved it may have made it ISO.
 * - A semicolon instead of a comma, and a byte-order mark, both occur.
 */
export function parseHevy(csvText, userUnit) {
  const text = String(csvText ?? '').replace(/^\uFEFF/, '');
  const head = text.slice(0, text.search(/\r?\n|$/));
  const delim = (head.match(/;/g) || []).length > (head.match(/,/g) || []).length ? ';' : ',';
  const rows = parseCsv(text, delim);
  if (rows.length === 0) return [];

  const f = {
    title:         'title',
    startTime:     'start_time',
    endTime:       'end_time',
    description:   'description',
    exercise:      'exercise_title',
    supersetId:    'superset_id',
    exerciseNotes: 'exercise_notes',
    setIndex:      'set_index',
    setType:       'set_type',
    reps:          'reps',
    durationSec:   'duration_seconds',
    rpe:           'rpe',
  };
  // The weight and distance of a row, in whichever unit columns the file has
  // (the filled one when it has both).
  const weightOf = (row) => {
    if (row.weight_kg) return convertWeight(row.weight_kg, 'kg', userUnit);
    if (row.weight_lbs) return convertWeight(row.weight_lbs, 'lbs', userUnit);
    return 0;
  };
  const kmOf = (row) => {
    const km = parseFloat(row.distance_km || '');
    if (km > 0) return km;
    const mi = parseFloat(row.distance_miles || '');
    return mi > 0 ? mi * 1.609344 : 0;
  };

  // Slash dates with the year last ("03/12/2023") are day-first or
  // month-first: the file as a whole says which, or they aren't read.
  const slashOrder = _slashOrder(rows.map(r => r[f.startTime] || ''));

  // Group by (title + start_time) since Hevy workouts can share a title
  // across multiple days (e.g. "Push Day" logged every Monday).
  const byKey = new Map();
  let undated = 0;
  for (const row of rows) {
    const title = row[f.title] || 'Workout';
    const startRaw = row[f.startTime] || '';
    if (!startRaw) continue;

    const start = hevyDateTime(startRaw, slashOrder);
    if (!start) { undated++; continue; }
    const date = start.date;

    const exName = row[f.exercise] || '';
    if (!exName) continue;

    const weight = weightOf(row);
    const reps = parseInt(row[f.reps] || '0', 10) || 0;
    // Timed set (issue #89): Hevy exports holds with duration_seconds and no
    // reps. Previously read and discarded, so they arrived as empty sets.
    const durationSec = Math.round(parseFloat(row[f.durationSec] || '0')) || 0;
    const timed = durationSec > 0 && reps === 0;
    // Distance set (issue #119): rows, runs, sleds and carries come with
    // a distance and no reps. A duration beside it (a timed run) is kept.
    const km = kmOf(row);
    const distanceM = km > 0 && reps === 0 ? Math.round(km * 1000 * 1000) / 1000 : 0;
    const rpe = parseFloat(row[f.rpe] || '') || null;
    const setType = (row[f.setType] || 'normal').toLowerCase();
    const exerciseNotes = row[f.exerciseNotes] || '';
    const ssIdRaw = row[f.supersetId] || '';
    const supersetId = ssIdRaw && ssIdRaw !== '-1' ? String(Number(ssIdRaw) || ssIdRaw) : null;

    const key = `${date}|${title}|${startRaw}`;
    if (!byKey.has(key)) {
      byKey.set(key, {
        date,
        name: title,
        start,
        end: hevyDateTime(row[f.endTime] || '', slashOrder),
        // The app writes a note's line breaks as a literal \n.
        description: (row[f.description] || '').replace(/\\n/g, '\n'),
        exerciseOrder: [],            // preserves CSV order
        byExercise: new Map(),
        supersetIdMap: new Map(),     // hevy-ss-id -> our numeric id
      });
    }
    const workout = byKey.get(key);
    if (!workout.byExercise.has(exName)) {
      workout.byExercise.set(exName, { supersetIdRaw: supersetId, notes: exerciseNotes, sets: [] });
      workout.exerciseOrder.push(exName);
    }
    workout.byExercise.get(exName).sets.push({
      reps, weight, completed: true,
      ...(timed ? { duration_sec: durationSec } : {}),
      ...(distanceM ? { distance_m: distanceM } : {}),
      notes: rpe ? `${setType !== 'normal' ? setType + ' ' : ''}RPE ${rpe}`.trim()
                 : (setType !== 'normal' ? setType : ''),
      rpe,
    });
  }
  // Rows there, and not one date read: say so, rather than "no workouts".
  if (byKey.size === 0 && undated > 0) {
    throw new Error("The dates in this Hevy file couldn't be read. Export it again from Hevy and import the file as it comes, without opening it in a spreadsheet first.");
  }

  // Flatten + assign numeric superset_ids (Hevy exports ss ids per-workout as
  // arbitrary strings/numbers; we remap to our own integer ids per workout).
  const out = [];
  for (const workout of byKey.values()) {
    let nextSsId = 1;
    const ssMap = new Map(); // rawSsId -> numeric
    const exercises = [];
    for (const exName of workout.exerciseOrder) {
      const ex = workout.byExercise.get(exName);
      let mySsId = null;
      if (ex.supersetIdRaw) {
        if (!ssMap.has(ex.supersetIdRaw)) ssMap.set(ex.supersetIdRaw, nextSsId++);
        mySsId = ssMap.get(ex.supersetIdRaw);
      }
      exercises.push({
        sourceName: exName,
        exercise_id: null,
        exercise_name: exName,
        superset_id: mySsId,
        superset_size: 1,     // back-fill below
        sets: ex.sets,
        // Distance when any set has one and none has reps: a warm-up row
        // with only a time must not make the whole run a hold.
        ...(ex.sets.some(s => s.distance_m > 0) && !ex.sets.some(s => s.reps > 0) ? { set_type: 'distance' }
          : ex.sets.length && ex.sets.every(s => s.duration_sec > 0) ? { set_type: 'time' } : {}),
      });
    }
    // Back-fill superset_size
    const ssCounts = new Map();
    for (const ex of exercises) if (ex.superset_id != null) ssCounts.set(ex.superset_id, (ssCounts.get(ex.superset_id) || 0) + 1);
    for (const ex of exercises) if (ex.superset_id != null) ex.superset_size = ssCounts.get(ex.superset_id);

    out.push({
      date: workout.date,
      name: workout.name,
      notes: workout.description,
      duration_min: _durationMin(workout.start, workout.end),
      exercises,
    });
  }
  out.sort((a, b) => a.date.localeCompare(b.date));
  return out;
}

// ── Dates ─────────────────────────────────────────────────────────────────

// Hevy's languages (and a few near them), whose month names a date may use.
const LANGS = ['en', 'de', 'fr', 'es', 'it', 'pt', 'ru', 'uk', 'tr', 'pl', 'nl', 'ca', 'cs', 'sv', 'da', 'nb', 'fi', 'id', 'vi', 'ar', 'hi'];
const DIGITS = /[٠-٩۰-۹०-९]/g;

/** A month word as dates write it, folded: case, accents, dots and a "de" aside. */
function _foldMonth(w) {
  return String(w).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/[.॰]/g, '').trim();
}

let _months = null;
/**
 * Month words in every language above, short and long, from the platform's
 * own locale data (Node and every browser carry it). A word two languages
 * use for different months is left out, so it can't read wrong.
 */
function _monthWords() {
  if (_months) return _months;
  const map = new Map();
  const clash = new Set();
  const add = (word, m) => {
    const k = _foldMonth(word);
    if (!k || /\d/.test(k)) return;
    if (map.has(k) && map.get(k) !== m) clash.add(k);
    else map.set(k, m);
  };
  for (const lang of LANGS) {
    for (let m = 1; m <= 12; m++) {
      const d = new Date(Date.UTC(2024, m - 1, 15));
      for (const month of ['short', 'long']) {
        try {
          add(new Intl.DateTimeFormat(lang, { month, timeZone: 'UTC' }).format(d), m);
          // The form inside a date ("26 de jan. de 2024", Russian genitive).
          const parts = new Intl.DateTimeFormat(lang, { day: 'numeric', month, year: 'numeric', timeZone: 'UTC' }).formatToParts(d);
          for (const p of parts) if (p.type === 'month') add(p.value, m);
        } catch { /* a language the platform lacks */ }
      }
    }
  }
  add('Sept', 9); // the US website's September
  for (const k of clash) map.delete(k);
  _months = map;
  return map;
}

/** The month a word names, or null. "1月" and "1월" name it by number. */
function _month(word) {
  const num = String(word).match(/^(\d{1,2})\s*[月월]$/);
  if (num) return +num[1];
  return _monthWords().get(_foldMonth(word)) || null;
}

const pad = (n) => String(n).padStart(2, '0');
// A real calendar day only: 30 Feb is refused, not imported.
const _ymd = (y, m, d) => (m >= 1 && m <= 12 && d >= 1 && new Date(Date.UTC(y, m - 1, d)).getUTCDate() === d ? `${y}-${pad(m)}-${pad(d)}` : null);

/** "day-first" or "month-first" for a file's year-last slash dates, or null when none of them says. */
function _slashOrder(raws) {
  for (const raw of raws) {
    const m = String(raw).match(/^\s*(\d{1,2})\/(\d{1,2})\/(\d{4})/);
    if (!m) continue;
    if (+m[1] > 12) return 'day-first';
    if (+m[2] > 12) return 'month-first';
  }
  return null;
}

/**
 * A Hevy start or end time as { date: 'YYYY-MM-DD', minutes } (minutes into
 * the day, null when there's no time), or null when it can't be read.
 * `slashOrder`: how this file writes "03/12/2023" (_slashOrder).
 */
export function hevyDateTime(raw, slashOrder = null) {
  let s = String(raw ?? '').replace(DIGITS, c => String(c.charCodeAt(0) - (c >= '०' ? 0x966 : c >= '۰' ? 0x6F0 : 0x660)))
    .replace(/\s+/g, ' ').trim();
  if (!s) return null;
  let date = null, rest = '', m;
  if ((m = s.match(/^(\d{4})\s*[-/.年년]\s*(\d{1,2})\s*[-/.月월]\s*(\d{1,2})\s*[.日일]?/))) {
    // 2024-01-26, 2024/01/26, 2024. 1. 26., 2024年1月26日, 2024년 1월 26일
    date = _ymd(+m[1], +m[2], +m[3]);
  } else if ((m = s.match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})/))) {
    // 26.01.2024
    date = _ymd(+m[3], +m[2], +m[1]);
  } else if ((m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/))) {
    // 26/01/2024 or 01/26/2024, as the file says
    if (slashOrder === 'day-first') date = _ymd(+m[3], +m[2], +m[1]);
    else if (slashOrder === 'month-first') date = _ymd(+m[3], +m[1], +m[2]);
  } else if ((m = s.match(/^(\d{1,2})\.?\s+(?:de\s+)?(\d{1,2}\s*[月월]|[^\s\d,]+)\s+(?:de\s+|del\s+)?(\d{4})/i))) {
    // 28 Oct 2026, 13 Okt. 2026, 26 de jan. de 2024, 26 янв. 2024 г., 26 1月 2024
    const mon = _month(m[2]);
    date = mon ? _ymd(+m[3], mon, +m[1]) : null;
  } else if ((m = s.match(/^([^\s\d,]+)\s+(\d{1,2}),?\s+(\d{4})/))) {
    // Oct 28, 2026 and Sept 28, 2026
    const mon = _month(m[1]);
    date = mon ? _ymd(+m[3], mon, +m[2]) : null;
  }
  if (!date) return null;
  rest = s.slice(m[0].length);
  const t = rest.match(/(\d{1,2})[:.](\d{2})/);
  let minutes = null;
  if (t) {
    let h = +t[1];
    const min = +t[2];
    const pm = /(?:^|[^a-z])p\.?\s?m\b|下午|晚上|中午|午後|오후/i.test(rest);
    const am = /(?:^|[^a-z])a\.?\s?m\b|上午|早上|凌晨|午前|오전/i.test(rest);
    if (pm && h < 12 && !(/中午/.test(rest) && h >= 11)) h += 12;
    if (am && h === 12) h = 0;
    if (h < 24 && min < 60) minutes = h * 60 + min;
  }
  return { date, minutes };
}

function _durationMin(start, end) {
  if (!start || !end || start.minutes == null || end.minutes == null) return null;
  const days = (Date.parse(`${end.date}T00:00:00Z`) - Date.parse(`${start.date}T00:00:00Z`)) / 86400000;
  const mins = days * 1440 + end.minutes - start.minutes;
  return mins > 0 && mins < 600 ? mins : null;
}

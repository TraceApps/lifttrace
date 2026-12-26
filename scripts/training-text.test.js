// The training screens (Diary, Programs, Exercises) in any language: no
// English written into the markup, and dates and "3d ago" in the app's
// language (issue #187).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { parse } from 'svelte/compiler';
import { dateLocale, relDay, relMoment, weekdayNames, monthNames } from '../src/lib/rel-time.js';
import { categoryLabel, goalLabel } from '../src/lib/training-labels.js';
import { CATEGORIES, GOALS } from '../src/lib/workout.js';

const root = new URL('../src/', import.meta.url);
const dir = (d) => readdirSync(new URL(d, root)).filter(f => f.endsWith('.svelte')).map(f => d + f);
const FILES = [
  ...['Diary', 'Programs', 'ProgramDetail', 'WorkoutEditor', 'Exercises', 'ExerciseDetail'].map(n => `routes/${n}.svelte`),
  ...dir('components/diary/'), ...dir('components/exercises/'), ...dir('components/programs/'),
  ...['WorkoutModeBar', 'ui/DatePicker', 'ui/DateInput', 'ui/Dialog'].map(n => `components/${n}.svelte`),
];
const SHOWN = /^(placeholder|title|aria-label|label|alt|message|confirmText|cancelText)$/;
const SAME_EVERYWHERE = /^(MB|RPE|lbs?|kg|https?:\S+)$/;

test('no English in the markup of the training screens', () => {
  const found = [];
  for (const file of FILES) {
    const src = readFileSync(new URL(file, root), 'utf8');
    const check = (node, text) => {
      const t = text.replace(/\s+/g, ' ').trim();
      if (/[A-Za-z]{2,}/.test(t) && !SAME_EVERYWHERE.test(t)) found.push(`${file}:${src.slice(0, node.start).split('\n').length} ${t}`);
    };
    const walk = (n) => {
      if (!n || typeof n !== 'object') return;
      if (Array.isArray(n)) return n.forEach(walk);
      if (n.type === 'RegularElement' && n.attributes.some(a => a.name === 'class' && JSON.stringify(a.value).includes('material-symbols'))) return;
      if (n.type === 'Attribute') {
        if (SHOWN.test(n.name) && Array.isArray(n.value)) n.value.filter(v => v.type === 'Text').forEach(v => check(v, v.data));
        return;
      }
      if (n.type === 'Text') check(n, n.data);
      for (const k in n) if (!['parent', 'loc', 'metadata'].includes(k)) walk(n[k]);
    };
    walk(parse(src, { modern: true }).fragment);
  }
  assert.deepEqual(found, []);
});

const en = JSON.parse(readFileSync(new URL('i18n/en.json', root), 'utf8'));
const t = (key, opts) => {
  const text = key.split('.').reduce((o, k) => o?.[k], en);
  assert.equal(typeof text, 'string', key);
  return text.replace(/\{(\w+)\}/g, (_, k) => opts.values[k]);
};

test('a message with a placeholder is never used without its value', () => {
  const missing = [];
  for (const file of FILES) {
    const src = readFileSync(new URL(file, root), 'utf8');
    for (const [, key] of src.matchAll(/\$_\('([\w.]+)'\)/g)) {
      const text = key.split('.').reduce((o, k) => o?.[k], en);
      if (typeof text !== 'string' || /\{\s*\w+/.test(text)) missing.push(`${file} ${key}: ${text}`);
    }
  }
  assert.deepEqual(missing, []);
});

test('days and moments read as before in English', () => {
  const now = new Date('2026-12-26T15:00:00');
  const cases = { '2026-12-26': 'today', '2026-12-25': 'yesterday', '2026-12-23': '3d ago', '2026-12-12': '2w ago', '2026-10-26': '2mo ago', '2024-12-26': '2y ago', '': '' };
  for (const [d, want] of Object.entries(cases)) assert.equal(relDay(d, t, now), want, d);
  const ago = (min) => relMoment(now.getTime() - min * 60000, t, 'en', now.getTime());
  assert.deepEqual([0, 1, 5, 120, 60 * 24 * 3].map(ago), ['just now', 'just now', '5m ago', '2h ago', '3d ago']);
});

test('dates follow the app language, and keep the device region in the same one', () => {
  assert.equal(dateLocale('fr', 'en-US'), 'fr');
  assert.equal(dateLocale('en', 'en-GB'), 'en-GB');
  assert.equal(dateLocale('zh-Hans', 'zh-CN'), 'zh-CN');
  assert.equal(dateLocale(null, 'en-US'), undefined);
  assert.deepEqual(weekdayNames('en'), ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa']);
  assert.deepEqual(weekdayNames('fr'), ['di', 'lu', 'ma', 'me', 'je', 've', 'sa']);
  assert.equal(monthNames('en')[0], 'Jan');
  assert.equal(monthNames('fr')[1], 'févr.');
});

test('every category and goal has a name, and an unknown one shows as it is', () => {
  for (const { id } of CATEGORIES) assert.notEqual(categoryLabel(id, t), id);
  for (const { id } of GOALS) assert.notEqual(goalLabel(id, t), id);
  assert.equal(categoryLabel('Chest', t), 'Chest');
  assert.equal(categoryLabel('Olympic', t), 'Olympic');
  assert.equal(categoryLabel(null, t), 'Uncategorized');
  assert.equal(goalLabel('Powerlifting', t), 'Powerlifting');
});

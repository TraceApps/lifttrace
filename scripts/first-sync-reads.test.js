/**
 * The Android app right after signing in to a server: until the first sync
 * has filled the phone's copy, an empty answer from it is not the truth, and
 * the Diary said "Ready to train?" over a workout the server had. Runs
 * src/lib/apiFetch.js with its platform imports replaced by stand-ins.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const source = readFileSync(new URL('../src/lib/apiFetch.js', import.meta.url), 'utf8');
const SERVER = 'https://lifttrace.test';

function phone({ pulledAt = null, local, server }) {
  const asked = [];
  const window = { fetch: async (url) => { asked.push(String(url).replace(SERVER, '')); return server(); }, dispatchEvent() {} };
  vm.runInNewContext(source.replace(/^import .*;$/gm, '').replace(/^export /gm, '')
    .replaceAll("import('./sync.js')", 'Promise.resolve(sync)')
    .replaceAll("import('./db-native.js')", 'Promise.resolve(db)') + '\ninstallApiFetch();', {
    window, FormData, Headers, Response, URL, AbortSignal, CustomEvent, setTimeout: () => {},
    isNative: true, say: (k, en) => en, getServerUrl: () => SERVER, getAuthToken: () => null,
    accountGen: () => 0, copyMoving: () => false, newClientKey: () => 'k', installOffline() {}, offlineFetch() {},
    isInterceptable: (u) => u.startsWith('/api/'), ownOrigins: () => [],
    LtApiNative: { handle: async () => local },
    sync: { runSync: async () => {}, lastSyncDoneAt: () => 0 },
    db: { getSyncMeta: async (k) => (k === 'last_pull_at' ? pulledAt : null) },
  });
  return { get: async (p) => (await window.fetch(p)).json(), asked };
}
const push = { workout: { id: 49, name: 'Push' } };
const DAY = '/api/workout/2026-12-27';

test('before the first sync is done, an empty day or list is asked of the server', async () => {
  let p = phone({ local: { workout: null }, server: () => Response.json(push) });
  assert.deepEqual(await p.get(DAY), push);
  assert.deepEqual(p.asked, [DAY]);
  p = phone({ local: [], server: () => Response.json([{ id: 1 }]) });
  assert.deepEqual(await p.get('/api/programs'), [{ id: 1 }]);
});

test('with no connection then, the phone answers after all', async () => {
  const p = phone({ local: { workout: null }, server: () => { throw new TypeError('offline'); } });
  assert.deepEqual(await p.get(DAY), { workout: null });
});

test('what the phone has is shown as it is, synced or not', async () => {
  const p = phone({ local: push, server: () => assert.fail('asked the server') });
  assert.deepEqual(await p.get(DAY), push);
});

test('once synced, an empty day is an empty day, with no request', async () => {
  const p = phone({ pulledAt: '2026-12-27T18:27:38Z', local: { workout: null }, server: () => assert.fail('asked the server') });
  assert.deepEqual(await p.get(DAY), { workout: null });
});

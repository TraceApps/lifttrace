import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const source = readFileSync(new URL('../src/lib/apiFetch.js', import.meta.url), 'utf8');

function install(serverUrl, serverFetch) {
  const calls = { local: [], queued: [] };
  const nativeReply = { imported: 1 };
  const window = { fetch: serverFetch, dispatchEvent() {} };
  const adapters = {
    window, FormData, Headers, Response, URL, AbortSignal, CustomEvent,
    isNative: true,
    getServerUrl: () => serverUrl,
    getAuthToken: () => null,
    accountGen: () => 0,
    copyMoving: () => false,
    newClientKey: () => 'unused',
    LtApiNative: {
      async handle(...args) {
        calls.local.push(args);
        if (args[1].startsWith('/api/workout-import/') && !(args[2] instanceof FormData)) {
          throw new Error('missing workout file');
        }
        return nativeReply;
      },
    },
    isInterceptable: url => url.startsWith('/api/'),
    ownOrigins: () => [],
    installOffline: () => assert.fail('unexpected web setup'),
    setTimeout: () => {}, // The mirror timeout does not affect the response under test.
    syncAdapter: {
      beginQueueWrite: () => () => {},
      describeEdit: async () => null,
      enqueueWrite: async (...args) => { calls.queued.push(args); return 1; },
      settleQueuedWrite: async () => {},
      workoutDateOf: () => null,
    },
  };
  // Run the interceptor with the platform imports replaced by stand-ins.
  const nativeSource = source.replace(/^import .*;$/gm, '')
    .replace(/^export /gm, '')
    .replaceAll("import('./sync.js')", 'Promise.resolve(syncAdapter)');
  vm.runInNewContext(nativeSource + '\ninstallApiFetch();', adapters);
  return { window, calls, nativeReply };
}

const server = 'https://lifttrace.test';
function upload() {
  const body = new FormData();
  body.set('file', new Blob(['exercise,sets\nSquat,1']), 'workouts.csv');
  return { method: 'POST', body };
}

test('a connected workout preview cannot be queued locally after losing connectivity', async () => {
  const { window, calls } = install(server, async () => { throw new TypeError('offline'); });
  const res = await window.fetch('/api/workout-import/preview', upload());
  assert.equal(res.status, 503);
  assert.equal((await res.json()).offline, true);
  assert.deepEqual(calls, { local: [], queued: [] });
});

test('a connected import with a lost commit reply has unknown outcome and is never retried', async () => {
  const writes = [];
  const init = upload();
  const { window, calls } = install(server, async (url, request) => {
    writes.push([url, request.body]);
    throw new TypeError('connection closed after save');
  });
  const res = await window.fetch('/api/workout-import/commit?source=hevy', init);
  assert.equal(res.status, 503);
  assert.equal((await res.json()).code, 'workout_import_outcome_unknown');
  assert.deepEqual(writes, [[server + '/api/workout-import/commit?source=hevy', init.body]]);
  assert.deepEqual(calls, { local: [], queued: [] });
});

test('connected workout imports preserve the file and any received server response', async () => {
  for (const status of [200, 400]) {
    const init = upload();
    const reply = Response.json({ imported: 1 }, { status });
    const { window, calls } = install(server, async (_, request) => {
      assert.equal(request.body, init.body);
      return reply;
    });
    assert.equal(await window.fetch('/api/workout-import/commit', init), reply);
    assert.deepEqual(calls, { local: [], queued: [] });
  }
});

test('standalone imports still pass the original file to SQLite routing', async () => {
  const { window, calls, nativeReply } = install('', async () => assert.fail('unexpected network'));
  const init = upload();
  const res = await window.fetch('/api/workout-import/commit', init);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), nativeReply);
  assert.equal(calls.local.length, 1);
  assert.equal(calls.local[0][2], init.body);
  assert.deepEqual(calls.queued, []);
});

test('unrelated connected writes still queue', async () => {
  const { window, calls } = install(server, async () => { throw new TypeError('offline'); });
  const res = await window.fetch('/api/user/settings', { method: 'PUT', body: '{"showTips":true}' });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).queued, true);
  assert.equal(calls.queued.length, 1);
  assert.equal(calls.local.length, 1);
});

const importView = readFileSync(new URL('../src/components/settings/SettingsWorkoutImport.svelte', import.meta.url), 'utf8');
const runCommitSource = importView.slice(importView.indexOf('  async function runCommit()'), importView.indexOf('  function resetImport()'));

async function runCommitWith(reply) {
  const messages = [];
  const scope = {
    FormData,
    importFile: new Blob(['exercise,sets\nSquat,1']),
    importPreview: { duplicateDates: 0 },
    importSource: 'hevy',
    importBusy: false,
    importResult: null,
    $_: key => key,
    fetch: async () => reply,
    showError: message => messages.push(['error', message]),
    showSuccess: message => messages.push(['success', message]),
  };
  await vm.runInNewContext(runCommitSource + '\nrunCommit()', scope);
  assert.equal(scope.importBusy, false);
  return messages;
}

test('success headers with an unreadable body warn to check history, not retry blindly', async () => {
  const brokenBody = new ReadableStream({
    start(controller) { controller.error(new TypeError('connection closed')); },
  });
  assert.deepEqual(await runCommitWith(new Response(brokenBody, { status: 200 })),
    [['error', 'settings_workout_import.outcome_unknown']]);
});

test('a fetch-rejection outcome code, a received error and a successful import show distinct messages', async () => {
  assert.deepEqual(await runCommitWith(Response.json({ code: 'workout_import_outcome_unknown' }, { status: 503 })),
    [['error', 'settings_workout_import.outcome_unknown']]);
  assert.deepEqual(await runCommitWith(Response.json({ error: 'invalid file' }, { status: 400 })),
    [['error', 'invalid file']]);
  assert.deepEqual(await runCommitWith(Response.json({ imported: 1 })),
    [['success', 'settings_workout_import.imported']]);
});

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
    say: (key, english) => english,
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

async function runCommitWith(reply, { duplicateDates = 0, replace = false } = {}) {
  const messages = [];
  const requests = [];
  const prompts = [];
  const successCounts = [];
  const scope = {
    FormData,
    importFile: new Blob(['exercise,sets\nSquat,1']),
    importPreview: { duplicateDates },
    importSource: 'hevy',
    importBusy: false,
    importResult: null,
    $_: (key, options) => {
      if (key === 'settings_workout_import.imported') successCounts.push(options.values.count);
      return key;
    },
    confirmDialog: async options => { prompts.push(options); return replace; },
    fetch: async (url, init) => { requests.push({ url, ...init }); return reply; },
    importError: message => message,
    showError: message => messages.push(['error', message]),
    showSuccess: message => messages.push(['success', message]),
  };
  await vm.runInNewContext(runCommitSource + '\nrunCommit()', scope);
  assert.equal(scope.importBusy, false);
  return { messages, requests, prompts, successCounts, importResult: scope.importResult };
}

test('success headers with an unreadable body warn to check history, not retry blindly', async () => {
  const brokenBody = new ReadableStream({
    start(controller) { controller.error(new TypeError('connection closed')); },
  });
  const { messages } = await runCommitWith(new Response(brokenBody, { status: 200 }));
  assert.deepEqual(messages, [['error', 'settings_workout_import.outcome_unknown']]);
});

test('a fetch-rejection outcome code, a received error and a successful import show distinct messages', async () => {
  const lost = await runCommitWith(Response.json({ code: 'workout_import_outcome_unknown' }, { status: 503 }));
  assert.deepEqual(lost.messages, [['error', 'settings_workout_import.outcome_unknown']]);
  const bad = await runCommitWith(Response.json({ error: 'invalid file' }, { status: 400 }));
  assert.deepEqual(bad.messages, [['error', 'invalid file']]);
  const ok = await runCommitWith(Response.json({ imported: 1 }));
  assert.deepEqual(ok.messages, [['success', 'settings_workout_import.imported']]);
});

for (const [name, payload] of [
  ['missing count', {}],
  ['string count', { imported: '1' }],
  ['null response', null],
]) {
  test(`a successful response with ${name} does not confirm an import`, async () => {
    const { messages, requests, importResult } = await runCommitWith(Response.json(payload));
    assert.deepEqual(messages, [['error', 'settings_workout_import.outcome_unknown']]);
    assert.equal(importResult, null);
    assert.equal(requests.length, 1);
  });
}

test('skipping duplicate workouts may legitimately import zero', async () => {
  const data = { imported: 0, skipped: 2, replaced: 0 };
  const { messages, requests, prompts, successCounts, importResult } = await runCommitWith(
    Response.json(data), { duplicateDates: 2 },
  );
  assert.equal(prompts.length, 1);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, '/api/workout-import/commit');
  assert.equal(requests[0].method, 'POST');
  assert.equal(requests[0].body.get('onDuplicate'), 'skip');
  assert.deepEqual(messages, [['success', 'settings_workout_import.imported']]);
  assert.deepEqual(successCounts, [0]);
  assert.deepEqual(importResult, data);
});

test('choosing to replace duplicate workouts still sends replace', async () => {
  const data = { imported: 2, skipped: 0, replaced: 2 };
  const { messages, requests, prompts, successCounts, importResult } = await runCommitWith(
    Response.json(data), { duplicateDates: 2, replace: true },
  );
  assert.equal(prompts.length, 1);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].body.get('onDuplicate'), 'replace');
  assert.deepEqual(messages, [['success', 'settings_workout_import.imported']]);
  assert.deepEqual(successCounts, [2]);
  assert.deepEqual(importResult, data);
});

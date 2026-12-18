/**
 * The Android app says when a reverse proxy strips CORS, and can leave a
 * server from the sign-in page (from TraceApps/notetrace#48).
 *
 * The report: behind Cosmos Cloud, the app's first-run sign-in worked
 * (Android's own HTTP, no CORS), and then nothing did. Cosmos's header
 * hardening removed the server's Access-Control-Allow-Origin, so the WebView
 * (https://app.lifttrace.local) refused every answer after sign-in. Nothing
 * said why, and the only way to enter another server was clearing the app's
 * data.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');

const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
};

const signin = await import('../src/lib/server-signin.js');
const en = JSON.parse(read('../src/i18n/en.json'));

test('a refused request is the CORS case, a timeout is unknown, an answer is fine', async () => {
  const calls = [];
  const answers = (impl) => (url, opts) => { calls.push({ url, opts }); return impl(); };
  assert.equal(await signin.pagesCanRead('https://l.example', { fetchImpl: answers(async () => ({ status: 200 })) }), true);
  // Any answer the page can read counts, errors included: it's only whether it can read one.
  assert.equal(await signin.pagesCanRead('https://l.example', { fetchImpl: answers(async () => ({ status: 503 })) }), true);
  // The WebView refusing an answer without CORS headers: a TypeError.
  assert.equal(await signin.pagesCanRead('https://l.example', { fetchImpl: answers(async () => { throw new TypeError('Failed to fetch'); }) }), false);
  const timeout = Object.assign(new Error('timed out'), { name: 'TimeoutError' });
  assert.equal(await signin.pagesCanRead('https://l.example', { fetchImpl: answers(async () => { throw timeout; }) }), null);
  // As the app asks: credentials, and a header that needs the preflight.
  const { url, opts } = calls[0];
  assert.equal(url, 'https://l.example/api/health');
  // As LiftTrace's own requests go (lib/apiFetch.js): no cookies.
  assert.equal(opts.credentials, 'omit');
  assert.equal(opts.headers['Content-Type'], 'application/json');
  assert.ok(opts.signal);
});

test('the probe header is one the server allows', () => {
  const server = read('../server/index.js');
  const allowed = server.match(/Access-Control-Allow-Headers', '([^']+)'/)[1].split(/,\s*/);
  assert.ok(allowed.includes('Content-Type'));
  assert.match(server, /https:\/\/app\.lifttrace\.local/);
});

test('only a refusal throws, and it reads as the CORS problem', async () => {
  const refused = async () => { throw new TypeError('Failed to fetch'); };
  await assert.rejects(signin.checkPagesCanRead('https://l.example', { fetchImpl: refused }), (e) => {
    assert.equal(e.cors, true);
    assert.match(e.message, /removed the headers the app needs/);
    assert.match(e.message, /https:\/\/app\.lifttrace\.local/);
    return true;
  });
  const timeout = async () => { throw Object.assign(new Error('t'), { name: 'TimeoutError' }); };
  await signin.checkPagesCanRead('https://l.example', { fetchImpl: timeout });
  await signin.checkPagesCanRead('https://l.example', { fetchImpl: async () => ({ status: 200 }) });
});

test('Settings shows the CORS problem with the sign-in options, not the generic failure', async () => {
  const options = signin.createSignInOptions({ discover: async () => { throw signin.corsError(); }, delay: 0 });
  let now;
  const stop = options.subscribe((v) => { now = v; });
  options.left('https://l.example');
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(now.state, 'failed');
  assert.match(now.error, /removed the headers the app needs/);
  stop();
  options.stop();
});

test('the English strings are there, and the code says the same', () => {
  assert.equal(en.server_signin.cors, signin.corsError().message);
  for (const k of ['action', 'title', 'message', 'confirm']) assert.ok(en.login.other_server[k], k);
});

test('every way into the server checks the pages can read it', () => {
  const setup = read('../src/routes/NativeSetup.svelte');
  // Before the sign-in step, so nobody signs in to a server the app can't use.
  assert.match(setup, /await serverReady\(url\);[^]*?await checkPagesCanRead\(url\);[^]*?step = 'server-auth';/);
  assert.match(setup, /if \(e\?\.cors\) corsProblem = e\.message;/);
  assert.match(setup, /\{#if corsProblem\}/);

  const settings = read('../src/routes/Settings.svelte');
  assert.match(settings, /async function _serverReady\(url\) \{\s*await serverReady\(url\);\s*await checkPagesCanRead\(url\);\s*\}/);
  assert.equal((settings.match(/await _serverReady\(url\);/g) || []).length, 2, 'password and SSO both');
  assert.match(settings, /const found = await discoverSignIn\(url\);\s*await checkPagesCanRead\(url\);/);
  assert.match(settings, /const _connectError = \(e, url\) => \(e\?\.webPage \|\| e\?\.cors \? e\.message/);

  const login = read('../src/routes/Login.svelte');
  assert.match(login, /if \(isNative\) await checkPagesCanRead\(getServerUrl\(\)\);/);
  assert.match(login, /optionsError = e\?\.webPage \|\| e\?\.cors \? e\.message/);

  // Signed in already: the sync's health check says it once, instead of only looking offline.
  const sync = read('../src/lib/sync.js');
  assert.match(sync, /_publishConnectionIssue\(issue, showErrorBanner\);[^]*?_sayIfPagesBlocked\(error\);\s*return false;/);
  assert.match(sync, /async function _sayIfPagesBlocked\(e\) \{\s*if \(_pagesBlockedSaid \|\| !getServerUrl\(\) \|\| !getAuthToken\(\)\) return;\s*if \(e && !\(e instanceof TypeError\)\) return;/);
  // The patched fetch answers a refused request from the phone, so the
  // probe's not-ok answer asks too, not only its catch.
  assert.match(sync, /if \(!online\) \{[^]*?_publishConnectionIssue\(issue, showErrorBanner\);\s*\/\/[^]*?_sayIfPagesBlocked\(null\);/);
});

test('the check uses the browser\'s own fetch, never the patched one that answers from the phone', () => {
  const lib = read('../src/lib/server-signin.js');
  assert.match(lib, /if \(!fetchImpl\) \(\{ unpatchedFetch: fetchImpl \} = await import\('\.\/apiFetch\.js'\)\);/);
  const api = read('../src/lib/apiFetch.js');
  assert.match(api, /const _origFetch = window\.fetch\.bind\(window\);\s*_unpatched = _origFetch;/);
  assert.match(api, /export function unpatchedFetch\(input, init\) \{\s*return \(_unpatched \|\| globalThis\.fetch\)\(input, init\);/);
});

test('the sign-in page can leave the server, exactly as Disconnect does', () => {
  const login = read('../src/routes/Login.svelte');
  assert.match(login, /\{#if isNative && getServerUrl\(\)\}[^]*?on:click=\{useOtherServer\}/);
  assert.match(login, /async function useOtherServer\(\) \{[^]*?confirmDialog\([^]*?await leaveServer\([^]*?window\.location\.reload\(\);/);
  const settings = read('../src/routes/Settings.svelte');
  assert.match(settings, /async function disconnectServer\(\) \{[^]*?await leaveServer\(/);
  const lib = read('../src/lib/server-signin.js');
  assert.match(lib, /export async function leaveServer\([^\n]*\) \{[^]*?settleQueuedChanges\('disconnect'\)[^]*?await setLocalOwner\(\);[^]*?setServerUrl\(null\);\s*setAuthToken\(null\);\s*setNativeMode\('local'\);\s*keepSsoLogoutHint\(null\);/);
  // The confirm shows on the sign-in screen too.
  const app = read('../src/App.svelte');
  assert.match(app, /\{#if needsLogin\}\s*<Toast \/>[^]*?<ConfirmDialogMount \/>\s*\{\/if\}/);
});

test('the startup message shows only when the pages are refused again, not for any TypeError', () => {
  const src = read('../src/lib/sync.js');
  const body = src.slice(src.indexOf('async function _sayIfPagesBlocked'));
  assert.match(body, /await checkPagesCanRead\(getServerUrl\(\)\);\s*\} catch \(e2\) \{\s*if \(!e2\?\.cors/);
});

test('a WebView without AbortSignal.timeout waits instead of reading as refused', async () => {
  const had = AbortSignal.timeout;
  try {
    AbortSignal.timeout = undefined;
    let seen;
    const ok = await signin.pagesCanRead('https://x.example', { fetchImpl: async (u, o) => { seen = o; return { status: 200 }; } });
    assert.equal(ok, true);
    assert.equal(seen.signal, undefined);
  } finally { AbortSignal.timeout = had; }
});

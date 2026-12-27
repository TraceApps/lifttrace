/**
 * apiFetch.js — Fetch interceptor.
 *
 * Patches `window.fetch` so every existing `fetch('/api/...')` call in the
 * frontend Just Works in four modes:
 *
 *   1. Web PWA at root            → relative URL, cookies, original fetch
 *   2. Web PWA at subpath         → prefix with __LT_CONFIG__.basePath
 *   3. Native + server connected  → rewrite to absolute URL + Bearer token
 *   4. Native + standalone        → route to LtApiNative, return synthetic Response
 *
 * Mounted once from src/main.js BEFORE the app boots so any early fetches
 * (auth probe, etc.) hit the patched handler.
 */

import { isNative, getServerUrl, getAuthToken } from './platform.js';
import { LtApiNative } from './api-native.js';
import { installOffline, offlineFetch } from './offline-api.js';
import { newClientKey } from './offline-edits.js';
import { isInterceptable, ownOrigins } from './api-route.js';
import { accountGen, copyMoving } from './account-gen.js';
import { say } from './say.js';

const _basePath = (typeof window !== 'undefined' && window.__LT_CONFIG__ && window.__LT_CONFIG__.basePath) || '';

let _installed = false;
// The browser's own fetch, before the patch below: a request refused by
// CORS throws there, where the patch would answer it from the phone
// (TraceApps/notetrace#48).
let _unpatched = null;
export function unpatchedFetch(input, init) {
  return (_unpatched || globalThis.fetch)(input, init);
}

export function installApiFetch() {
  if (_installed) return;
  _installed = true;

  const _origFetch = window.fetch.bind(window);
  _unpatched = _origFetch;
  // The web app keeps a copy of what it has read and queues what it changes,
  // so a dead zone doesn't end the session (offline-api.js).
  if (!isNative) installOffline(_origFetch);

  // Signed out on this device (a password change elsewhere, Sign Out
  // Everywhere, nutritrace#222): to the sign-in page, saying why
  // (lib/fresh-session.js). Whatever asked still gets its answer.
  window.fetch = async function fetchNoticingSignOut(input, init = {}) {
    const res = await patchedFetch(input, init);
    // Training changed on this phone: its reminders follow it
    // (notifications.js), once the device's copy has it (_localWrites).
    if (isNative && res?.ok && _changesTraining(typeof input === 'string' ? input : input?.url || '', init)) {
      _localWrites.then(() => window.dispatchEvent(new CustomEvent('lt:training-changed'))).catch(() => {});
    }
    if (res?.status === 401 && typeof res.clone === 'function') {
      res.clone().json().then((d) => {
        if (d?.session_ended) import('./fresh-session.js').then((m) => m.endSessionHere()).catch(() => {});
      }).catch(() => {});
    }
    return res;
  };

  async function patchedFetch(input, init = {}) {
    const url = typeof input === 'string' ? input : input?.url || '';

    // Only intercept /api/... and /uploads/... — everything else (assets,
    // external) passes through.
    if (!_isInterceptable(url)) return _origFetch(input, init);

    // ── Web PWA: the offline layer, at a subpath if that's how it's served ──
    if (!isNative) {
      const target = (_basePath && url.startsWith('/') && !url.startsWith(_basePath + '/'))
        ? _basePath + url
        : input;
      // Pictures come from the service worker's own cache, not from here.
      // A Request object carries its own body and headers, so it is passed
      // through untouched rather than taken apart.
      if (!_isApiCall(url) || typeof input !== 'string') return _origFetch(target, init);
      return offlineFetch(target, init, _origFetch);
    }

    const serverUrl = getServerUrl();

    // ── Native + server connected: rewrite + add bearer, with offline fallback ─
    if (serverUrl) {
      return _dispatchServerWithFallback(url, init, serverUrl, _origFetch);
    }

    // ── Native + standalone: dispatch to local SQLite handler ───────────
    return _dispatchLocal(url, init);
  }
}

// Paths that are safe to serve from the local SQLite cache first when in
// native+server mode. The list is high-volume / latency-sensitive endpoints
// the user navigates through repeatedly — diary, exercise picker, programs,
// stats. Background sync keeps the cache fresh; on each local-first hit we
// also kick a debounced pullSnapshot so subsequent visits stay current.
const LOCAL_FIRST_GET_PATTERNS = [
  /^\/api\/workout\/\d{4}-\d{2}-\d{2}(\?|$)/,    // Diary entry by date
  /^\/api\/workout\/recent(\?|$)/,                // Statistics recent workouts
  /^\/api\/workout\/history\/-?\d+(\?|$)/,        // ExerciseDetail history
  /^\/api\/exercises(\?|$)/,                      // Exercise list
  /^\/api\/exercises\/-?\d+(\?|$)/,               // Single exercise detail
  /^\/api\/programs(\?|$)/,                       // Programs list
  /^\/api\/programs\/-?\d+(\?|\/?$)/,             // Program detail
  /^\/api\/templates\/-?\d+(\?|$)/,               // Workout template
  /^\/api\/body-stats\/[\d-]+(\?|$)/,             // Body stats by date or range
  // Statistics aggregates are deliberately NOT local-first: when the server
  // is reachable it answers, so the numbers always match the web app. The
  // device's own copy (api-native Stats) is used offline, through the read
  // fallback below (issue #101).
];

function _isLocalFirstGet(path, method) {
  if (method !== 'GET') return false;
  const cleanPath = path.startsWith('http') ? new URL(path).pathname : path.split('?')[0];
  return LOCAL_FIRST_GET_PATTERNS.some(re => re.test(cleanPath));
}

// Right after the first sign-in the device's copy is still empty: until its
// first sync is done, an empty answer means "not here yet", so the server is
// asked (offline, the read fallback answers from the device after all). An
// answer with something in it is always the device's.
async function _notHereYet(res) {
  if (res.ok) {
    const v = await res.clone().json().catch(() => null);
    const none = (x) => x == null || (Array.isArray(x) && !x.length);
    if (!none(v) && !(typeof v === 'object' && !Array.isArray(v) && Object.values(v).every(none))) return false;
  }
  try {
    const { getSyncMeta } = await import('./db-native.js');
    return !(await getSyncMeta('last_pull_at'));
  } catch { return false; }
}

// Debounce + last-fired tracking for the background sync trigger so reads
// fired in rapid succession (a route load fetching 4-5 endpoints) only kick
// one pullSnapshot. The actual sync engine has its own `_syncing` re-entry
// guard, so this is just to keep noise down in logs and avoid re-entrant
// dynamic imports.
let _lastBgSync = 0;
// `force`: a write waiting in the queue behind a create (below) goes now,
// however recently a sync ran.
async function _kickBackgroundSync({ force = false } = {}) {
  const now = Date.now();
  if (!force && now - _lastBgSync < 5000) return; // ignore bursts within 5s
  _lastBgSync = now;
  try {
    const { runSync, lastSyncDoneAt } = await import('./sync.js');
    // A page reloading after a sync reads through here: a sync that just
    // finished is fresh enough, and starting another made a loop (a sync,
    // the reload, its reads, another sync) every few seconds.
    if (!force && now - (lastSyncDoneAt?.() || 0) < 30000) return;
    runSync().catch(() => {});
  } catch {}
}

/**
 * Server mode: try real server first. On network failure (TypeError) fall
 * back to LtApiNative for offline reads. On non-2xx server response or
 * write failure for writes, optionally enqueue for retry.
 *
 * Exception — local-first paths (LOCAL_FIRST_GET_PATTERNS): serve from the
 * native SQLite cache immediately and refresh from the server in the
 * background via runSync(). Components subscribed to lt:sync-complete will
 * re-render with fresh data when the snapshot lands.
 */
async function _dispatchServerWithFallback(url, init, serverUrl, origFetch) {
  const method = (init.method || 'GET').toUpperCase();
  const isWrite = !['GET', 'HEAD', 'OPTIONS'].includes(method);
  const gen = accountGen();
  // A row made offline is known by a device id (below zero) until it syncs;
  // a screen opened before then still asks by that id, or points other rows
  // at it. Once the server's id is known, that is what goes out.
  if (/\/-\d|=-\d/.test(url) || (typeof init.body === 'string' && /[:[,{]\s*"?-\d/.test(init.body))) {
    try {
      const { swapKnownIds, namesUnsyncedRow } = await import('./sync.js');
      let body = init.body;
      if (typeof body === 'string') { try { body = JSON.parse(body); } catch { /* not JSON */ } }
      const swapped = await swapKnownIds(_stripBase(url), body);
      url = swapped.path;
      if (typeof init.body === 'string' && swapped.body && typeof swapped.body === 'object') {
        init = { ...init, body: JSON.stringify(swapped.body) };
      }
      // Back online, but that row's create hasn't gone up yet: sent now,
      // the server would read the number as nothing (or as a row of its
      // own). It joins the queue behind the create instead, and the sync
      // started here sends both, in order.
      if (isWrite && await namesUnsyncedRow(_stripBase(url), swapped.body)) {
        const res = await _queueWrite(url, init, method, gen);
        _kickBackgroundSync({ force: true });
        return res;
      }
    } catch { /* sent as it is */ }
  }
  // A create carries a key made here once, sent with it online too: if
  // the answer is lost and it goes again (queued, below), the server
  // returns the row it made rather than making a second.
  if (isWrite && typeof init.body === 'string' && _isCreate(method, _stripBase(url), init.body)) {
    try {
      const b = JSON.parse(init.body);
      if (b && typeof b === 'object' && !Array.isArray(b) && !b.client_key) init = { ...init, body: JSON.stringify({ ...b, client_key: _clientKey() }) };
    } catch { /* not JSON */ }
  }
  const absolute = serverUrl + _stripBase(url);
  const headers = new Headers(init.headers || {});
  const token = getAuthToken();
  if (token && !headers.has('Authorization')) headers.set('Authorization', `Bearer ${token}`);

  // Local-first: serve cache, refresh in background.
  if (!isWrite && _isLocalFirstGet(url, method)) {
    try {
      await _localWrites;
      const cached = await _dispatchLocal(url, init);
      // 501 means the device has no local answer for this path; ask the
      // server rather than failing a request the server can serve (#101).
      if (cached.status !== 501) {
        _kickBackgroundSync();
        if (!(await _notHereYet(cached))) return cached;
      }
    } catch {
      // Local handler threw — fall through to server.
    }
  }

  try {
    // A request that never answers would hang the screen that made it, and
    // could still be out when another account signs in. JSON requests get a
    // deadline (an upload of a file is left to take as long as it takes).
    const deadline = !init.signal && (init.body == null || typeof init.body === 'string') && typeof AbortSignal?.timeout === 'function'
      ? { signal: AbortSignal.timeout(requestDeadlineMs(_stripBase(url), isWrite)) } : {};
    const res = await origFetch(absolute, { ...init, headers, credentials: 'omit', ...deadline });
    // A workout save or delete that reached the server also updates the
    // device's copy, which the Diary reads first, so reopening that day
    // offline shows what was just saved (issue #102). It runs behind the
    // reply so a save isn't slowed by it; reads of the device copy wait for
    // it (see _localWrites), so none can see the older version.
    if (isWrite && res.ok) {
      const copy = res.clone();
      // Capped, so a stuck update can never hold reads for more than a moment.
      _localWrites = _localWrites
        .then(() => Promise.race([_mirrorWorkoutWrite(url, method, copy, gen), new Promise(r => setTimeout(r, 3000))]))
        .catch(() => {});
    }
    return res;
  } catch (netErr) {
    // Real network failure: TypeError from fetch (DNS, offline, etc.)
    // A sign-in, sign-out or other session request is never queued: sent
    // later, it would act for whoever is signed in by then.
    if (isWrite && /^\/api\/auth\//.test(_stripBase(url))) return _jsonResponse(503, { error: say('offline.offline', 'Offline.'), offline: true });
    // Coaching consent (asking, answering, leaving, ending) changes who can
    // see whose data: it is decided by the server at the moment it happens,
    // never replayed later from a queue (the web app refuses the same).
    // Trace's server took longer than a reply should: said as that, not as
    // offline (the code is said in the app's language, aiChat.js).
    if (netErr?.name === 'TimeoutError' && _isTraceChat(_stripBase(url))) return _jsonResponse(504, { error: say('trace_reply.timed_out', "Trace didn't get an answer in time. Try again, or ask for less at once."), code: 'trace_timed_out' });
    // The import goes on at the server after the app stops waiting (#155).
    if (netErr?.name === 'TimeoutError' && _isCatalogImport(_stripBase(url))) return _jsonResponse(504, { error: say('offline.import_running', 'Your server is still importing. Check Settings > Catalog again in a few minutes.'), code: 'import_timed_out' });
    // A lost reply does not tell us whether the server saved the workout.
    if (method === 'POST' && _workoutImportAction(_stripBase(url)) === 'commit') {
      return _jsonResponse(503, { error: say('offline.import_unknown', 'Could not confirm the import. Check your workout history on the server before retrying.'),
        code: 'workout_import_outcome_unknown', offline: true });
    }
    if (isWrite && needsServerNow(_stripBase(url), method)) return _jsonResponse(503, { error: say('offline.needs_connection', 'This needs a connection.'), offline: true });
    if (isWrite) return _queueWrite(url, init, method, gen);
    // Who is signed in is the server's to say: offline, this device's
    // standalone answer (its local user) would stand in for the account.
    if (/^\/api\/auth\/(status|me)(\?|$)/.test(_stripBase(url))) return _jsonResponse(503, { error: say('offline.offline', 'Offline.'), offline: true });
    // Read fallback — try local cache.
    await _localWrites;
    return _dispatchLocal(url, init);
  }
}

// A write that can change which days were trained or excused.
function _changesTraining(url, init) {
  if (['GET', 'HEAD', 'OPTIONS'].includes((init?.method || 'GET').toUpperCase())) return false;
  return /^\/api\/(workout|workout-import|cardio|excused-days)(\/|\?|$)/.test(_stripBase(url));
}

// Asking Trace through the server (Trace set by environment variables).
const _isTraceChat = (fullPath) => /^\/api\/ai\/chat$/.test(String(fullPath).split('?')[0]);
// Importing an exercise catalog: the server reads the whole catalog and
// checks its GIFs, a few minutes (#155). Run later from the queue, or on this
// phone's copy, it would import twice into ids the server doesn't know.
const _isCatalogImport = (fullPath) => /^\/api\/exercises\/sources\/import$/.test(String(fullPath).split('?')[0]);
// Multipart workout imports cannot be represented in the offline write queue.
const _workoutImportAction = (fullPath) =>
  /^\/api\/workout-import\/(preview|commit)$/.exec(String(fullPath).split('?')[0])?.[1];

/**
 * How long a request may take before it counts as unanswered. Asking Trace
 * is the server waiting on the AI provider for a whole reply, which can take
 * minutes (TraceApps/notetrace#23); everything else answers in seconds.
 */
export function requestDeadlineMs(fullPath, isWrite) {
  if (_isTraceChat(fullPath) || _isCatalogImport(fullPath)) return 300000;
  return isWrite ? 30000 : 20000;
}

/**
 * A write that only means something now, with the server: coaching consent,
 * and asking Trace (a question answered on a later sync, to no one, would
 * only spend the AI provider's tokens). Trace's saved history still waits
 * for a connection like any other change. A push notification too: one that
 * can't go now is sent by the phone itself (notifications.js), not later.
 */
export function needsServerNow(fullPath, method) {
  const path = String(fullPath).split('?')[0];
  if (/^\/api\/coaching\//.test(path)) return true;
  if (_isTraceChat(path)) return true;
  if (method === 'POST' && (_isCatalogImport(path) || _workoutImportAction(path))) return true;
  if (method === 'POST' && path === '/api/notify') return true;
  return (method === 'POST' || method === 'DELETE') && /^\/api\/trainer\/members\/\d+$/.test(path);
}

// Creates that go into the queue carry a key made here once, so one sent
// again after its answer was lost makes one row (server/lib/create-keys.js).
const _QUEUED_CREATE = /^\/api\/(programs|templates|exercises|cardio)$|^\/api\/trainer\/members\/\d+\/prescriptions$/;
// The web app's offline layer makes its keys the same way (offline-edits.js).
const _clientKey = newClientKey;

/** A request that makes a row: a program, program workout, exercise,
 *  cardio session, a coach's prescription, or a new workout session. */
function _isCreate(method, fullPath, rawBody) {
  const path = String(fullPath).split('?')[0];
  if (method === 'POST' && _QUEUED_CREATE.test(path)) return true;
  if (method === 'PUT' && /^\/api\/workout\/\d{4}-\d{2}-\d{2}$/.test(path)) {
    try { return !!JSON.parse(rawBody)?.new_session; } catch { return false; }
  }
  return false;
}

/** Queue a write for the next sync, apply it to this device's copy, and
 *  answer with what that local write returned. */
async function _queueWrite(url, init, method, gen = accountGen()) {
  // Made under the account that held the phone when it started: if another
  // account has it now (or it's changing hands), the write is not this
  // copy's to keep, and isn't queued or applied here.
  if (gen !== accountGen() || copyMoving()) {
    return _jsonResponse(409, { error: say('offline.account_changed', 'Not saved: the account on this phone changed.') });
  }
  let queued = () => {};
  let queueId = null;
  let settle = null;
  try {
    const { enqueueWrite, noteQueuedLocalId, workoutDateOf, describeEdit, beginQueueWrite } = await import('./sync.js');
    queued = beginQueueWrite();
    let body = null;
    if (typeof init.body === 'string') {
      try { body = JSON.parse(init.body); } catch { body = init.body; }
    }
    // When it was made and what it changes, before it changes this copy:
    // the server keeps the newer edit of each field.
    const edit = await describeEdit(method, _stripBase(url), body).catch(() => null);
    const path = _stripBase(url).split('?')[0];
    const isCreate = (method === 'POST' && _QUEUED_CREATE.test(path))
      || (method === 'PUT' && !!workoutDateOf(_stripBase(url)) && body && typeof body === 'object' && body.new_session);
    const sentBody = isCreate && body && typeof body === 'object' && !body.client_key ? { ...body, client_key: _clientKey() } : body;
    // Marked half-way until its row is noted on it: a sync leaves it alone
    // until then (sync.js settleQueuedWrite).
    ({ settleQueuedWrite: settle } = await import('./sync.js'));
    queueId = await enqueueWrite(method, _stripBase(url), sentBody, { ...(edit || {}), half: true });
    // Mirror the write to local cache so UI stays consistent, and answer
    // with what the local write returned: callers read the saved record
    // from the reply (a workout save reads `workout`), and a bare
    // "queued" reply made the Diary blank the workout on screen when the
    // connection dropped (issue #102).
    let local = null;
    try {
      const u = new URL(url, 'http://localhost');
      const query = Object.fromEntries(u.searchParams.entries());
      local = await LtApiNative.handle(method, path, body, query);
    } catch {}
    if (local && typeof local === 'object' && !Array.isArray(local)) {
      // A workout that exists only on the device so far gets a device-side
      // id; note it on the queued write so the replay can swap in the
      // server's id.
      const created = local.workout?.id;
      const sentId = body && typeof body === 'object' ? body.id : null;
      if (method === 'PUT' && created != null && created !== sentId && workoutDateOf(_stripBase(url))) {
        try { await noteQueuedLocalId(queueId, created); } catch { /* replay falls back to the date's session */ }
      }
      // So does a program, a program's workout, an exercise or a cardio
      // session made here: writes that name it wait for it and then use
      // the server's id.
      if (method === 'POST' && _QUEUED_CREATE.test(path) && local.id != null) {
        try { await noteQueuedLocalId(queueId, local.id); } catch { /* sent without its id swapped */ }
      }
      return _jsonResponse(200, { ...local, queued: true, offline: true });
    }
    return _jsonResponse(202, { queued: true, offline: true });
  } catch {
    return _jsonResponse(503, { error: say('offline.cant_queue', 'Offline and could not enqueue.') });
  } finally {
    try { await settle?.(queueId); } catch { /* sent as it is */ }
    queued();
  }
}

// Chain of device-copy updates still running behind a server reply.
let _localWrites = Promise.resolve();

// `gen`: the account the write was made under (account-gen.js); the copy
// only follows it while that account still holds it.
async function _mirrorWorkoutWrite(url, method, res, gen) {
  try {
    const { workoutDateOf, mirrorSavedWorkout, forgetDeletedWorkout, reconcileWorkoutDate, forgetDeletedRow, mirrorExcusedWrite, mirrorBodyStatsWrite } = await import('./sync.js');
    // An excused day (issue #121): the copy follows, for reading offline.
    if (/^\/api\/excused-days\//.test(_stripBase(url))) {
      await mirrorExcusedWrite(_stripBase(url), method, method === 'DELETE' ? null : await res.clone().json(), gen);
      return;
    }
    // A day's body stats: the copy follows, so what was just saved shows
    // where it is read first (the Diary's side rail, right after the sheet).
    if (method === 'PUT' && /^\/api\/body-stats\/\d{4}-\d{2}-\d{2}(\?|$)/.test(_stripBase(url))) {
      await mirrorBodyStatsWrite(_stripBase(url), await res.clone().json(), gen);
      return;
    }
    // A program, program workout or exercise deleted online goes from this
    // device's copy too, which the lists read first; it used to stay.
    if (method === 'DELETE') await forgetDeletedRow(_stripBase(url), gen);
    const date = workoutDateOf(_stripBase(url));
    if (!date) return;
    if (method === 'PUT') {
      const data = await res.clone().json();
      await mirrorSavedWorkout(date, data?.workout, gen);
    } else if (method === 'DELETE') {
      // Local only, so reads never wait on the network; the full refresh of
      // that day from the server runs on its own afterwards.
      const id = new URL(url, 'http://localhost').searchParams.get('id');
      await forgetDeletedWorkout(date, id != null && id !== '' ? Number(id) : null, gen);
      reconcileWorkoutDate(date, [], gen).catch(() => {});
    }
  } catch { /* the next pull brings the copy up to date */ }
}

// Ours only when it is relative, or absolute at the page's origin or the
// connected server's. The path alone claimed third parties too (issue #118);
// see api-route.js.
function _isInterceptable(url) {
  const page = typeof window !== 'undefined' ? window.location?.origin : '';
  return isInterceptable(url, ownOrigins(page, getServerUrl()));
}

/** An /api/ call, as opposed to an upload the service worker caches. */
function _isApiCall(url) {
  if (!url) return false;
  const path = url.startsWith('http') ? new URL(url).pathname : url;
  return path.startsWith('/api/') || (!!_basePath && path.startsWith(_basePath + '/api/'));
}

function _stripBase(url) {
  if (url.startsWith('http')) {
    const u = new URL(url);
    return u.pathname + u.search;
  }
  return url;
}

async function _dispatchLocal(url, init) {
  const u = url.startsWith('http')
    ? new URL(url)
    : new URL(url, 'http://localhost');
  const path = u.pathname;
  const query = Object.fromEntries(u.searchParams.entries());
  const method = (init.method || 'GET').toUpperCase();

  let body = null;
  if (init.body != null) {
    if (typeof init.body === 'string') {
      try { body = JSON.parse(init.body); } catch { body = init.body; }
    } else if (init.body instanceof FormData) {
      // Pass FormData through verbatim — the local handler reads the
      // blob via .get() and writes it to Capacitor Filesystem or runs the
      // pure-JS adapter on the text, depending on the route. Standalone
      // is no longer a hard 501 for uploads / imports.
      body = init.body;
    } else {
      body = init.body;
    }
  }

  try {
    const result = await LtApiNative.handle(method, path, body, query);
    // Distinguish handler-returns-null (preserve as JSON null — UI uses
    // truthy checks for "no record") from handler-returns-undefined.
    return _jsonResponse(200, result === undefined ? {} : result);
  } catch (e) {
    if (e instanceof LtApiNative._Unsupported) {
      return _jsonResponse(501, { error: e.message, offline: true });
    }
    return _jsonResponse(500, { error: e.message || 'Local handler failed' });
  }
}

function _jsonResponse(status, body) {
  const text = JSON.stringify(body);
  return new Response(text, {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

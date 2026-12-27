import { writable, get } from 'svelte/store';

const KEY = 'lt:workoutTimer';

function _raw() {
  try { return JSON.parse(localStorage.getItem(KEY) || 'null'); }
  catch { return null; }
}
function _load() {
  return sane(_raw());
}

/**
 * A timer that can't be right is no timer. The watch was once told a start
 * time of 0 (the phone's plugin dropped any number in milliseconds), so the
 * phone and the watch both counted from 1970: 497712 hours. One already kept
 * like that goes, rather than showing that until it's reset by hand.
 */
export function sane(state) {
  if (!state || typeof state !== 'object') return null;
  // Seconds: a run of more than about 115 days is no workout, which is also
  // what a pause or resume of one counting from 1970 carries forward.
  const seconds = (v) => Number(v) >= 0 && Number(v) < 1e7;
  if (state.paused) return seconds(state.pausedElapsed) ? state : null;
  return Number(state.startTime) > 1e12 && seconds(state.baseElapsed || 0) ? state : null;
}
const AT_KEY = 'lt:workoutTimerAt';

function _save(state) {
  // Stamped, so that when the phone and the watch have both had a say, the
  // later one is the one that counts. The stamp is kept even when the timer
  // is stopped, or a stop would look older than the running state it ended
  // and the watch would hand it straight back.
  const at = Date.now();
  const stamped = state ? { ...state, at } : null;
  localStorage.setItem(AT_KEY, String(at));
  if (stamped) localStorage.setItem(KEY, JSON.stringify(stamped));
  else localStorage.removeItem(KEY);
  // A paired watch shows how long you have been training and can start, pause
  // and stop it itself. It is told whenever the timer changes here and counts
  // on its own from there, so the phone can go back in a locker.
  publishTimer(stamped, at);
}

/** When the timer here was last changed, for settling that against the watch. */
export function timerStampedAt() {
  try {
    // The stamp used to live inside the timer itself. A timer already
    // running when this app updated has one there and not in its own key,
    // and reading that as nought would let the watch's word beat it: the
    // phone would adopt whatever the watch last said, and finishing the
    // workout would then write its length down as zero.
    // As kept: a timer that can't be right (see sane) still said something, when.
    return Number(localStorage.getItem(AT_KEY)) || Number(_raw()?.at) || 0;
  } catch {
    return 0;
  }
}

/**
 * The watch started, paused or stopped the timer. Take its word for it
 * without telling it back what it just told us.
 */
export function adoptTimer(state, at = 0) {
  state = sane(state);
  // The watch doesn't know which of the day's workouts it is; this one does.
  const mine = get(timerState);
  // (Counting from zero, and not this one: started on the watch, for another.)
  const fresh = state && !state.paused && !state.baseElapsed && state.startTime !== mine?.startTime;
  if (state && !fresh && mine?.workoutId != null && mine.date === state.date) state = { ...state, workoutId: mine.workoutId };
  localStorage.setItem(AT_KEY, String(at || state?.at || Date.now()));
  if (state) localStorage.setItem(KEY, JSON.stringify(state));
  else localStorage.removeItem(KEY);
  timerState.set(state);
  timerMs.set(_computeMs(state));
  if (state && !state.paused) _startTicking();
  else _stopTicking();
}

function publishTimer(state, at) {
  try {
    import('../lib/wear-pairing.js')
      .then(({ publishWorkoutTimer }) => publishWorkoutTimer(state, at))
      .catch(() => {});
  } catch { /* no watch, or no bundler support here */ }
}

// State shape:
//   null = no timer
//   { date, startTime, baseElapsed, paused: false } = running
//   { date, startTime, baseElapsed, paused: true, pausedElapsed } = paused
const saved = _load();

export const timerState = writable(saved);

/** Elapsed in milliseconds — updated via requestAnimationFrame when running */
export const timerMs = writable(saved ? _computeMs(saved) : 0);

function _computeMs(state) {
  if (!state) return 0;
  if (state.paused) return state.pausedElapsed * 1000;
  return Math.max(0, state.baseElapsed * 1000 + (Date.now() - state.startTime));
}

let _rafId = null;

function _tick() {
  const state = get(timerState);
  if (!state || state.paused) { _rafId = null; return; }
  timerMs.set(_computeMs(state));
  _rafId = requestAnimationFrame(_tick);
}

function _startTicking() {
  if (_rafId != null) return;
  _rafId = requestAnimationFrame(_tick);
}

function _stopTicking() {
  if (_rafId != null) {
    cancelAnimationFrame(_rafId);
    _rafId = null;
  }
}

// If we have saved running state, resume ticking
if (saved && !saved.paused) _startTicking();
// If paused, just set the frozen elapsed
if (saved && saved.paused) timerMs.set(_computeMs(saved));

/** Start the timer for a given date (or resume from minutes).
 *  workoutId: the workout it was started on, as a day can have several. */
export function startTimer(dateStr, resumeFromMinutes = 0, workoutId = null) {
  const state = {
    date: dateStr,
    startTime: Date.now(),
    baseElapsed: Math.round((resumeFromMinutes || 0) * 60),
    paused: false,
    workoutId,
  };
  timerState.set(state);
  _save(state);
  timerMs.set(_computeMs(state));
  _startTicking();
}

/** Pause — freezes elapsed time, keeps state alive (pill stays visible) */
export function pauseTimer() {
  const state = get(timerState);
  if (!state || state.paused) return;
  const elapsedSec = state.baseElapsed + (Date.now() - state.startTime) / 1000;
  const paused = { ...state, paused: true, pausedElapsed: elapsedSec };
  timerState.set(paused);
  _save(paused);
  timerMs.set(elapsedSec * 1000);
  _stopTicking();
}

/** Resume from paused state */
export function resumeTimer() {
  const state = get(timerState);
  if (!state || !state.paused) return;
  const resumed = {
    date: state.date,
    startTime: Date.now(),
    baseElapsed: state.pausedElapsed,
    paused: false,
    workoutId: state.workoutId ?? null,
  };
  timerState.set(resumed);
  _save(resumed);
  _startTicking();
}

/** Stop the timer completely — returns total minutes elapsed.
 *  Clears state so the pill disappears. */
export function stopTimer() {
  const state = get(timerState);
  if (!state) return 0;
  const ms = _computeMs(state);
  timerState.set(null);
  _save(null);
  _stopTicking();
  timerMs.set(0);
  return Math.round(ms / 60000 * 10) / 10;
}

/** Reset — zero elapsed and stop */
export function resetTimer() {
  timerState.set(null);
  timerMs.set(0);
  _save(null);
  _stopTicking();
}

/** Format ms as MM:SS.cs or H:MM:SS.cs */
export function formatTimerMs(ms, opts = { centi: true }) {
  const totalSec = Math.floor(ms / 1000);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  const cs = Math.floor((ms % 1000) / 10);
  const base = h > 0
    ? `${h}:${String(m).padStart(2,'0')}:${String(s).padStart(2,'0')}`
    : `${m}:${String(s).padStart(2,'0')}`;
  return opts.centi ? `${base}.${String(cs).padStart(2,'0')}` : base;
}

// A workout made offline gets the server's id on its first sync (see
// stores/workout.js). Kept as it is otherwise: not a change to tell the watch.
if (typeof window !== 'undefined' && window.addEventListener) {
  window.addEventListener('lt:workout-ids', (e) => {
    const map = new Map(e?.detail?.map || []);
    const state = get(timerState);
    if (!state || !map.has(state.workoutId)) return;
    const moved = { ...state, workoutId: map.get(state.workoutId) };
    timerState.set(moved);
    localStorage.setItem(KEY, JSON.stringify({ ..._raw(), workoutId: moved.workoutId }));
  });
}

// Re-sync when tab becomes visible
if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    const state = get(timerState);
    if (!document.hidden && state && !state.paused) _startTicking();
  });
}

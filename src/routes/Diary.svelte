<script>
  import { closeOnBack } from '../lib/back-stack.js';
  import { onMount, onDestroy, tick } from 'svelte';
  import { withFreshIds } from '../lib/workout-uuid.js';
  import { buildPlannedExercises, linkByName } from '../lib/planned-workout.js';
  import { foldText } from '../lib/search-text.js';
  import { push, replace, querystring } from 'svelte-spa-router';
  import { shortcutFromQuery, startWorkoutPlan } from '../lib/app-shortcut.js';
  import { _, locale } from 'svelte-i18n';
  import { categoryLabel } from '../lib/training-labels.js';
  import { dateLocale, relMoment, weekdayNames, monthNames } from '../lib/rel-time.js';
  import { isNative, getServerUrl } from '../lib/platform.js';
  import { currentDate, todayLog, loadWorkout, loadWorkoutSessions, saveWorkout, saveMadeTheFinish, completedSetsToday, activeProgram, loadActiveProgram, todayPrescription, todaySessions, currentSessionId, switchSession, startNewSession, deleteSession } from '../stores/workout.js';
  import { weightUnit, screenKeepAwake, pageBanners, bannerStyle, restTimerEnabled, restAutoStart, restAlert, restDuration, restPerExercise, autoFillLastWeights, showCompletionSummary, autoFinishWorkout, exerciseReorderMethod, autoCollapseCompleted, autoNameWorkouts, bodyStatsVisible, confirmExerciseRemoval, autoGenerateWarmups, exerciseLoadTypes, exerciseSetTypes, exerciseDistanceUnits, caloriesBurnedEnabled, currentWeightKg, heightCm, ntFederationEnabled, cardioEnabled } from '../stores/settings.js';
  import { screenOn, enableWakeLock, disableWakeLock, toggleWakeLock } from '../stores/wakeLock.js';
  import { timerState, timerMs, pauseTimer, resetTimer, formatTimerMs } from '../stores/workoutTimer.js';
  import WorkoutSummary from '../components/diary/WorkoutSummary.svelte';
  import { celebrateWorkoutComplete, celebratePR, celebrateHoldPR, celebrateAmountPR, requestPermission } from '../lib/notifications.js';
  import { prFlags, celebrationFor, earlierWorkouts } from '../lib/pr-sets.js';
  import { estimateWorkoutCalories, ageFromDob, setKind, parseDuration, fmtSetDuration, startSetType, distanceUnitOf, fmtSetAmount, lastCompletedSession, setReps } from '../lib/workout.js';
  import Spinner from '../components/ui/Spinner.svelte';
  import { startRest as startRestTimer, stopRest, noteRestLastTime } from '../stores/restTimer.js';
  import { REST_LENGTHS, restLength, ownRest, withOwnRest, restLengthLabel } from '../lib/rest-length.js';
  import { nextUp, lastTimeFor } from '../lib/rest-next.js';
  import BodyStats from '../components/diary/BodyStats.svelte';
  import GymTools from '../components/diary/GymTools.svelte';
  import { showSuccess, showError, showToast } from '../stores/toast.js';
  import { localDateStr } from '../lib/db.js';
  import { trainedDates, excusedOnly, hasWorkingSet } from '../lib/trained-day.js';
  import { LtApi } from '../lib/api.js';
  import { syncTouched } from '../lib/sync-refresh.js';
  import { confirmDialog } from '../stores/confirmDialog.js';
  import { currentUser } from '../stores/auth.js';
  import { resolveAssetUrl } from '../lib/platform.js';
  import { dateFormat } from '../stores/settings.js';
  import { fmtWeight, fmtDuration, countCompletedSets, exerciseVolume, setVolume } from '../lib/workout.js';
  import ExerciseCard from '../components/diary/ExerciseCard.svelte';
  import HoldTimer from '../components/diary/HoldTimer.svelte';
  import SetVideoSheet from '../components/diary/SetVideoSheet.svelte';
  import SetVideoPlayer from '../components/diary/SetVideoPlayer.svelte';
  import { offlineState } from '../lib/offline-api.js';
  import SupersetCard from '../components/diary/SupersetCard.svelte';
  import WorkoutTimer from '../components/diary/WorkoutTimer.svelte';
  import CardioCard from '../components/diary/CardioCard.svelte';
  import BodyStatsWidget from '../components/diary/BodyStatsWidget.svelte';
  import ExercisePicker from '../components/exercises/ExercisePicker.svelte';
  import ExerciseInfoSheet from '../components/exercises/ExerciseInfoSheet.svelte';
  import SmartLogModal from '../components/diary/SmartLogModal.svelte';
  import Sheet from '../components/ui/Sheet.svelte';
  import { portal } from '../lib/portal.js';
  import { wideContent } from '../lib/wide.js';
  import { fade, fly } from 'svelte/transition';
  import { cubicOut } from 'svelte/easing';
  import ActionSheet from '../components/ui/ActionSheet.svelte';
  import ExcuseDaySheet from '../components/diary/ExcuseDaySheet.svelte';
  import { coachingState } from '../stores/coaching.js';
  import { excusedMap, excuseIcon } from '../lib/excused-view.js';

  let showPicker = false;
  let showSmartLog = false;

  async function handleSmartLogSave(mergedExercises) {
    await saveWorkout($currentDate, { ...($todayLog || {}), exercises: mergedExercises });
  }
  let showLoadWorkout = false;
  let showWorkoutActions = false;
  let showDatePicker = false;

  // Set right before opening the Load Workout sheet from an entry point
  // that's already unambiguous about intent (issue #76) — the session-
  // tab strip's own "+" and the Add-menu's "Start a new session" both
  // already told the user exactly what's about to happen, so asking
  // Replace-vs-New-Session AGAIN once they pick a template would be a
  // pointless, confusing second prompt for a decision they already
  // made. loadTemplate consumes and clears this; the Sheet's on:close
  // also clears it, so dismissing without picking anything can't leak
  // a forced mode into the next, unrelated template load.
  let loadWorkoutForcedMode = null;
  function openLoadWorkoutForNewSession() {
    loadWorkoutForcedMode = 'new_session';
    openLoadWorkout();
  }

  // Replace-vs-new-session choice for loadTemplate (issue #76). Promise-
  // wrapped around the ActionSheet's event-based API so loadTemplate can
  // just `await` the user's choice like it already does with
  // confirmDialog elsewhere in this file.
  let showReplaceOrNewSession = false;
  let replaceOrNewSessionTitle = '';
  let _replaceOrNewSessionResolve = null;
  function _askReplaceOrNewSession(msgKey) {
    return new Promise(resolve => {
      _replaceOrNewSessionResolve = resolve;
      replaceOrNewSessionTitle = $_(msgKey);
      showReplaceOrNewSession = true;
    });
  }
  function _handleReplaceOrNewSessionChoice(e) {
    showReplaceOrNewSession = false;
    _replaceOrNewSessionResolve?.(e.detail?.value || null);
    _replaceOrNewSessionResolve = null;
  }
  function _cancelReplaceOrNewSession() {
    showReplaceOrNewSession = false;
    _replaceOrNewSessionResolve?.(null);
    _replaceOrNewSessionResolve = null;
  }

  // switchSession() only touches the workout store — `notes` here is a
  // local component variable bound to the textarea (same pattern as
  // every other action in this file that imperatively re-syncs it after
  // changing $todayLog, e.g. loadTemplate/copyFromYesterday), so it
  // needs its own re-sync or switching sessions would leave the
  // PREVIOUS session's notes showing in the box.
  async function handleSwitchSession(sessionId) {
    // switchSession is now async (fetches fresh rather than trusting a
    // cached list — see stores/workout.js for why), so this must await
    // it before reading $todayLog, or notes would sync from the
    // PREVIOUS session's data instead of the one just switched to.
    await switchSession($currentDate, sessionId);
    notes = $todayLog?.notes || '';
  }

  // Per-tab delete (issue #76) — separate from the ⋮ menu's "Delete
  // Workout" (which always targets whatever's currently displayed):
  // this can remove a DIFFERENT, inactive tab without switching to it
  // first, e.g. cleaning up a duplicate created while testing.
  async function handleDeleteSessionTab(sessionId) {
    if (!await confirmDialog({
      title: $_('diary.confirm.delete_workout_title'),
      message: $_('diary.confirm.delete_workout_msg'),
      confirmText: $_('diary.confirm.delete_workout_confirm'),
      dangerous: true,
    })) return;
    // Captured BEFORE the delete — deleteSession may itself change
    // currentSessionId (when it falls back to loadWorkout), so checking
    // afterward would always compare against the wrong, already-updated
    // value.
    const wasActive = sessionId === $currentSessionId;
    await deleteSession($currentDate, sessionId);
    if (wasActive) notes = $todayLog?.notes || '';
    showSuccess($_('diary.toast.workout_deleted'));
  }
  $: replaceOrNewSessionActions = [
    { label: $_('diary.confirm.replace_confirm'), icon: 'swap_horiz', value: 'replace', danger: true },
    { label: $_('diary.confirm.start_new_session'), icon: 'add_circle', value: 'new_session' },
  ];
  let notes = '';
  let notesExpanded = false;
  let loading = true;
  let editingName = false;
  let editNameValue = '';

  // ── Rest timer ────────────────────────────────────────────────────────
  let showBodyStats = false;
  let showGymTools = false;
  let showSummary = false;

  // ── Calendar picker state ──────────────────────────────────────────
  let calYear  = new Date().getFullYear();
  let calMonth = new Date().getMonth();
  let showYearPicker = false;
  let showMonthPicker = false;
  $: calFirstDay    = new Date(calYear, calMonth, 1).getDay();
  $: calDaysInMonth = new Date(calYear, calMonth + 1, 0).getDate();
  $: calMonthName   = new Date(calYear, calMonth, 1).toLocaleDateString(dateLocale($locale), { month: 'long' });
  $: yearRange      = Array.from({ length: 22 }, (_, i) => (new Date().getFullYear() - 10) + i);
  $: DAY_LABELS     = weekdayNames($locale);

  // PR badges (src/lib/pr-sets.js is the one rule): each exercise's history
  // is fetched once and kept as it came; the badges are worked out from it,
  // today's sets in order and the day's earlier workouts every time any of
  // them changes, so they are the same on opening the day again, on a
  // changed or unticked earlier set, and on another date.
  let historyByExId = {};
  const historyAsked = new Set();
  async function fetchHistories(ids) {
    const got = {};
    await Promise.all(ids.map(async id => {
      try { got[id] = (await LtApi.getWorkoutHistory(id)) || []; } catch {}
    }));
    historyByExId = { ...historyByExId, ...got };
  }
  // On opening and after a sync: every exercise on screen, again.
  async function loadPrevBests() {
    const ids = [...new Set(exercises.map(e => e.exercise_id).filter(Boolean))];
    ids.forEach(id => historyAsked.add(id));
    await fetchHistories(ids);
  }
  // An exercise added later, or on another date, is fetched when it shows up.
  $: {
    const missing = [...new Set(exercises.map(e => e.exercise_id).filter(Boolean))]
      .filter(id => !historyAsked.has(id));
    if (missing.length) {
      missing.forEach(id => historyAsked.add(id));
      fetchHistories(missing);
    }
  }

  // The exercise lists of this day's workouts before the one on screen.
  $: earlierToday = earlierWorkouts($todaySessions, $currentSessionId, $currentDate);

  // For each exercise position in the current workout, which set indices
  // are PRs: they beat the history and every earlier set of it today.
  $: prFlagsByIdx = prFlags({ exercises, history: historyByExId, date: $currentDate, earlier: earlierToday });
  $: prCountToday = Object.values(prFlagsByIdx).reduce((sum, s) => sum + s.size, 0);

  // The rows the trained-day rule reads (src/lib/trained-day.js), the same
  // rule as Statistics and the server's streak: a day counts when it has a
  // completed working set, or a cardio session while Track Cardio is on.
  let recentWorkoutRows = [];
  let cardioRows = [];
  // Days excused (issue #121): one small row each, all of them at once.
  let excusedRows = [];
  async function loadWorkoutDates() {
    try {
      recentWorkoutRows = await LtApi.getRecentWorkouts(365);
    } catch {}
    try {
      excusedRows = await LtApi.listExcusedDays();
    } catch {}
    // Cardio is opt-in (settings.cardioEnabled, off by default), and turning
    // it on is what makes those days count. While it's off it isn't fetched,
    // and anything fetched earlier is dropped, so nobody gets streak credit
    // from sessions their Diary isn't showing them. Changing the setting
    // means leaving the Diary, and the route key remounts this component on
    // the way back.
    if (!$cardioEnabled) {
      cardioRows = [];
      return;
    }
    try {
      // Bare GET (no start/end): cardio's recent rows, capped at 500.
      cardioRows = await LtApi.listCardio();
    } catch {}
  }

  // Every trained day: what the streak, the week strip and the calendar
  // dots below mark. Gated on the setting here as well as at the fetch, so
  // cardio can never outlive the opt-in.
  $: activeDateSet = trainedDates({ workouts: recentWorkoutRows, cardio: cardioRows, cardioOn: $cardioEnabled });

  // Excused days, by date, and the ones that still read as excused: a day
  // trained anyway counts as trained (the workout wins; its excuse stays).
  $: excusedByDate = excusedMap(excusedRows);
  $: excusedDateSet = excusedOnly(excusedRows, activeDateSet);
  $: excusedHere = excusedByDate.get($currentDate) || null;
  // "Excused · Injury": a function, so the calendar's cells (whose loop
  // names its item `_`) can say it too.
  $: excuseLabel = (reason) => $_('excused.banner', { values: { reason: $_(`excused.reason.${reason}`) } });
  // This day trained: by the rule, or by the workout on screen, which a
  // save may not have brought into the date sets yet.
  $: trainedHere = activeDateSet.has($currentDate) || hasWorkingSet($todayLog?.exercises);

  let showExcuseSheet = false;
  let excuseSaving = false;
  function openExcuseSheet() { showExcuseSheet = true; }
  function _longDate(dateStr) {
    return new Date(dateStr + 'T12:00:00').toLocaleDateString(dateLocale($locale), { weekday: 'long', month: 'long', day: 'numeric', year: dateStr.slice(0, 4) === String(new Date().getFullYear()) ? undefined : 'numeric' });
  }
  async function saveExcuse(e) {
    const { date, reason, note } = e.detail;
    const was = excusedByDate.get(date);
    excuseSaving = true;
    try {
      const res = await LtApi.saveExcusedDay(date, { reason, note });
      showExcuseSheet = false;
      // Removed elsewhere after this change was made: that stands.
      if (res && 'excused' in res && res.excused === null) {
        excusedRows = excusedRows.filter(r => r.date !== date);
        showError($_('excused.toast_removed_elsewhere'));
        loadWorkoutDates();
        return;
      }
      const row = res?.excused || { date, reason, note };
      excusedRows = [...excusedRows.filter(r => r.date !== date), row];
      showSuccess(was ? $_('excused.toast_updated') : $_('excused.toast_saved'));
    } catch (err) {
      showError(err?.message || $_('excused.toast_failed'));
    } finally {
      excuseSaving = false;
    }
  }
  async function removeExcuse(date = $currentDate) {
    // A note is the one thing Remove loses for good: asked first then.
    if (excusedByDate.get(date)?.note && !await confirmDialog({
      title: $_('excused.remove_title'),
      message: $_('excused.remove_msg'),
      confirmText: $_('excused.remove'),
      dangerous: true,
    })) return;
    excuseSaving = true;
    try {
      await LtApi.removeExcusedDay(date);
      excusedRows = excusedRows.filter(r => r.date !== date);
      showExcuseSheet = false;
      showSuccess($_('excused.toast_removed'));
    } catch (err) {
      showError(err?.message || $_('excused.toast_failed'));
    } finally {
      excuseSaving = false;
    }
  }

  // Current streak from activeDateSet — consecutive days back from today
  // (or yesterday, so the user doesn't lose their streak the moment a new
  // day starts before they've logged). Returns 0 if neither today nor
  // yesterday has anything logged. Reactive so it updates when the diary
  // saves a fresh completed set (or cardio session) and the date sets reload.
  $: streakCount = (() => {
    if (!activeDateSet.size) return 0;
    const today = localDateStr();
    const yest = (() => { const d = new Date(); d.setDate(d.getDate() - 1); return localDateStr(d); })();
    // Pick the latest "anchor" — today first, fall back to yesterday so
    // the streak survives the morning grace period.
    let anchor;
    if (activeDateSet.has(today)) anchor = today;
    else if (activeDateSet.has(yest)) anchor = yest;
    else return 0;
    let count = 0;
    const d = new Date(anchor + 'T12:00:00');
    while (activeDateSet.has(localDateStr(d))) {
      count++;
      d.setDate(d.getDate() - 1);
    }
    return count;
  })();
  // Desktop right-rail visibility toggle. 'pinned' = default sticky
  // sidebar; 'hidden' = rail collapses to a fixed edge-tab so the
  // center column reclaims that width. Persists per-device so a
  // heads-down lifter's preference sticks between sessions. Mirrors
  // NutriTrace's Diary rail pattern (nt:diaryRailMode) — LT-scoped
  // key. Reactive save writes back on every change.
  // Rail mode + overlay state — ported 1:1 from NT so LT's Diary
  // right rail behaves identically. Three surfaces:
  //   pinned — rail sits in the desktop grid (default)
  //   hidden — rail folded out of the grid; a portaled edge tab
  //     hovers on the right of the viewport. Clicking it flips
  //     `_railOverlay` and slides the rail back in as a fixed
  //     overlay above the page content, without reclaiming the
  //     grid column.
  //   hidden + overlay — the overlay carries a pin button that
  //     returns to 'pinned', and a close button that dismisses
  //     the overlay while staying in 'hidden'.
  // `_railMode` persists to localStorage; overlay is transient.
  const RAIL_MODE_KEY = 'lt:diaryRailMode';
  let _railMode = 'pinned';
  let _railOverlay = false;
  if (typeof localStorage !== 'undefined') {
    const saved = localStorage.getItem(RAIL_MODE_KEY);
    if (saved === 'hidden' || saved === 'pinned') _railMode = saved;
  }
  function _persistRailMode() {
    try { localStorage.setItem(RAIL_MODE_KEY, _railMode); } catch { /* ignore */ }
  }
  function railPin() {
    _railMode = 'pinned';
    _railOverlay = false;
    _persistRailMode();
  }
  function railHide() {
    _railMode = 'hidden';
    _railOverlay = false;
    _persistRailMode();
  }
  function railToggleOverlay() {
    if (_railPinnedShown) return;
    _railOverlay = !_railOverlay;
  }

  // Room for the three-column desktop grid: session column, an exercise
  // column at least 720px wide and the 340px Overview rail, with the gaps
  // and page padding (the grid rule below). Measured from .diary-body
  // itself, so a pinned sidebar and the scrollbar count. A 1280px viewport
  // was the old gate: with less width than this the rail sat over the
  // exercise list (100px of it in a 1280px window, more beside a sidebar).
  const HUD_COL = 280, CENTER_MIN = 720, RAIL_COL = 340, GRID_GAP = 24;
  const _pagePx = () => {
    if (typeof document === 'undefined') return 16;
    return parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--page-px')) || 16;
  };
  // A first guess from the window and the pinned sidebar, so the first
  // frame is already right; _measureRail replaces it with the real width.
  let _bodyW = typeof window === 'undefined' ? 0
    : window.innerWidth - (parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--sidebar-w')) || 0);
  $: _railRoom = _bodyW >= HUD_COL + CENTER_MIN + RAIL_COL + 2 * GRID_GAP + 2 * _pagePx();
  // Two columns (no rail): is the exercise column still 720px wide? Below
  // that its cards stay linear (history above the sets, not beside them).
  $: _centerRoom = _bodyW >= HUD_COL + CENTER_MIN + 20 + 2 * _pagePx() + _edgeTabGutter;  // the two-column gap is 20px
  // On a touch screen the Diary keeps 24px clear for the edge tab's tap
  // area wherever the tab shows (.diary-body.edge-tab-room).
  const _coarse = typeof window !== 'undefined' && !!window.matchMedia?.('(pointer: coarse)').matches;
  $: _edgeTabGutter = _coarse && $wideContent && !_railPinnedShown ? 24 : 0;
  // The pinned Overview rail is on screen: wide-content, room for its
  // column, and the rail pinned. It carries Load Workout, Body Stats, Gym
  // Tools and Workout Actions inline, so the page header holds only Add and
  // Coach Feedback. Everywhere else (phones, tablets, phone landscape, an
  // open foldable, a narrow desktop window, a hidden rail) the top-right
  // strip carries every tool instead.
  $: _railPinnedShown = $wideContent && _railRoom && _railMode === 'pinned';
  // Wherever the pinned rail is not up at a wide-content width (rail hidden,
  // or no room for its column), the edge tab opens the same widgets as an
  // overlay, so This Week, Recent and the program card stay one tap away.
  // An overlay left open closes when the pinned rail takes over, or when the
  // window gets too narrow for it.
  $: if ((_railPinnedShown || !$wideContent) && _railOverlay) _railOverlay = false;

  // Rail measurement — the pinned rail is portaled to document.body
  // so position:fixed resolves against the viewport (not against
  // .page-transition, which has will-change:transform + is itself
  // fixed, breaking fixed positioning for descendants). JS reads
  // the grid's live bounding rect and pushes it into three CSS
  // variables so the aside sits exactly on top of the reserved
  // 340px column even though it's now outside the flow.
  let _railStickyTopPx = 0;   // exposed as --diary-rail-top
  let _railFixedLeftPx = 0;   // exposed as --diary-rail-left
  let _railFixedWidthPx = 340; // exposed as --diary-rail-width
  let _diaryRightRailEl = null;
  let _diaryBodyEl = null;
  function _measureRail() {
    if (!_diaryBodyEl) return;
    const gridRect = _diaryBodyEl.getBoundingClientRect();
    if (Math.round(gridRect.width) !== _bodyW) _bodyW = Math.round(gridRect.width);
    const colWidth = _railFixedWidthPx;
    const leftPx = Math.max(0, Math.round(gridRect.right - colWidth));
    const scrollY = window.scrollY || document.documentElement.scrollTop || 0;
    const pad = parseFloat(getComputedStyle(_diaryBodyEl).paddingTop || '0') || 0;
    const naturalDocTop = gridRect.top + scrollY + pad;
    const rootCS = getComputedStyle(document.documentElement);
    const pageTop = parseFloat(rootCS.getPropertyValue('--page-top') || rootCS.getPropertyValue('--safe-top') || '0') || 0;
    const hamRow  = parseFloat(rootCS.getPropertyValue('--hamburger-row') || '0') || 0;
    const topPx = Math.max(0, Math.round(naturalDocTop - pageTop - hamRow));
    if (topPx  !== _railStickyTopPx)  _railStickyTopPx  = topPx;
    if (leftPx !== _railFixedLeftPx)  _railFixedLeftPx  = leftPx;
  }
  let _railResizeObs = null;

  // 7-day peek for the desktop right rail. Returns the last 7 dates
  // (oldest first, today last) with a flag for whether activeDateSet
  // has a completed workout or cardio session that day. Reactive on
  // activeDateSet so it updates as new sessions land.
  $: weekPeekDays = (() => {
    const out = [];
    const base = new Date();
    for (let i = 6; i >= 0; i--) {
      const d = new Date(base);
      d.setDate(base.getDate() - i);
      const key = localDateStr(d);
      out.push({
        key,
        dow: d.toLocaleDateString(dateLocale($locale), { weekday: 'narrow' }),
        dom: d.getDate(),
        done: activeDateSet.has(key),
        excused: excusedDateSet.has(key) ? excusedByDate.get(key) : null,
        isToday: i === 0,
      });
    }
    return out;
  })();
  $: weekWorkoutCount = weekPeekDays.filter(d => d.done).length;

  function openDatePicker() {
    const d = new Date($currentDate + 'T12:00:00');
    calYear  = d.getFullYear();
    calMonth = d.getMonth();
    showYearPicker  = false;
    showMonthPicker = false;
    showDatePicker  = true;
    loadWorkoutDates();
  }
  function calPrevMonth() { if (calMonth === 0) { calYear--; calMonth = 11; } else calMonth--; }
  function calNextMonth() { if (calMonth === 11) { calYear++; calMonth = 0; } else calMonth++; }
  function calPickDay(day) {
    const m = String(calMonth + 1).padStart(2, '0');
    const d = String(day).padStart(2, '0');
    const dateStr = `${calYear}-${m}-${d}`;
    showDatePicker = false;
    loadWorkout(dateStr).then(() => { notes = $todayLog?.notes || ''; loadCoachFeedback(dateStr); loadSetMedia(dateStr); });
  }
  function calPickYear(y)  { calYear = y; showYearPicker = false; }
  function calPickMonth(m) { calMonth = m; showMonthPicker = false; }

  function formatDateSub(dateStr) {
    const d = new Date(dateStr + 'T12:00:00');
    if ($dateFormat === 'EU') return d.toLocaleDateString('en-GB', { day: '2-digit', month: '2-digit', year: 'numeric' });
    if ($dateFormat === 'ISO') return dateStr;
    return d.toLocaleDateString('en-US', { month: '2-digit', day: '2-digit', year: 'numeric' });
  }


  // Program templates for "Load Workout" sheet
  let programs = [];
  let loadingPrograms = false;
  let selectedProgram = null;

  // Template preview — info icon on each row in the Load Workout sheet
  // opens a second sheet showing what's inside the template (exercises +
  // target sets/reps/weight + superset groupings) so the user can decide
  // before loading. Mirrors NutriTrace's meal/recipe info-button pattern
  // on the Foods picker.
  let templateInfo = null; // null = closed, else the template object
  function openTemplateInfo(t) { templateInfo = t; }
  function loadFromInfo() {
    const t = templateInfo;
    templateInfo = null;
    if (t) loadTemplate(t);
  }
  function _fmtTplExerciseTarget(ex) {
    // Timed exercises (issue #89) prescribe a duration, not reps.
    if (ex.set_type === 'time') {
      const t = (v) => fmtSetDuration(parseDuration(v)) || '-';
      if (ex.set_specs?.length) {
        return ex.set_specs.map(s => s.weight ? `${t(s.duration)} @ ${s.weight}${$weightUnit}` : t(s.duration)).join(', ');
      }
      const sets = ex.target_sets || 1;
      const w = ex.target_weight ? ` @ ${ex.target_weight}${$weightUnit}` : '';
      return `${sets}×${t(ex.target_duration)}${w}`;
    }
    // Distance and calorie exercises (issue #119) prescribe an amount.
    if (ex.set_type === 'distance' || ex.set_type === 'calories') {
      const u = ex.set_type === 'distance' ? ` ${distanceUnitOf(ex, $weightUnit === 'lbs', $exerciseDistanceUnits)}` : '';
      const t = (v) => (!v ? '-' : ex.set_type === 'calories' ? $_('exercise_card.n_cal', { values: { n: v } }) : `${v}${u}`);
      const key = ex.set_type === 'distance' ? 'distance' : 'calories';
      if (ex.set_specs?.length) {
        return ex.set_specs.map(s => s.weight ? `${t(s[key])} @ ${s.weight}${$weightUnit}` : t(s[key])).join(', ');
      }
      const sets = ex.target_sets || 1;
      const w = ex.target_weight ? ` @ ${ex.target_weight}${$weightUnit}` : '';
      return `${sets}×${t(ex[`target_${key}`])}${w}`;
    }
    // Per-set spec wins when present (template author pinned each set);
    // otherwise fall back to the uniform sets/reps/weight target row.
    if (ex.set_specs?.length) {
      return ex.set_specs.map(s => {
        const w = s.weight ? `${s.weight}${$weightUnit}` : '';
        const r = s.reps || '—';
        return w ? `${r}×${w}` : $_('rest_bar.reps', { values: { n: r } });
      }).join(', ');
    }
    const sets = ex.target_sets || 1;
    const reps = ex.target_reps || '—';
    const w = ex.target_weight ? `${ex.target_weight}${$weightUnit}` : '';
    return w ? `${sets}×${reps} @ ${w}` : `${sets}×${reps}`;
  }

  $: exercises = $todayLog?.exercises || [];
  $: workoutName = $todayLog?.name || '';
  $: stats = countCompletedSets(exercises);
  $: durationMin = $todayLog?.duration_min || 0;
  // Progress-strip stats (session-level): total volume moved on completed
  // sets. Uses the load-type-aware helper so per-side / alternating
  // exercises contribute the correct multiplier.
  $: totalVolume = exercises.reduce((sum, ex) => sum + exerciseVolume(ex), 0);
  $: showProgressStrip = exercises.length > 0 && (stats.completed > 0 || $timerState === 'running' || $timerState === 'paused');

  // "Now doing" — the first exercise with any incomplete working set. Tapping
  // the floating pill scrolls directly to its card. For supersets we report
  // the superset group as a single "Superset: A / B" label.
  $: currentStatus = (() => {
    for (let i = 0; i < exercises.length; i++) {
      const ex = exercises[i];
      const working = (ex.sets || []).filter(s => !s.warmup);
      if (working.length === 0) continue;
      const done = working.filter(s => s.completed).length;
      if (done >= working.length) continue;
      // Found it. Figure out if it's in a superset.
      const ssId = ex.superset_id;
      if (ssId != null && ex.superset_size > 1) {
        const group = exercises.filter(e => e.superset_id === ssId);
        const firstIdx = exercises.findIndex(e => e.superset_id === ssId);
        const names = group.map(g => g.exercise_name).filter(Boolean).slice(0, 2);
        return {
          label: $_('training.superset_named', { values: { names: names.join(' / ') } }),
          setInfo: $_('training.set_of', { values: { n: done + 1, total: working.length } }),
          anchorIdx: firstIdx,
          isSuperset: true,
        };
      }
      return {
        label: ex.exercise_name || $_('training.exercise_n', { values: { n: i + 1 } }),
        setInfo: $_('training.set_of', { values: { n: done + 1, total: working.length } }),
        anchorIdx: i,
        isSuperset: false,
      };
    }
    return null;
  })();

  function scrollToCurrent() {
    if (!currentStatus) return;
    const el = document.querySelector(`[data-ex-idx="${currentStatus.anchorIdx}"]`);
    if (!el) return;
    el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  $: showDragReorder = $exerciseReorderMethod === 'drag' || $exerciseReorderMethod === 'both';
  $: showReorderButtons = $exerciseReorderMethod === 'buttons' || $exerciseReorderMethod === 'both';

  // Group exercises by superset_id
  $: supersetGroups = (() => {
    const groups = [];
    let i = 0;
    while (i < exercises.length) {
      const ex = exercises[i];
      const ssId = ex.superset_id;
      if (ssId != null && ex.superset_size > 1) {
        const group = [];
        const startI = i;
        while (i < exercises.length && exercises[i].superset_id === ssId) {
          group.push(exercises[i]);
          i++;
        }
        groups.push({ type: 'superset', startIdx: startI, exercises: group, supersetId: ssId, targetSets: group[0]?.target_sets || 1 });
      } else {
        groups.push({ type: 'single', startIdx: i, exercises: [ex] });
        i++;
      }
    }
    return groups;
  })();

  // Workout action sheet items (dynamic — includes timer reset when active)
  $: workoutActions = [
    { label: $_('diary.actions.replace_workout'), icon: 'swap_horiz', value: 'replace' },
    { label: $_('diary.actions.copy_yesterday'), icon: 'content_copy', value: 'copy_yesterday' },
    // Excuse a day you couldn't train (issue #121); a day trained already
    // counts as trained, so it isn't offered there.
    ...(excusedHere ? [{ label: $_('excused.action_edit'), icon: 'edit_calendar', value: 'excuse' }]
      : !trainedHere ? [{ label: $_('excused.action'), icon: 'event_busy', value: 'excuse' }] : []),
    ...($timerState ? [{ label: $_('diary.actions.reset_timer'), icon: 'timer_off', value: 'reset_timer' }] : []),
    { label: $_('diary.actions.clear_workout'), icon: 'delete_sweep', value: 'clear', danger: true },
    // Issue #76: distinct from "Clear" (empties this session's content but
    // keeps the row) — this removes the row entirely. Previously there was
    // no way to do this from the UI at all. Only offered once a session
    // actually exists to delete.
    ...($currentSessionId != null ? [{ label: $_('diary.actions.delete_workout'), icon: 'delete_forever', value: 'delete', danger: true }] : []),
  ];
  // Small helper so the inline rail card can trigger the same action
  // path the mobile ActionSheet uses, without simulating a select event
  // shape at every call site.
  const _runWorkoutAction = (value) => handleWorkoutAction({ detail: { value } });

  // Undated "anytime" prescriptions from the user's coach. Surfaced as a
  // "Suggested by your coach" card so the member can pick one and start it
  // today — until this lands they were created server-side and rendered
  // nowhere on the member's diary.
  let suggestedPrescriptions = [];
  // Every prescription waiting for an answer, dated ones too (the dot on
  // Programs counts them, so they are all answerable here, on any day).
  let askingPrescriptions = [];
  async function loadSuggestedPrescriptions() {
    try {
      const all = await LtApi.getMyUpcomingPrescriptions();
      // Undated and accepted: dated ones show in the banner on their day.
      // (The server leaves out declined ones.)
      suggestedPrescriptions = (all || []).filter(p => !p.date && p.status !== 'declined' && pxStatus(p) === 'accepted');
      askingPrescriptions = (all || []).filter(p => pxStatus(p) === 'pending');
    } catch { suggestedPrescriptions = []; askingPrescriptions = []; }
  }
  // The one in today's banner asks there.
  $: askingShown = askingPrescriptions.filter(p => p.id !== $todayPrescription?.id);

  // Coach feedback for the current date. Loaded separately because the
  // diary's workout GET is served local-first from SQLite which has no
  // feedback table — without this the workout banner + per-exercise notes
  // would stay invisible to the member until a cache miss.
  // ── Set videos (issue #57) ─────────────────────────
  // A day's clips are fetched as rows only: enough to mark which sets have
  // footage, with no video downloaded until someone opens one.
  let setMedia = [];
  let videoSheetOpen = false;
  let videoSheetExercise = null;
  let playerOpen = false;
  let playerMedia = null;
  let playerSubtitle = '';
  $: mediaBySet = new Map((setMedia || []).filter(m => m.set_uuid).map(m => [m.set_uuid, m]));

  async function loadSetMedia(dateStr) {
    try {
      const r = await LtApi.getSetMediaForDate(dateStr);
      setMedia = r?.media || [];
    } catch {
      setMedia = [];
    }
  }

  function openVideoSheet(idx) {
    const ex = exercises[idx];
    if (!ex) return;
    videoSheetExercise = ex;
    videoSheetOpen = true;
  }

  function openClip(media) {
    playerMedia = media;
    // Name the set, so a clip opened from a collapsed card is not a mystery.
    const ex = exercises.find(e => e.uuid === media?.exercise_uuid);
    const setNo = ex ? (ex.sets || []).findIndex(st => st.uuid === media?.set_uuid) + 1 : 0;
    playerSubtitle = ex
      ? (setNo > 0 ? $_('diary.clip_of_set', { values: { exercise: ex.exercise_name, n: setNo } }) : ex.exercise_name)
      : '';
    playerOpen = true;
  }

  function onClipDeleted(e) {
    setMedia = setMedia.filter(m => m.id !== e.detail.id);
  }

  async function loadCoachFeedback(dateStr) {
    try {
      const fb = await LtApi.getWorkoutFeedback(dateStr);
      // Merge into todayLog so the existing render path picks it up.
      todayLog.update(curr => curr ? { ...curr, feedback: fb || [] } : curr);
    } catch { /* server old / offline — leave existing feedback alone */ }
  }

  // Coachee reply state. Keyed by feedback id so each note has its own
  // open/closed + draft state. Saving an empty reply clears it server-side.
  let replyDrafts = {};
  let replyOpenId = null;
  let replySaving = null;

  function openReply(fb) {
    replyOpenId = fb.id;
    if (!(fb.id in replyDrafts)) replyDrafts[fb.id] = fb.member_reply || '';
    replyDrafts = replyDrafts;
    // Tapping Reply counts as acknowledging the note — mark seen on the
    // server (idempotent, no-op if already seen) so the coach gets a
    // read-receipt without forcing the member through the inbox.
    if (!fb.seen_by_member_at) {
      LtApi.markCoachFeedbackSeen(fb.id).catch(() => {});
      todayLog.update(curr => {
        if (!curr?.feedback) return curr;
        return {
          ...curr,
          feedback: curr.feedback.map(f =>
            f.id === fb.id ? { ...f, seen_by_member_at: new Date().toISOString() } : f
          ),
        };
      });
      loadUnreadFeedback();
    }
  }

  let replySavedFlash = null;
  async function saveReply(fbId) {
    if (replySaving) return;
    replySaving = fbId;
    const text = (replyDrafts[fbId] || '').trim();
    try {
      await LtApi.replyToCoachFeedback(fbId, text);
      // Optimistically patch the local feedback list — saves a round-trip.
      todayLog.update(curr => {
        if (!curr?.feedback) return curr;
        return {
          ...curr,
          feedback: curr.feedback.map(f =>
            f.id === fbId
              ? { ...f, member_reply: text || null, member_replied_at: text ? new Date().toISOString() : null }
              : f
          ),
        };
      });
      // Brief checkmark flash before closing the editor, so the save reads
      // as a confirmed action visually (not just a toast).
      replySavedFlash = fbId;
      setTimeout(() => {
        if (replySavedFlash === fbId) replySavedFlash = null;
        if (replyOpenId === fbId) replyOpenId = null;
      }, 600);
    } catch(e) { showError(e.message || $_('diary_extra.toast.reply_failed')); }
    replySaving = null;
  }

  // Svelte action — focuses the element when it mounts. Used on the
  // reply textarea so the member can start typing immediately after
  // tapping Reply (saves a redundant tap on the field itself).
  function autofocus(node) {
    setTimeout(() => node.focus(), 0);
    return {};
  }

  async function deleteReply(fbId) {
    if (!await confirmDialog({
      title: $_('diary.confirm.delete_reply_title'),
      message: $_('diary.confirm.delete_reply_msg'),
      confirmText: $_('common.delete'),
      dangerous: true,
    })) return;
    replyDrafts[fbId] = '';
    await saveReply(fbId);
  }

  // Inbox state — full list of feedback (lazy loaded when user opens the
  // inbox) + the set of dates with unread feedback (pulled cheaply on mount
  // so the badge + calendar dots render without parsing the whole list).
  let unreadFeedbackDates = new Set();
  let unreadFeedbackCount = 0;
  async function loadUnreadFeedback() {
    try {
      const dates = await LtApi.getUnreadCoachFeedbackDates();
      unreadFeedbackDates = new Set(dates || []);
      unreadFeedbackCount = (dates || []).length;
    } catch { unreadFeedbackDates = new Set(); unreadFeedbackCount = 0; }
  }

  let showCoachInbox = false;
  let inboxRows = [];
  $: showCoachInboxButton = !!$currentUser?.trainer_id || unreadFeedbackCount > 0 || inboxRows.length > 0;
  let inboxLoading = false;
  async function openCoachInbox() {
    showCoachInbox = true;
    inboxLoading = true;
    try { inboxRows = await LtApi.getCoachFeedbackInbox(); }
    catch { inboxRows = []; }
    inboxLoading = false;
  }
  // Reactive, so the words follow a language that loads after the screen.
  $: relInboxTime = (t) => relMoment(t, $_, $locale);
  async function inboxOpenDate(row) {
    showCoachInbox = false;
    // Explicit user action — mark this specific row seen on the server,
    // then refresh the unread tally so the badge / calendar dots update.
    try { await LtApi.markCoachFeedbackSeen(row.id); } catch {}
    if (row.workout_date && row.workout_date !== $currentDate) {
      await loadWorkout(row.workout_date);
      notes = $todayLog?.notes || '';
      await loadCoachFeedback(row.workout_date);
    } else {
      await loadCoachFeedback(row.workout_date || $currentDate);
    }
    loadUnreadFeedback();
  }

  async function markAllInboxSeen() {
    try { await LtApi.markCoachFeedbackSeen(); } catch {}
    inboxRows = inboxRows.map(r => ({ ...r, seen_by_member_at: r.seen_by_member_at || new Date().toISOString() }));
    loadUnreadFeedback();
  }

  // A prescription asks first: Accept, then Load as before; Decline and it
  // goes. A server from before this sends no status: accepted. Answering
  // works offline (it waits and goes when the connection is back).
  const pxStatus = (px) => px?.status || 'accepted';
  async function answerPrescription(px, answer) {
    const coach = px.trainer_name || $_('diary.prescription.your_coach');
    if (answer === 'decline' && !await confirmDialog({
      title: $_('diary.prescription.decline_title'),
      message: $_('diary.prescription.decline_message', { values: { name: coach } }),
      confirmText: $_('diary.prescription.decline'),
      cancelText: $_('common.cancel'),
    })) return;
    const show = (status) => {
      todayPrescription.update(p => (p && p.id === px.id ? (status === 'declined' ? null : { ...p, status }) : p));
      askingPrescriptions = askingPrescriptions.filter(p => p.id !== px.id);
      if (status === 'accepted' && !px.date) suggestedPrescriptions = [...suggestedPrescriptions.filter(p => p.id !== px.id), { ...px, status }];
    };
    try {
      const res = await fetch(`/api/prescriptions/${px.id}/answer`, { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ answer }) });
      const r = await res.json().catch(() => ({}));
      // Answered already (on another device): show that answer.
      if (res.status === 409 && r?.prescription?.status) { show(r.prescription.status); showError(r.error); return; }
      if (!res.ok) throw new Error(r?.error || `HTTP ${res.status}`);
      const status = r?.status || (answer === 'accept' ? 'accepted' : 'declined');
      show(status);
      showSuccess(status === 'accepted' ? $_('diary.prescription.accepted') : $_('diary.prescription.declined'));
      // Answered on the server: read again, so the copies kept for a dead
      // zone are the answered ones. Kept for later (no connection): what is
      // shown stays (the phone's own copy has no prescriptions to read).
      if (!r?.queued) {
        LtApi.getMyPrescriptionForDate($currentDate).then(p => { if ($currentDate) todayPrescription.set(p || null); }).catch(() => {});
        loadSuggestedPrescriptions();
      }
      import('../stores/coaching.js').then(m => m.refreshCoaching()).catch(() => {});
    } catch (e) { showError(e.message); }
  }

  async function startSuggestedPrescription(px) {
    let exs;
    if (px.template_id) {
      try {
        const tpl = await LtApi.getTemplate(px.template_id);
        exs = tpl.exercises || [];
      } catch { showError($_('diary_extra.toast.cant_load_template')); return; }
    } else if (Array.isArray(px.exercises)) {
      exs = px.exercises;
    } else {
      showError($_('diary_extra.toast.no_exercises')); return;
    }
    await loadTemplate({
      exercises: exs,
      name: px.template_name || px.name || $_('diary.prescription.coach_pick'),
      id: px.template_id || null,
    }, 'diary.confirm.replace_suggested_msg');
  }

  onMount(async () => {
    // {#key $location} re-mounts this route on every nav. Re-fetching
    // when the store already holds the target date causes a visible flash
    // on the meal cards. Skip the refetch if the store is already on the
    // right date.
    // Opened from the rest notification: that workout's day, not today's.
    const targetDate = _takeOpenDate() || localDateStr();
    if ($currentDate !== targetDate || !$todayLog) {
      await loadWorkout(targetDate);
    } else {
      currentDate.set(targetDate);
    }
    // A tap on the rest notification that arrived during the load above.
    const lateDate = _takeOpenDate();
    if (lateDate && lateDate !== $currentDate) await loadWorkout(lateDate);
    notes = $todayLog?.notes || '';
    loading = false;
    // A shortcut that arrived during the first load.
    if (_pendingShortcut) _runShortcut();
    loadActiveProgram();
    loadSuggestedPrescriptions();
    loadCoachFeedback($currentDate);
    loadSetMedia($currentDate);
    loadUnreadFeedback();

    // Deep-link: ExerciseDetail's "Log this today" stashes the exercise
    // payload here before push('/'). Pick it up and add as the next
    // exercise in today's workout, then clear the hint.
    try {
      const raw = sessionStorage.getItem('lt:diary-add-exercise');
      if (raw) {
        sessionStorage.removeItem('lt:diary-add-exercise');
        const ex = JSON.parse(raw);
        if (ex?.id) {
          // Defer so the rest of onMount's state settles first.
          setTimeout(() => addExercise(ex), 0);
        }
      }
    } catch {}
    // Streak + calendar dot indicators rely on the workout-dates set.
    // Loading it on mount instead of only when the picker opens means
    // the streak chip is live the whole time the diary is open.
    loadWorkoutDates();
    // Cache per-exercise previous bests for inline PR detection.
    loadPrevBests();

    // Auto-enable wake lock if setting is on
    if ($screenKeepAwake) {
      enableWakeLock();
    }

    document.addEventListener('visibilitychange', handleVisibility);
    _startDayTick();

    // Native server mode: loadWorkout reads local SQLite first, so a fresh
    // post-connect mount can see an empty cache before the differential
    // sync finishes pulling workouts down. Refresh after each sync-complete
    // event so the diary populates without requiring force-stop + reopen.
    // Also covers cross-device live updates while user is on the diary.
    if (isNative && getServerUrl()) {
      window.addEventListener('lt:sync-complete', _onSyncComplete);
    }
    window.addEventListener('lt:workout-opened', _onWorkoutOpened);
    window.addEventListener('lt:watch-saved', _onWatchSaved);
  });

  // Local mode: the watch saved a day through this phone (#156), so the day
  // on screen is read again, as a sync does when there is a server.
  function _onWatchSaved(e) {
    const date = e?.detail?.date;
    if (!date || date !== $currentDate) return;
    loadWorkout(date, { preferFresher: true });
    loadWorkoutDates();
    loadPrevBests();
  }

  // Another workout opened from outside the Diary (Trace starting one from a
  // template): the notes box shows its notes, not the last one's, which a
  // tap away would have saved onto it.
  function _onWorkoutOpened() {
    notes = $todayLog?.notes || '';
  }

  // The rest notification names the day its workout is on (App.svelte).
  // Listened for from the start, not after onMount's first load: a tap that
  // arrives while that load is under way would otherwise be lost.
  if (typeof window !== 'undefined') window.addEventListener('lt:diary-open-date', _onOpenDate);
  function _takeOpenDate() {
    try {
      const d = sessionStorage.getItem('lt:diary-open-date');
      if (d) sessionStorage.removeItem('lt:diary-open-date');
      return /^\d{4}-\d{2}-\d{2}$/.test(d || '') ? d : null;
    } catch { return null; }
  }
  function _onOpenDate() {
    // Still loading: onMount takes the day when that is done.
    if (loading) return;
    const d = _takeOpenDate();
    if (d && d !== $currentDate) goToDiaryDate(d);
  }

  // ── App icon shortcuts (from TraceApps/nutritrace#278) ─────────────
  // /?new=workout|weight (lib/app-shortcut.js), always for today. Start
  // Workout shows the workout under way as it is (the latest session), opens
  // Load Workout for a new session when every one is finished, and Load
  // Workout on an empty day. Log
  // Weight opens Body Stats. Taken off the address at once, so going back
  // here doesn't open it again; run once the first load is done.
  let _pendingShortcut = null;
  $: _queueShortcut(shortcutFromQuery($querystring));
  function _queueShortcut(kind) {
    if (!kind) return;
    replace('/');
    _pendingShortcut = kind;
    if (!loading) _runShortcut();
  }
  async function _runShortcut() {
    const kind = _pendingShortcut;
    _pendingShortcut = null;
    if (!kind) return;
    const today = localDateStr();
    if ($currentDate !== today) {
      await loadWorkout(today);
      notes = $todayLog?.notes || '';
      loadCoachFeedback(today);
      loadSetMedia(today);
    }
    await tick();
    if (kind === 'weight') {
      // Weight hidden from Body Stats: say where it is turned on.
      if (($bodyStatsVisible || []).includes('weight')) showBodyStats = true;
      else { showToast($_('diary.shortcut.weight_hidden'), 4000); push('/settings/workout'); }
      return;
    }
    // Every workout of the day, read fresh: the one opened by date alone is
    // the first, and a second one may be the one under way.
    try { await loadWorkoutSessions(today); } catch {}
    const plan = startWorkoutPlan($todaySessions, $todayLog);
    if (plan.action === 'switch') await handleSwitchSession(plan.id);
    else if (plan.action === 'load') openLoadWorkout();
    else if (plan.action === 'new_session') openLoadWorkoutForNewSession();
  }

  // Pull-to-refresh: track touch deltas while at scrollY 0. Past a
  // threshold the user gets a brief loading indicator + a refresh
  // (workout + feedback + unread tally + streak/PR caches). Native-feel
  // gesture standard on every fitness app — Capacitor's WebView doesn't
  // ship one, so this is a minimal implementation that gets out of the
  // way when not in use. Disabled in landscape / when not at top of page.
  // Pull-to-refresh removed from this route — App.svelte now owns the
  // gesture globally (native server mode). Diary reloads its data via
  // the lt:sync-complete listener above so pull-to-refresh on this page
  // still gets today's workout + feedback + unread tally + historical
  // dates + PRs + suggestions refreshed, without the two-spinner overlap
  // that used to happen when both handlers fired.

  function _onSyncComplete(e) {
    // Rely on the App-level pull-to-refresh (App.svelte) to fire the sync
    // itself; this listener refreshes everything the Diary route reads
    // locally so a user who pulled while staying on Diary sees the new
    // state without navigating away and back. Previously Diary owned its
    // own route-scoped PTR (removed for family parity, since NT + CT
    // put PTR in App.svelte and having it in both places rendered two
    // spinners on top of each other).
    //
    // Only reload today's workout if THIS pull actually touched
    // workouts or per-entry tombstones (issue reported 2026-09-07: set
    // and weight edits reverting on every change). This event fires on
    // every background sync, roughly every few seconds while Diary is
    // mounted (App.svelte's 30s interval, plus apiFetch.js kicking one
    // on every local-first GET, and loadWorkout below is itself one of
    // those GETs). The overwhelming majority pull nothing relevant, so
    // reloading unconditionally re-read the local cache constantly for
    // no reason, and that cache lagging a save that hadn't round-
    // tripped back through a pull yet is what reverted an edit already
    // reflected in todayLog. preferFresher makes loadWorkout itself
    // refuse to apply anything older than what's already shown, as a
    // second line of defense.
    // A sync that brought nothing: only what lives on the server (the
    // coach's feedback and suggestions) is asked for again; the local reads
    // below would start another sync each (apiFetch.js) for nothing.
    if (e?.detail?.changed === false) {
      if ($currentDate) loadCoachFeedback($currentDate);
      loadUnreadFeedback();
      loadSuggestedPrescriptions();
      return;
    }
    // Body stats the sync brought (a weight logged on the web): the summary in
    // the side rail listens for this signal, which is what a save here sends.
    if (syncTouched(e?.detail, ['bodyStats'])) window.dispatchEvent(new CustomEvent('lt:body-stats-saved'));
    // The program you follow, or its days, changed on the web (or a coach assigned one).
    if (syncTouched(e?.detail, ['programs', 'templates', 'assignments'])) loadActiveProgram({ quiet: true });
    const t = e?.detail?.tables;
    const workoutRelevant = t && ((t.workouts || 0) > 0 || (t.workoutTombstones || 0) > 0);
    if ($currentDate && workoutRelevant) {
      loadWorkout($currentDate, { preferFresher: true }).then(() => loadCoachFeedback($currentDate));
    } else if ($currentDate) {
      loadCoachFeedback($currentDate);
    }
    loadUnreadFeedback();
    loadWorkoutDates();
    loadPrevBests();
    loadSuggestedPrescriptions();
  }

  onDestroy(() => {
    // Don't release wake lock here — it persists across routes via the global store.
    // Only disable if the user had auto-enable setting on (they can toggle manually too)
    document.removeEventListener('visibilitychange', handleVisibility);
    window.removeEventListener('lt:sync-complete', _onSyncComplete);
    window.removeEventListener('lt:workout-opened', _onWorkoutOpened);
    window.removeEventListener('lt:watch-saved', _onWatchSaved);
    window.removeEventListener('lt:diary-open-date', _onOpenDate);
    window.removeEventListener('resize', _clampAddFab);
    _stopDayTick();
  });

  function handleVisibility() {
    if (!document.hidden) {
      _maybeRollDay();
      // Pull fresh coach feedback for the current date (and the unread
      // tally) so notes that landed while the app was backgrounded show
      // up immediately without a manual nav.
      if ($currentDate) loadCoachFeedback($currentDate);
      loadUnreadFeedback();
    }
  }

  // Day-rollover guard. If the calendar day has changed since the user
  // last interacted (overnight backgrounded session, app left open past
  // midnight, etc.) and they're viewing yesterday's today-row, snap them
  // to the new today. Skip if they've manually navigated away to a
  // historical date — only auto-roll when they were already on "today".
  let _knownToday = null;
  function _maybeRollDay() {
    const today = localDateStr();
    if (_knownToday && _knownToday !== today && $currentDate === _knownToday) {
      loadWorkout(today).then(() => {
        notes = $todayLog?.notes || '';
        loadCoachFeedback(today);
      });
    }
    _knownToday = today;
  }
  // Tick every 60s while the app is foregrounded so a long-running open
  // diary catches the day rollover (00:00) without needing a foreground
  // event. Cheap — just a date-string compare.
  let _dayTickHandle = null;
  function _startDayTick() {
    if (_dayTickHandle != null) return;
    _knownToday = localDateStr();
    _dayTickHandle = setInterval(_maybeRollDay, 60000);
  }
  function _stopDayTick() {
    if (_dayTickHandle != null) clearInterval(_dayTickHandle);
    _dayTickHandle = null;
  }

  function prevDay() {
    // Parse as local noon to avoid UTC/local timezone drift
    const d = new Date($currentDate + 'T12:00:00');
    d.setDate(d.getDate() - 1);
    const ds = localDateStr(d);
    loadWorkout(ds).then(() => { notes = $todayLog?.notes || ''; loadCoachFeedback(ds); loadSetMedia(ds); });
  }
  function nextDay() {
    const d = new Date($currentDate + 'T12:00:00');
    d.setDate(d.getDate() + 1);
    const ds = localDateStr(d);
    loadWorkout(ds).then(() => { notes = $todayLog?.notes || ''; loadCoachFeedback(ds); loadSetMedia(ds); });
  }
  function goToday() {
    if (!isToday) {
      const ds = localDateStr();
      loadWorkout(ds).then(() => { notes = $todayLog?.notes || ''; loadCoachFeedback(ds); loadSetMedia(ds); });
    }
  }

  // Shared by the This Week strip and the Recent list below (issue: both
  // jumped the header to the clicked date via a bare currentDate.set()
  // without actually loading that date's workout — the date label and
  // week-strip selection updated, but the session panel kept showing
  // whatever was previously loaded, since only loadWorkout() fetches
  // and populates todayLog. Same fetch+notes+feedback sequence prevDay/
  // nextDay/goToday already use above.
  function goToDiaryDate(ds) {
    loadWorkout(ds).then(() => { notes = $todayLog?.notes || ''; loadCoachFeedback(ds); loadSetMedia(ds); });
  }

  $: isToday = $currentDate === localDateStr();
  $: isFuture = $currentDate > localDateStr();

  $: formatDateHeader = (dateStr) => {
    const d = new Date(dateStr + 'T12:00:00');
    const today = new Date(); today.setHours(12,0,0,0);
    const diff = Math.round((d - today) / 86400000);
    if (diff === 0) return $_('progress.date_today');
    if (diff === -1) return $_('training.yesterday');
    if (diff === 1) return $_('training.tomorrow');
    return d.toLocaleDateString($locale === 'en' ? 'en-US' : dateLocale($locale), { weekday: 'short', month: 'short', day: 'numeric' });
  };

  // ── Workout Actions ───────────────────────────────────────────────
  async function handleWorkoutAction(e) {
    const action = e.detail?.value;
    if (action === 'replace') {
      // No confirm here anymore — this only opens the template picker sheet,
      // it doesn't touch $todayLog. The real guard is inside loadTemplate()
      // itself, which fires reliably regardless of how the user got there
      // (this menu, a direct picker tap, "load most recent", etc.) instead
      // of only covering this one entry path.
      openLoadWorkout();
    } else if (action === 'clear') {
      // `completed` goes too: the row outlives the clear, and a finished
      // flag left on an empty row keeps counting as a trained day.
      await saveWorkout($currentDate, { ...($todayLog || {}), name: '', template_id: null, program_id: null, exercises: [], notes: '', completed: false });
      notes = '';
      loadWorkoutDates();
      showSuccess($_('diary.toast.workout_cleared'));
    } else if (action === 'copy_yesterday') {
      await copyFromYesterday();
    } else if (action === 'excuse') {
      openExcuseSheet();
    } else if (action === 'reset_timer') {
      // Zeroing the length is not undoable and sits one row from the rest of
      // this menu, so it asks first.
      if (!await confirmDialog({
        title: $_('diary.confirm.reset_timer_title'),
        message: $_('diary.confirm.reset_timer_msg'),
        confirmText: $_('diary.confirm.reset_timer_confirm'),
        dangerous: true,
      })) return;
      resetTimer();
      await saveWorkout($currentDate, { ...($todayLog || {}), duration_min: 0 });
      showSuccess($_('diary.toast.timer_reset'));
    } else if (action === 'delete') {
      if (!await confirmDialog({
        title: $_('diary.confirm.delete_workout_title'),
        message: $_('diary.confirm.delete_workout_msg'),
        confirmText: $_('diary.confirm.delete_workout_confirm'),
        dangerous: true,
      })) return;
      await deleteSession($currentDate, $currentSessionId);
      notes = '';
      loadWorkoutDates();
      showSuccess($_('diary.toast.workout_deleted'));
    }
  }

  async function copyFromYesterday() {
    const d = new Date($currentDate + 'T12:00:00');
    d.setDate(d.getDate() - 1);
    const yesterdayStr = localDateStr(d);
    // Temporarily load yesterday to grab exercises
    const currentDateBackup = $currentDate;
    // Come back to the workout that was open, not the date's first one
    // (issue #142): the copy is saved into whatever is loaded.
    const sessionBackup = $currentSessionId;
    try {
      await loadWorkout(yesterdayStr);
      const yesterdayExercises = ($todayLog?.exercises || []).map(ex => ({
        ...ex,
        sets: (ex.sets || []).map(s => ({ ...s, completed: false, reps: 0, weight: s.weight || 0 })),
      }));
      const yesterdayName = $todayLog?.name || '';
      // Reload current date
      await loadWorkout(currentDateBackup, { sessionId: sessionBackup });
      if (yesterdayExercises.length === 0) {
        showError($_('diary.errors.no_workout_yesterday'));
        return;
      }
      await saveWorkout(currentDateBackup, {
        ...($todayLog || {}),
        name: yesterdayName,
        exercises: withFreshIds(yesterdayExercises),
      });
      notes = $todayLog?.notes || '';
      showSuccess($_('diary.toast.copied_yesterday'));
    } catch (e) {
      await loadWorkout(currentDateBackup, { sessionId: sessionBackup });
      showError($_('diary.errors.copy_failed'));
    }
  }

  // ── Load Workout from Program ──────────────────────────────────────
  async function openLoadWorkout() {
    showLoadWorkout = true;
    loadingPrograms = true;
    try {
      programs = await LtApi.getPrograms();
      // Auto-expand the active program
      const active = programs.find(p => p.is_active);
      if (active) {
        selectedProgram = await LtApi.getProgram(active.id);
      }
    } catch(e) { showError(e.message); }
    loadingPrograms = false;
  }

  async function selectProgram(id) {
    try { selectedProgram = await LtApi.getProgram(id); }
    catch(e) { showError(e.message); }
  }

  // Repeat/regress the current plan week (issue #13). Pass null to clear the
  // manual pin and return to auto-advance. Re-fetches so current_week and the
  // week-aware prefill reflect the change immediately.
  async function setPlanWeek(week) {
    if (!selectedProgram) return;
    try {
      await LtApi.setProgramWeekCursor(selectedProgram.id, week);
      selectedProgram = await LtApi.getProgram(selectedProgram.id);
    } catch(e) { showError(e.message); }
  }

  // Advance the plan week. Past the final week a 'repeat' block loops back to
  // week 1 (the "step from Week 4 to Week 1" case); 'hold' can't advance past
  // the end so the button is disabled there.
  function advancePlanWeek() {
    const cur = selectedProgram.current_week || 1;
    const dur = selectedProgram.duration_weeks || 1;
    if (cur >= dur) {
      if (selectedProgram.on_complete === 'repeat') setPlanWeek(1);
    } else {
      setPlanWeek(cur + 1);
    }
  }

  async function loadTemplate(template, confirmMsgKey = 'diary.confirm.replace_template_msg') {
    // Loading a template replaces $todayLog's exercises wholesale — any
    // exercise from the currently-loaded workout that isn't in the new
    // template gets tombstoned (deleted) by the uuid-diff in
    // stores/workout.js's _mergeAndSave, with no way to undo it. This is
    // the one confirm choke-point every entry path (menu action, template
    // picker tap, template-info sheet, "load most recent", suggested/
    // prescribed workout) funnels through, so gating it here covers all
    // of them instead of each caller individually. Callers with a more
    // specific message (loadFromSuggested, loadFromPrescription) pass
    // confirmMsgKey instead of duplicating their own pre-check, which
    // would otherwise double-prompt now that this guard always runs.
    //
    // Issue #76: rather than only "replace or cancel", offer "start a
    // new session" too — today's already-logged workout stays completely
    // untouched, and the new template becomes an independent second
    // session. mode stays 'replace' (today's exact behavior) when there's
    // nothing to protect, so an empty day skips the picker entirely.
    // A forced mode (set by an entry point that already told the user
    // exactly what's about to happen — see openLoadWorkoutForNewSession)
    // skips the ask entirely rather than re-litigating a decision already
    // made one tap ago.
    let mode = 'replace';
    if (loadWorkoutForcedMode) {
      mode = loadWorkoutForcedMode;
      loadWorkoutForcedMode = null;
    } else if (($todayLog?.exercises?.length || 0) > 0) {
      mode = await _askReplaceOrNewSession(confirmMsgKey);
      if (!mode) return; // cancelled
    }
    showLoadWorkout = false;
    // Current plan week for a multi-week program — drives week-aware prefill.
    // Only meaningful when this template's program is the active one.
    const planWeek = selectedProgram?.is_active ? (selectedProgram?.current_week || null) : null;
    // The day's exercises with this week's sets, filled from last session if
    // enabled: the rule start_program_workout uses on the server too
    // (lib/planned-workout.js, issue #140). Last session's sets, warm-ups
    // included, fetched first for every exercise at once.
    let exs = template.exercises || [];
    // A starter program's exercises have names only (#171): linked to the
    // library's, they find last session and log with their ids.
    if (exs.some(ex => ex && ex.exercise_id == null && ex.exercise_name)) {
      try { exs = linkByName(exs, await LtApi.getExercises(), foldText); } catch { /* left by name */ }
    }
    const lastAll = await Promise.all(exs.map(ex => getLastSets(ex.exercise_id, { withWarmups: true })));
    const withWarmups = buildPlannedExercises(exs, {
      planWeek,
      lastSets: (ex, i) => lastAll[i],
      autoWarmups: $autoGenerateWarmups,
      weightUnit: $weightUnit,
    });

    // 'new_session' (issue #76) deliberately does NOT spread $todayLog —
    // a new session starts clean rather than inheriting the old
    // session's completed/duration_min/notes. 'replace' keeps today's
    // exact pre-#76 behavior (spread first so anything the template
    // doesn't set falls back to what was already there).
    const payload = {
      ...(mode === 'new_session' ? {} : ($todayLog || {})),
      name: template.name,
      template_id: template.id,
      program_id: selectedProgram?.id || null,
      // Stamp the plan week this session was performed in (issue #13) so the
      // diary can label it and it stays accurate after the athlete advances.
      program_week: planWeek,
      program_duration_weeks: planWeek ? (selectedProgram?.duration_weeks || null) : null,
      // New ids: see withFreshIds (issue #99).
      exercises: withFreshIds(withWarmups),
    };
    if (mode === 'new_session') {
      await startNewSession($currentDate, payload);
    } else {
      await saveWorkout($currentDate, payload);
    }
    notes = '';
    showSuccess($_('diary_extra.toast.loaded_named', { values: { name: template.name } }));
  }

  // ── Load from prescription ─────────────────────────────────────────
  async function loadFromPrescription() {
    const px = $todayPrescription;
    if (!px) return;
    let exs;
    if (px.template_exercises) {
      try { exs = JSON.parse(px.template_exercises); } catch { exs = []; }
    } else if (Array.isArray(px.exercises)) {
      exs = px.exercises;
    } else {
      showError($_('diary_extra.toast.no_exercises')); return;
    }
    // Reuse the template-load code path via a synthetic template object
    const syntheticProgram = selectedProgram;
    selectedProgram = { id: px.program_id || null };
    try {
      await loadTemplate({
        exercises: exs,
        name: px.template_name || px.name || $_('diary.prescription.prescribed_workout'),
        id: px.template_id || null,
      }, 'diary.confirm.replace_prescribed_msg');
    } finally {
      selectedProgram = syntheticProgram;
    }
  }

  // ── Recent workouts for quick-load ──────────────────────────────────
  let recentWorkouts = [];
  // A workout's exercises, whether the row carries them as a list (the server
  // and the phone both do) or as JSON text. These reads all assumed text, so
  // JSON.parse threw on every real row and the catch below left this list
  // empty: the Last Workout card and the rail's Recent Workouts never showed
  // for anyone (found while looking into #124).
  const exercisesOf = (w) => (typeof w?.exercises === 'string' ? JSON.parse(w.exercises || '[]') : (w?.exercises || []));
  async function loadRecentWorkouts() {
    try {
      const res = await fetch('/api/workout/recent?limit=3', { credentials: 'include' });
      if (res.ok) recentWorkouts = (await res.json()).filter(w => exercisesOf(w).length > 0);
    } catch {}
  }
  $: if (!loading && exercises.length === 0) loadRecentWorkouts();
  // Also load once on mount so the desktop right-rail's Recent
  // Workouts card has data even during an active session (the
  // empty-state trigger above doesn't fire when exercises exist).
  onMount(loadRecentWorkouts);

  // Rail measurement + viewport-width tracking. Kept in its own
  // onMount/onDestroy pair so the whole port stays self-contained.
  onMount(() => {
    _measureRail();
    requestAnimationFrame(() => requestAnimationFrame(_measureRail));
    try {
      _railResizeObs = new ResizeObserver(_measureRail);
      if (_diaryBodyEl) _railResizeObs.observe(_diaryBodyEl);
    } catch { /* ResizeObserver unavailable — one-shot measurement stands */ }
    const onResize = () => { _measureRail(); };
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('resize', onResize);
      try { _railResizeObs?.disconnect(); } catch { /* ignore */ }
    };
  });

  async function quickLoad(recent) {
    const exs = exercisesOf(recent);
    // Auto-fill from last session if enabled
    const filled = await Promise.all(exs.map(async ex => {
      const lastSets = await getLastSets(ex.exercise_id);
      // Keep the loaded workout's shape: its warm-ups come back as warm-ups,
      // and its working sets are filled from the last session's working sets
      // (issue #103; warm-ups used to come back as working sets).
      const recentWarmups = (ex.sets || []).filter(s => s?.warmup);
      const numSets = (ex.sets || []).filter(s => !s?.warmup).length || ex.target_sets || 3;
      const warmups = recentWarmups.map(s => ({
        weight: lastSets ? (s.weight || 0) : 0, reps: lastSets ? (setReps(s) || 0) : 0,
        completed: false, notes: '', warmup: true,
      }));
      let sets;
      if (lastSets) {
        sets = Array.from({ length: numSets }, (_, i) => {
          const src = lastSets[i] || lastSets[lastSets.length - 1] || {};
          const next = { weight: src.weight || 0, reps: setReps(src) || 0, completed: false, notes: '' };
          if (src.duration_sec) next.duration_sec = src.duration_sec;
          if (src.distance_m) next.distance_m = src.distance_m;
          if (src.calories) next.calories = src.calories;
          return next;
        });
      } else {
        sets = Array.from({ length: numSets }, () => ({ weight: 0, reps: 0, completed: false, notes: '' }));
      }
      sets = [...warmups, ...sets];
      // Regenerated sets would otherwise lose the only evidence an exercise
      // was timed (issue #89), or tracked by distance or calories (#119), so
      // carry it on the instance explicitly.
      // An explicit choice, reps included, stands; without one the sets say.
      const kind = ['reps', 'time', 'distance', 'calories'].includes(ex.set_type) ? ex.set_type
        : (ex.sets || []).map(s => setKind({}, s)).find(k => k !== 'reps');
      return kind && kind !== 'reps' ? { ...ex, set_type: kind, sets } : { ...ex, sets };
    }));
    await saveWorkout($currentDate, {
      ...($todayLog || {}),
      name: recent.name || '',
      template_id: recent.template_id || null,
      program_id: recent.program_id || null,
      exercises: withFreshIds(filled),
    });
    showSuccess($_('diary_extra.toast.loaded_workout', { values: { name: recent.name || $_('diary_extra.toast.workout_fallback') } }));
  }

  // ── Exercise management ────────────────────────────────────────────
  async function getLastSets(exerciseId, { withWarmups = false } = {}) {
    if (!$autoFillLastWeights || !exerciseId) return null;
    try {
      // The last session with completed working sets, as the Last Time row
      // uses, not just the newest entry (issue #103); warm-ups aren't copied.
      // Days before the one being logged only, as the row.
      const last = lastCompletedSession(await LtApi.getWorkoutHistory(exerciseId), { before: $currentDate });
      if (last) return withWarmups ? last.completed : last.working;
    } catch {}
    return null;
  }

  // The last session of an exercise whatever Auto-Fill says, for deciding
  // what it is tracked by (issue #119): up to and including the day open, so
  // an earlier workout today counts. null when it was never logged,
  // undefined when the history couldn't be read (startSetType then makes no
  // guess from the name).
  async function lastEntryForType(exerciseId) {
    if (!exerciseId) return null;
    try {
      return lastCompletedSession(await LtApi.getWorkoutHistory(exerciseId), { before: `${$currentDate}~` }) || null;
    } catch { return undefined; }
  }

  let pickerTargetSupersetId = null;
  let replacingIdx = null;

  let infoSheetOpen = false;
  let infoSheetExerciseId = null;
  let infoSheetExerciseName = null;
  let infoSheetIdx = -1;
  function openInfoSheet(idx) {
    const ex = exercises[idx];
    if (!ex) return;
    infoSheetIdx = idx;
    infoSheetExerciseId = ex.exercise_id || null;
    infoSheetExerciseName = ex.exercise_id ? null : (ex.exercise_name || null);
    infoSheetOpen = true;
  }
  function handleInfoReplace() {
    if (infoSheetIdx < 0) return;
    replacingIdx = infoSheetIdx;
    showPicker = true;
  }

  async function addExercise(ex) {
    // Replace mode (identity swap) and add-to-existing-superset mode both
    // close the picker because each resolves a specific user intent.
    // The plain "add to today" flow keeps the picker open so the user can
    // chain multiple adds without having to reopen + re-apply filters.
    if (replacingIdx != null || pickerTargetSupersetId != null) {
      showPicker = false;
    }

    // Replace mode: swap the exercise's identity in-place, keep sets/reps/weight/notes
    if (replacingIdx != null) {
      const idx = replacingIdx;
      replacingIdx = null;
      const updated = [...exercises];
      updated[idx] = {
        ...updated[idx],
        exercise_id: ex.id,
        exercise_name: ex.name,
      };
      await saveWorkout($currentDate, { ...($todayLog || {}), exercises: updated });
      showSuccess($_('diary_extra.toast.replaced_with', { values: { name: ex.name } }));
      return;
    }

    // Adding one exercise repeats last session as it was, warm-ups included
    // and still marked as warm-ups (they used to come back as working sets,
    // counting toward volume and PRs). Targets come from the working sets.
    const lastSets = await getLastSets(ex.id, { withWarmups: true });
    let sets, targetSets, targetReps, targetWeight;

    if (lastSets) {
      sets = lastSets.map(s => {
        const next = { reps: setReps(s) || 0, weight: s.weight || 0, completed: false };
        if (s.duration_sec) next.duration_sec = s.duration_sec;
        if (s.distance_m) next.distance_m = s.distance_m;
        if (s.calories) next.calories = s.calories;
        if (s.warmup) next.warmup = true;
        return next;
      });
      const working = lastSets.filter(s => !s.warmup);
      targetSets = working.length;
      targetReps = String(setReps(working[0]) || 10);
      targetWeight = String(working[0]?.weight || '');
    } else {
      sets = [{ reps: 0, weight: 0, completed: false }];
      targetSets = 3;
      targetReps = '10';
      targetWeight = '';
    }

    // Pre-fill load_type from the user's saved preference for this
    // exercise (set via the chip's "Remember for this exercise" toggle).
    // Falls back to bilateral when no preference exists.
    const savedLoadType = ex.id != null && $exerciseLoadTypes
      ? $exerciseLoadTypes[ex.id] : null;
    // Reps, time (issue #89), distance or calories (issue #119): the last
    // session's own data decides first, then the library default, then the
    // user's remembered choice, then the name. Stamped onto the instance so
    // every later reader (volume, stats, CSV, the API) sees it without
    // needing the library row or this device's preferences. The last
    // session is read here even with Auto-Fill off, so an exercise already
    // logged with reps never starts as distance because of its name.
    const lastEntry = await lastEntryForType(ex.id);
    const remembered = ex.id != null ? $exerciseSetTypes?.[ex.id] : null;
    const startType = startSetType(lastEntry === undefined ? undefined : (lastEntry?.completed || null),
      ex.set_type, remembered, ex.name, lastEntry?.set_type);
    const startTimed = startType !== 'reps';
    const distanceUnit = startType === 'distance'
      ? distanceUnitOf({ exercise_id: ex.id, exercise_name: ex.name }, $weightUnit === 'lbs', $exerciseDistanceUnits)
      : null;
    if (startTimed) targetReps = '';
    // Only the amount of the kind it starts as is carried over: a distance
    // left on a set flipped back to reps last time must not turn this one.
    const keep = { time: 'duration_sec', distance: 'distance_m', calories: 'calories' }[startType];
    sets = sets.map(st => {
      const out = { ...st };
      for (const f of ['duration_sec', 'distance_m', 'calories']) if (f !== keep) delete out[f];
      return out;
    });
    const newExercise = {
      exercise_id: ex.id,
      exercise_name: ex.name,
      target_sets: targetSets,
      target_reps: targetReps,
      target_weight: targetWeight,
      notes: '',
      sets,
      ...(savedLoadType && savedLoadType !== 'bilateral' ? { load_type: savedLoadType } : {}),
      ...(startTimed ? { set_type: startType } : {}),
      ...(distanceUnit ? { distance_unit: distanceUnit } : {}),
    };

    let updated;
    if (pickerTargetSupersetId) {
      // Insert after the last exercise in the superset, with the same supersetId
      newExercise.superset_id = pickerTargetSupersetId;
      let insertAt = exercises.length;
      for (let i = exercises.length - 1; i >= 0; i--) {
        if (exercises[i].superset_id === pickerTargetSupersetId) { insertAt = i + 1; break; }
      }
      updated = [...exercises.slice(0, insertAt), newExercise, ...exercises.slice(insertAt)];
      pickerTargetSupersetId = null;
    } else {
      updated = [...exercises, newExercise];
    }
    await saveWorkout($currentDate, { ...($todayLog || {}), exercises: updated });
  }

  function openSupersetPicker(supersetId) {
    pickerTargetSupersetId = supersetId;
    showPicker = true;
  }

  // Rest-timer gating: fire when the just-completed set closes a "round".
  // - Standalone exercise: always fires.
  // - Superset: only when every exercise in the group now has the SAME number
  //   of completed sets (i.e., the round is closed). Partial rounds stay quiet.
  function _shouldStartRest(idx, newEx) {
    const ssId = newEx.superset_id;
    if (ssId == null || !(newEx.superset_size > 1)) return true;
    const group = exercises.map((e, i) => i === idx ? newEx : e)
                           .filter(e => e.superset_id === ssId);
    if (group.length < 2) return true;

    // Number-aware round gate (asymmetric supersets — addon sets, drop sets,
    // partial pairings). Each set carries an optional `number` override; if
    // unset, the number defaults to its index+1 (working-set position only,
    // warm-ups ignored). Round N is "done" when every exercise that has a
    // working set numbered N has it marked complete.
    //
    // What round did we just finish? The numbered position of the set the
    // user just toggled — the highest completed working set in newEx.
    const newSetsNumbered = _numberedWorkingSets(newEx);
    if (!newSetsNumbered.length) return false;
    const justCompleted = [...newSetsNumbered].reverse().find(s => s.completed);
    if (!justCompleted) return false;
    const round = justCompleted.number;

    // Round N is done when every exercise in the group that HAS a set
    // numbered N has that set completed. Exercises without a set numbered N
    // (the addon pattern — they only participate in some rounds) are skipped.
    return group.every(e => {
      const inRound = _numberedWorkingSets(e).filter(s => s.number === round);
      return inRound.length === 0 || inRound.every(s => s.completed);
    });
  }

  function _numberedWorkingSets(ex) {
    let auto = 0;
    return (ex.sets || []).filter(s => !s.warmup).map(s => {
      auto += 1;
      return { ...s, number: s.number != null ? s.number : auto };
    });
  }

  async function updateExercise(idx, ex) {
    const old = exercises[idx];
    let setJustCompleted = false;
    let prCheck = null;

    if (old && ex.sets && old.sets) {
      // Only WORKING sets trigger post-set logic (rest timer, PR check,
      // celebration). Warm-ups completing is noise — no rest, no PR.
      const oldCompleted = old.sets.filter(s => s.completed && !s.warmup).length;
      const newCompleted = ex.sets.filter(s => s.completed && !s.warmup).length;
      if (newCompleted > oldCompleted) {
        setJustCompleted = true;

        // Rest timer — supersets only rest after the whole round finishes
        // (i.e., every exercise in the group has one more completed set).
        // Between A1 → A2 in the same round, we stay silent.
        if ($restTimerEnabled && $restAutoStart && _shouldStartRest(idx, ex)) {
          // "Next up" after rest:
          //   - Standalone exercise: same exercise (next set of it)
          //   - Superset: the FIRST exercise in the group (start of round N+1)
          //     not the last one completed. "Finished A2, next up is A1 again."
          const updatedExercises = exercises.map((e, i) => i === idx ? ex : e);
          let nextEx = ex;
          if (ex.superset_id != null && ex.superset_size > 1) {
            const firstInGroup = updatedExercises.find(e => e.superset_id === ex.superset_id);
            if (firstInGroup) nextEx = firstInGroup;
          }
          // The set itself, for the rest bar and the rest notification: the
          // same lift's next set, the next round of a superset, or, once this
          // one is done, the next lift in the session (rest-next.js).
          const next = nextUp(updatedExercises, idx);
          const restDay = $currentDate;
          const rest = startRestTimer({
            exerciseId:   nextEx.exercise_id || null,
            // Nothing left to lift: no name, rather than the lift just
            // finished.
            exerciseName: next ? next.name || '' : '',
            // A plan's own rest (issue #13), then this exercise's, then the default.
            durationSec:  restLength(nextEx, $restPerExercise, $restDuration),
            date:         restDay,
            next,
          });
          // What you did on that set last time, by the Diary's own rule
          // (lastCompletedSession), once the history is in.
          if (rest && next && !next.warmup && !next.noSets && next.exerciseId) {
            LtApi.getWorkoutHistory(next.exerciseId)
              .then(history => noteRestLastTime(rest.startedAt, lastTimeFor(history, {
                before: restDay, number: next.number, timed: next.timed, t: $_,
              })))
              .catch(() => {});
          }
        }

        // PR check, once the set is saved: it awaits the history, and a
        // save built after that from the exercise as it was before put back
        // whatever arrived meanwhile (the watch ticking another set of it).
        prCheck = async () => {
          // The same rule as the badge (src/lib/pr-sets.js): a record against
          // the history and the sets before it today. Skipped when planning
          // ahead (future date).
          const setIdx = ex.sets.findIndex((s, i) => s.completed && (!old.sets[i] || !old.sets[i].completed));
          const justCompletedSet = setIdx >= 0 ? ex.sets[setIdx] : null;
          if (isFuture || !justCompletedSet || !ex.exercise_id) return;
          const kind = setKind(ex, justCompletedSet);
          const amountField = { time: 'duration_sec', distance: 'distance_m', calories: 'calories' }[kind];
          if (amountField ? !(!justCompletedSet.warmup && Number(justCompletedSet[amountField]) > 0)
                          : !(justCompletedSet.weight > 0)) return;
          try {
            const history = await LtApi.getWorkoutHistory(ex.exercise_id);
            const inWorkout = [...exercises];
            inWorkout[idx] = ex;
            const win = celebrationFor({
              exercises: inWorkout, exIdx: idx, setIdx, history, date: $currentDate,
              earlier: earlierToday,
            });
            if (win === 'hold') {
              celebrateHoldPR(ex.exercise_name, Number(justCompletedSet.duration_sec), justCompletedSet.weight || 0, $weightUnit);
            } else if (win === 'distance' || win === 'calories') {
              const label = fmtSetAmount(win, justCompletedSet, distanceUnitOf(ex, $weightUnit === 'lbs', $exerciseDistanceUnits));
              celebrateAmountPR(ex.exercise_name, win, Number(justCompletedSet[amountField]), label, justCompletedSet.weight || 0, $weightUnit);
            } else if (win) {
              celebratePR(ex.exercise_name, justCompletedSet.weight, $weightUnit, setReps(justCompletedSet), win);
            }
          } catch {}
        };
      }
    }

    const updated = [...exercises];
    updated[idx] = ex;
    const day = $currentDate;
    const saving = saveWorkout($currentDate, { ...($todayLog || {}), exercises: updated });
    if (prCheck) await prCheck();
    const saved = await saving;

    // Workout completion check — skip when planning ahead, or when the user
    // ends workouts themselves (Settings > Workout > Finish Workout Automatically)
    if (setJustCompleted && !isFuture && $autoFinishWorkout) {
      const allDone = (list) => list.length > 0 && list.every(e =>
        (e.sets || []).length > 0 && (e.sets || []).every(s => s.completed)
      );
      // As it is now too: a set may have been unticked, or another workout
      // opened, while this was saving.
      const stillOpen = $currentDate === day && ($todayLog?.id == null || $todayLog.id === saved?.id);
      if (stillOpen && allDone(updated) && allDone($todayLog?.exercises || [])) {
        await finishWorkout({ auto: true });
      }
    }
  }

  /** Explicit end-of-session: pause timer, record duration, mark completed,
   *  celebrate, show summary. Also used by the auto-complete path. */
  async function finishWorkout({ auto = false } = {}) {
    if (isFuture) return;
    // A paired watch can have started, paused or stopped this session's
    // timer while the phone sat open on this screen. Take its word before
    // writing the length down, or a phone that kept counting would overwrite
    // a length the watch has already saved.
    if (isNative) {
      try {
        const { syncWorkoutTimer } = await import('../lib/wear-pairing.js');
        await syncWorkoutTimer();
      } catch { /* no watch */ }
    }
    // Re-opening an already-completed workout (manual tap on "View
    // workout summary", or an auto-fire after toggling a set off+on on
    // a prior session) must NOT re-run the celebrate / save / timer
    // reset path. The daily dedup in celebrateWorkoutComplete resets
    // at midnight, so without this guard, viewing yesterday's summary
    // today would fire a fresh local + push notification. resetTimer()
    // would also nuke today's running timer if viewing a past day.
    const wasAlreadyCompleted = !!$todayLog?.completed;
    if (wasAlreadyCompleted) {
      if (!auto) showSummary = true;
      // Its timer started again to carry on: the time added counts.
      // (Less than was saved is a timer started from zero, for something else.)
      const total = Math.round($timerMs / 60000 * 10) / 10;
      const day = $currentDate;
      if ($timerState?.date === day && total > ($todayLog.duration_min || 0)
          && ($todaySessions.length < 2 || $timerState.workoutId === $todayLog.id)) {
        await handleSummaryDurationChange(total);
        // Kept when that save fails, so the time isn't lost.
        if ($timerState?.date === day) resetTimer();
      }
      return;
    }
    // Pause timer + persist elapsed
    let finalDuration = $todayLog?.duration_min || 0;
    const finishedDate = $currentDate;
    if ($timerState && $timerState.date === finishedDate) {
      if (!$timerState.paused) pauseTimer();
      finalDuration = Math.round($timerMs / 60000 * 10) / 10;
    }
    const saved = await saveWorkout(finishedDate, {
      ...($todayLog || {}),
      duration_min: finalDuration,
      completed: 1,
    });
    // This workout's timer goes, so its pill doesn't offer a misleading
    // "Resume"; one running for another day stays (#175). By date, not by
    // object: the watch can hand back this timer while the save is out.
    if ($timerState?.date === finishedDate) resetTimer();
    // Kill any rest still counting down.
    stopRest();
    // Not when the server says it was finished already: the watch finished
    // it while this Diary showed an older copy, and the server has said it
    // and sent the calories (server/lib/watch-finish.js).
    const finishedHere = saveMadeTheFinish(saved) !== false;
    if (finishedHere) celebrateWorkoutComplete(workoutName);
    // Push the completed workout's estimated calories to NutriTrace if the
    // user has federation set up + calorie estimation on. Fire-and-forget
    // — failures show a soft toast but don't block the summary. The
    // external_id is the natural per-user-per-date key (LT has UNIQUE
    // (user_id, date) on workout_log, so one workout per day), which lets
    // NT idempotently update when the user amends a workout afterwards.
    if (finishedHere && $ntFederationEnabled && $caloriesBurnedEnabled) {
      _pushWorkoutToNutriTrace({ finalDuration }).catch(() => {});
    }
    if (auto) {
      if ($showCompletionSummary) showSummary = true;
    } else {
      // Manual finish always shows the summary so the user gets closure
      showSummary = true;
    }
  }

  // User edited the duration on the WorkoutSummary card after-the-fact.
  // Persist the new value, and if federation is enabled, re-push to
  // NutriTrace — the external_id is deterministic per (user, date) so
  // the previous row gets updated in place rather than duplicated.
  async function handleSummaryDurationChange(newMin) {
    if (!$todayLog || !Number.isFinite(newMin) || newMin <= 0) return;
    const updated = { ...$todayLog, duration_min: newMin };
    await saveWorkout($currentDate, updated);
    if ($ntFederationEnabled && $caloriesBurnedEnabled) {
      _pushWorkoutToNutriTrace({ finalDuration: newMin }).catch(() => {});
    }
  }

  async function _pushWorkoutToNutriTrace({ finalDuration }) {
    const dob = $currentUser?.birthday || null;
    const sex = $currentUser?.gender || null;
    const age = ageFromDob(dob);
    const kcal = estimateWorkoutCalories(
      { ...($todayLog || {}), exercises, duration_min: finalDuration },
      { weight_kg: $currentWeightKg, height_cm: $heightCm, age, sex },
    );
    if (!Number.isFinite(kcal) || kcal <= 0) return;
    try {
      const res = await fetch('/api/nt/log-workout', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          date: $currentDate,
          name: workoutName,
          duration_min: finalDuration,
          calories_burned: kcal,
          external_id: `lt:workout:${$currentDate}`,
        }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        showError(body?.error || $_('diary_extra.toast.nt_sync_failed', { values: { status: res.status } }));
      }
    } catch (e) {
      showError($_('diary_extra.toast.cant_reach_nt', { values: { error: e?.message || $_('diary_extra.toast.network_error') } }));
    }
  }

  async function removeExercise(idx) {
    if ($confirmExerciseRemoval) {
      const name = exercises[idx]?.exercise_name || $_('diary.confirm.this_exercise');
      if (!await confirmDialog({
        title: $_('diary.confirm.remove_exercise_title'),
        message: $_('diary.confirm.remove_exercise_msg', { values: { name } }),
        confirmText: $_('diary.confirm.remove_confirm'),
        dangerous: true,
      })) return;
    }
    const updated = exercises.filter((_, i) => i !== idx);
    await saveWorkout($currentDate, { ...($todayLog || {}), exercises: updated });
  }

  /** Move whatever block this exercise belongs to past the next block.
   *  Block level, exactly like drag-to-reorder (onGroupDrop): a superset
   *  travels as a unit, and an exercise moving past one steps over the
   *  whole thing. It used to swap with the single neighbouring entry in
   *  the flat list, which for an exercise below a superset meant swapping
   *  with that superset's LAST member, pulling it out of the group and
   *  leaving it stranded below, since a group is a consecutive run of the
   *  same superset_id. */
  async function moveExercise(idx, dir) {
    const groups = [...supersetGroups];
    const from = groups.findIndex(g => idx >= g.startIdx && idx < g.startIdx + g.exercises.length);
    if (from < 0) return;
    const to = from + dir;
    if (to < 0 || to >= groups.length) return;
    const [moved] = groups.splice(from, 1);
    groups.splice(to, 0, moved);
    await saveWorkout($currentDate, { ...($todayLog || {}), exercises: groups.flatMap(g => g.exercises) });
  }

  async function moveWithinSuperset({ supersetId, fromIdx, toIdx }) {
    const groupIdxs = [];
    exercises.forEach((ex, i) => { if (ex.superset_id === supersetId) groupIdxs.push(i); });
    if (toIdx < 0 || toIdx >= groupIdxs.length) return;
    const updated = [...exercises];
    const a = groupIdxs[fromIdx], b = groupIdxs[toIdx];
    [updated[a], updated[b]] = [updated[b], updated[a]];
    await saveWorkout($currentDate, { ...($todayLog || {}), exercises: updated });
  }

  // ── Drag-to-reorder (group level — supersets move as a unit) ─────────
  let draggedGroupIdx = -1;
  let dragOverIdx = -1;

  // ── Draggable + FAB ───────────────────────────────────────────────────────
  // Users can drag it anywhere on screen so it doesn't collide with other
  // floating elements (Trace FAB, rest timer, workout-mode pill, etc.).
  // Position persists to localStorage, re-clamped to viewport on resize.
  let addFabPos = (() => {
    try {
      const pos = JSON.parse(localStorage.getItem('lt:addFabPos') || 'null');
      if (!pos) return null;
      pos.x = Math.max(8, Math.min(window.innerWidth  - 64, pos.x));
      pos.y = Math.max(8, Math.min(window.innerHeight - 64, pos.y));
      return pos;
    } catch { return null; }
  })();
  function _clampAddFab() {
    if (!addFabPos) return;
    addFabPos = {
      x: Math.max(8, Math.min(window.innerWidth  - 64, addFabPos.x)),
      y: Math.max(8, Math.min(window.innerHeight - 64, addFabPos.y)),
    };
  }
  if (typeof window !== 'undefined') window.addEventListener('resize', _clampAddFab);
  let addFabHasDragged = false;

  $: addFabStyle = addFabPos
    ? `left:${addFabPos.x}px; top:${addFabPos.y}px; right:auto; bottom:auto;`
    : '';

  function startAddFabDrag(e) {
    addFabHasDragged = false;
    const startX = e.clientX;
    const startY = e.clientY;
    const baseX = addFabPos ? addFabPos.x : window.innerWidth  - 72;
    const baseY = addFabPos ? addFabPos.y : window.innerHeight - (56 + 56 + 32); // rough default
    function move(ev) {
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;
      if (!addFabHasDragged && (Math.abs(dx) > 6 || Math.abs(dy) > 6)) addFabHasDragged = true;
      if (!addFabHasDragged) return;
      addFabPos = {
        x: Math.max(8, Math.min(window.innerWidth  - 64, baseX + dx)),
        y: Math.max(8, Math.min(window.innerHeight - 64, baseY + dy)),
      };
    }
    function up() {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      if (addFabHasDragged) localStorage.setItem('lt:addFabPos', JSON.stringify(addFabPos));
    }
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  }
  // Issue #76: the ⋮ menu's "Replace Workout" was the only discoverable
  // path to loading another workout once today's already has exercises
  // — easy to miss. Offering it here too, right next to "Add Exercise"
  // (the button people already reach for), makes "start a new session"
  // discoverable from the same tap they're already making.
  let showAddMenu = false;
  $: addMenuActions = [
    { label: $_('diary_extra.add_exercise_action'), icon: 'fitness_center', value: 'exercise' },
    { label: $_('diary.actions.add_session'), icon: 'playlist_add', value: 'workout' },
  ];
  function handleAddFabClick() {
    if (addFabHasDragged) return;   // suppress click after drag
    showAddMenu = true;
  }
  function handleAddMenuChoice(e) {
    showAddMenu = false;
    if (e.detail?.value === 'exercise') showPicker = true;
    else if (e.detail?.value === 'workout') openLoadWorkoutForNewSession();
  }

  // ── Edge-scroll during drag ──────────────────────────────────────────────
  // When a drag is in progress and the pointer gets within EDGE_ZONE of
  // the viewport's top/bottom edge, auto-scroll the page in that direction.
  // Speed ramps up the deeper the pointer is into the edge zone.
  //
  // We listen at the DOCUMENT level (not on each drop target) so the
  // scroll kicks in even when the pointer is over page chrome, empty
  // whitespace, or anywhere else with no group div underneath — which
  // was the "it barely works" bug before.
  let _dragScrollRaf = null;
  let _dragScrollVelocity = 0;
  const EDGE_ZONE = 110;    // px from edge where auto-scroll kicks in
  const MAX_SPEED = 26;     // px per frame at max (≈1560 px/s on 60Hz)

  function _dragScrollTick() {
    if (_dragScrollVelocity === 0) { _dragScrollRaf = null; return; }
    // behavior: 'instant' bypasses the global `html { scroll-behavior: smooth }`
    // — otherwise each 26px call gets animated over ~300ms and stacked calls
    // crawl at snails pace on mobile.
    window.scrollBy({ top: _dragScrollVelocity, left: 0, behavior: 'instant' });
    _dragScrollRaf = requestAnimationFrame(_dragScrollTick);
  }
  function _updateDragScroll(clientY) {
    const vh = window.innerHeight;
    let v = 0;
    if (clientY < EDGE_ZONE) {
      const depth = Math.max(0, Math.min(1, 1 - clientY / EDGE_ZONE));
      v = -Math.ceil(depth * MAX_SPEED);
    } else if (clientY > vh - EDGE_ZONE) {
      const depth = Math.max(0, Math.min(1, 1 - (vh - clientY) / EDGE_ZONE));
      v = Math.ceil(depth * MAX_SPEED);
    }
    _dragScrollVelocity = v;
    if (v !== 0 && _dragScrollRaf == null) _dragScrollRaf = requestAnimationFrame(_dragScrollTick);
  }
  function _stopDragScroll() {
    _dragScrollVelocity = 0;
    if (_dragScrollRaf) { cancelAnimationFrame(_dragScrollRaf); _dragScrollRaf = null; }
  }

  // Document-level drag listeners. Attached on dragstart, removed on
  // dragend. They handle the edge-scroll independently of whichever
  // element the pointer is over.
  function _onDocDrag(e) {
    // Some browsers report clientY = 0 on the final drag/dragend event —
    // ignore those to avoid a bogus scroll up.
    if (e.clientY === 0 && e.clientX === 0) return;
    _updateDragScroll(e.clientY);
  }

  function onGroupDragStart(e, gIdx) {
    draggedGroupIdx = gIdx;
    try { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', String(gIdx)); } catch {}
    document.addEventListener('drag',     _onDocDrag);
    document.addEventListener('dragover', _onDocDrag);
  }
  function onGroupDragOver(e, gIdx) {
    if (draggedGroupIdx < 0 || draggedGroupIdx === gIdx) return;
    e.preventDefault();
    try { e.dataTransfer.dropEffect = 'move'; } catch {}
    dragOverIdx = gIdx;
  }
  function onGroupDragEnd() {
    draggedGroupIdx = -1; dragOverIdx = -1;
    _stopDragScroll();
    document.removeEventListener('drag',     _onDocDrag);
    document.removeEventListener('dragover', _onDocDrag);
  }
  async function onGroupDrop(e, gIdx) {
    e.preventDefault();
    _stopDragScroll();
    document.removeEventListener('drag',     _onDocDrag);
    document.removeEventListener('dragover', _onDocDrag);
    const from = draggedGroupIdx;
    draggedGroupIdx = -1; dragOverIdx = -1;
    if (from < 0 || from === gIdx) return;
    const groups = [...supersetGroups];
    const [moved] = groups.splice(from, 1);
    groups.splice(gIdx, 0, moved);
    const flat = groups.flatMap(g => g.exercises);
    await saveWorkout($currentDate, { ...($todayLog || {}), exercises: flat });
  }

  async function removeSuperset(supersetId) {
    if ($confirmExerciseRemoval) {
      const names = exercises
        .filter(ex => String(ex.superset_id) === String(supersetId))
        .map(ex => ex.exercise_name)
        .filter(Boolean);
      const list = names.length ? names.join(', ') : $_('diary.confirm.all_in_superset');
      if (!await confirmDialog({
        title: $_('diary.confirm.remove_superset_title'),
        message: $_('diary.confirm.remove_superset_msg', { values: { list } }),
        confirmText: $_('diary.confirm.remove_confirm'),
        dangerous: true,
      })) return;
    }
    const updated = exercises.filter(ex => String(ex.superset_id) !== String(supersetId));
    await saveWorkout($currentDate, { ...($todayLog || {}), exercises: updated });
    showSuccess($_('diary.toast.superset_removed'));
  }

  // ── Superset management ─────────────────────────────────────────────
  $: existingSupersets = (() => {
    const map = new Map();
    for (const ex of exercises) {
      if (ex.superset_id != null && ex.superset_size > 1) {
        if (!map.has(ex.superset_id)) map.set(ex.superset_id, []);
        map.get(ex.superset_id).push(ex.exercise_name);
      }
    }
    return [...map.entries()].map(([id, names]) => ({ id, names }));
  })();

  function newSsId() {
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  }

  function _recalcSuperset(arr, ssId) {
    const members = arr.filter(e => e.superset_id === ssId);
    if (members.length < 2) {
      for (const m of members) {
        m.superset_id = undefined;
        m.superset_size = undefined;
        m.superset_position = undefined;
      }
    } else {
      for (let i = 0; i < members.length; i++) {
        members[i].superset_size = members.length;
        members[i].superset_position = i;
      }
    }
    return arr;
  }

  async function createSupersetFrom(indices) {
    if (indices.length < 2) return;
    const ssId = newSsId();
    const arr = [...exercises];
    const sorted = [...indices].sort((a, b) => b - a);
    const extracted = sorted.map(i => arr.splice(i, 1)[0]);
    extracted.reverse();
    for (let i = 0; i < extracted.length; i++) {
      extracted[i].superset_id = ssId;
      extracted[i].superset_size = extracted.length;
      extracted[i].superset_position = i;
    }
    const insertAt = Math.min(...indices.map(i => Math.min(i, arr.length)));
    arr.splice(insertAt, 0, ...extracted);
    await saveWorkout($currentDate, { ...($todayLog || {}), exercises: arr });
    showSuccess($_('diary.toast.superset_created'));
  }

  async function joinSuperset(idx, targetSsId) {
    const arr = [...exercises];
    const ex = arr.splice(idx, 1)[0];
    let insertAt = -1;
    for (let i = arr.length - 1; i >= 0; i--) {
      if (arr[i].superset_id === targetSsId) { insertAt = i + 1; break; }
    }
    if (insertAt < 0) insertAt = arr.length;
    ex.superset_id = targetSsId;
    arr.splice(insertAt, 0, ex);
    _recalcSuperset(arr, targetSsId);
    await saveWorkout($currentDate, { ...($todayLog || {}), exercises: arr });
    showSuccess($_('diary.toast.added_to_superset'));
  }

  async function leaveSuperset(idx) {
    const arr = [...exercises];
    const ssId = arr[idx].superset_id;
    const leaving = { ...arr[idx], superset_id: undefined, superset_size: undefined, superset_position: undefined };
    arr.splice(idx, 1);
    // A superset is rendered from a run of consecutive members (supersetGroups
    // above), so an exercise leaving one from the middle has to move out of the
    // block's span: left where it was it splits that run, and the members left
    // behind stop being drawn as a superset even though the workout still says
    // they are one. Only moves when it would actually split the group, so
    // leaving from either end keeps its place. joinSuperset does the mirror of
    // this when an exercise comes in.
    const remaining = [];
    if (ssId) arr.forEach((e, i) => { if (e.superset_id === ssId) remaining.push(i); });
    const splitsGroup = remaining.some(i => i < idx) && remaining.some(i => i >= idx);
    arr.splice(splitsGroup ? remaining[remaining.length - 1] + 1 : idx, 0, leaving);
    if (ssId) _recalcSuperset(arr, ssId);
    await saveWorkout($currentDate, { ...($todayLog || {}), exercises: arr });
    showSuccess($_('diary.toast.removed_from_superset'));
  }

  // ── Exercise action sheet ───────────────────────────────────────────
  let exActionsOpen = false;
  let exActionsList = [];
  let exActionsIdx = -1;
  let exActionsTitle = '';

  // Superset picker sheets
  let joinPickerOpen = false;
  let newSsPickerOpen = false;
  let newSsPicks = [];

  function openExMenu(idx) {
    const ex = exercises[idx];
    if (!ex) return;
    const inSs = ex.superset_id != null && ex.superset_size > 1;
    exActionsIdx = idx;
    exActionsTitle = ex.exercise_name;
    const actions = [];
    actions.push({ label: $_('set_video.film_set'), icon: 'videocam', value: 'film' });
    actions.push({ label: $_('training.replace_exercise'), icon: 'swap_horiz', value: 'replace' });
    if (inSs) {
      actions.push({ label: $_('training.remove_from_superset'), icon: 'link_off', value: 'leave_ss' });
    } else {
      if (existingSupersets.length > 0) {
        actions.push({ label: $_('training.join_superset'), icon: 'link', value: 'join_ss' });
      }
      if (exercises.length >= 2) {
        actions.push({ label: $_('training.new_superset'), icon: 'add_link', value: 'new_ss' });
      }
    }
    // A program that sets this exercise's rest decides it, so there is
    // nothing to choose here then, nor when no rest starts by itself.
    const rests = restOwner(ex);
    if ($restTimerEnabled && $restAutoStart && $restAlert && rests.exercise_id != null && !(Number(rests.rest_sec) > 0)) {
      const time = _restLabel(restLength(rests, $restPerExercise, $restDuration));
      actions.push({ label: $_('training.rest_time_now', { values: { time } }), icon: 'timer', value: 'rest_time' });
    }
    exActionsList = actions;
    exActionsOpen = true;
  }

  // Rest Time: how long to rest for this exercise, every time you do it. In a
  // superset the rest is between rounds and goes by the exercise that starts
  // one, so that is the one it is kept for.
  let restSheetOpen = false;
  let restSheetEx = null;
  function restOwner(ex) {
    return ex.superset_id != null && ex.superset_size > 1
      ? exercises.find(e => e.superset_id === ex.superset_id) || ex : ex;
  }
  $: _restLabel = (sec) => restLengthLabel(sec, (s) => $_('settings_workout.rest.duration_seconds', { values: { s } }));
  $: restSheetOwn = ownRest(restSheetEx?.exercise_id, $restPerExercise);
  $: restSheetActions = [0, ...REST_LENGTHS].map(sec => ({
    label: sec ? _restLabel(sec) : $_('training.rest_time_default', { values: { time: _restLabel($restDuration) } }),
    icon: sec === restSheetOwn ? 'radio_button_checked' : 'radio_button_unchecked',
    value: sec,
  }));

  function handleExAction(e) {
    const val = e.detail.value;
    const idx = exActionsIdx;
    exActionsOpen = false;
    switch (val) {
      case 'replace':
        replacingIdx = idx;
        showPicker = true;
        break;
      case 'film': openVideoSheet(idx); break;
      case 'leave_ss': leaveSuperset(idx); break;
      case 'join_ss': joinPickerOpen = true; break;
      case 'rest_time':
        restSheetEx = exercises[idx] ? restOwner(exercises[idx]) : null;
        restSheetOpen = !!restSheetEx;
        break;
      case 'new_ss':
        newSsPicks = [];
        newSsPickerOpen = true;
        break;
    }
  }

  function handleJoinSs(ssId) {
    joinPickerOpen = false;
    joinSuperset(exActionsIdx, ssId);
  }

  function handleCreateSs() {
    if (newSsPicks.length === 0) return;
    newSsPickerOpen = false;
    createSupersetFrom([exActionsIdx, ...newSsPicks]);
    newSsPicks = [];
  }

  // ── Workout title (inline rename + auto-name) ─────────────────────
  function startEditName() {
    editNameValue = workoutName || suggestedWorkoutName();
    editingName = true;
  }
  async function commitName() {
    const next = editNameValue.trim();
    editingName = false;
    if (next === (workoutName || '')) return;
    await saveWorkout($currentDate, { ...($todayLog || {}), name: next });
  }
  function cancelEditName() { editingName = false; editNameValue = ''; }

  function _nameCategory(id) {
    const label = categoryLabel(id, $_);
    return label.charAt(0).toUpperCase() + label.slice(1);
  }

  /** Derive a default workout name from primary muscle categories of the loaded exercises. */
  function suggestedWorkoutName() {
    if (!exercises.length) return '';
    const cats = new Set(exercises.map(e => (e.category || '').toLowerCase()).filter(Boolean));
    const has = (c) => cats.has(c);
    if (has('chest') && has('shoulders') && !has('back')) return $_('training.auto_name.push');
    if (has('back') && (has('biceps') || has('arms')) && !has('chest')) return $_('training.auto_name.pull');
    if (has('legs') || has('quadriceps') || has('hamstrings') || has('glutes')) {
      if (cats.size <= 2) return $_('training.auto_name.legs');
    }
    if (has('arms') || (has('biceps') && has('triceps'))) return $_('training.auto_name.arms');
    if (has('chest') && has('back')) return $_('training.auto_name.upper');
    if (cats.size >= 4) return $_('training.full_body');
    // Fallback: cap-cased first category
    const first = [...cats][0];
    return first ? $_('training.auto_name.category', { values: { category: _nameCategory(first) } }) : $_('statistics.hm_workout');
  }

  /** Auto-name the workout on first exercise add if setting is on + name is empty. */
  let _autoNamedSignature = '';
  $: {
    const sig = `${$currentDate}|${exercises.length}`;
    if ($autoNameWorkouts && !workoutName && exercises.length > 0 && sig !== _autoNamedSignature) {
      _autoNamedSignature = sig;
      const suggested = suggestedWorkoutName();
      if (suggested) {
        saveWorkout($currentDate, { ...($todayLog || {}), name: suggested });
      }
    }
  }

  // What the notes box held when it was focused. Leaving it untouched saves
  // nothing: saved anyway, a box showing older notes (changed on the web, by
  // Trace or on another device since it was filled) put them back.
  let _notesAtFocus = null;
  function notesFocused() { _notesAtFocus = notes; }
  async function saveNotes() {
    const typed = _notesAtFocus == null || notes !== _notesAtFocus;
    _notesAtFocus = null;
    if (!typed) { notes = $todayLog?.notes || ''; return; }
    await saveWorkout($currentDate, { ...($todayLog || {}), notes });
  }

  async function updateDuration(mins) {
    await saveWorkout($currentDate, { ...($todayLog || {}), duration_min: mins });
  }
</script>

<div class="page">
  <!-- Action icons — fixed at top-right, same level as hamburger (NutriTrace pattern).
       Up wherever the pinned Overview rail is not on screen, so every
       Diary tool is a visible control at every width; where the rail
       shows, it carries these tools and the page header has Add and
       Coach Feedback (see _railPinnedShown). -->
  {#if !_railPinnedShown}
  <div use:portal class="diary-topbar-actions">
    <!-- Add: the FAB hides at html.wide-content, so from there up to the
         pinned rail Add lives here; one Add at every width. It opens the
         menu itself: handleAddFabClick skips the click that ends a FAB
         drag, and keeps skipping until the FAB is touched again. -->
    {#if $wideContent && exercises.length > 0}
      <button class="btn-icon accent tap" on:click={() => showAddMenu = true}
              aria-label={$_('diary_extra.add_menu_title')} title={$_('diary_extra.add_menu_title')}>
        <span class="material-symbols-rounded">add</span>
      </button>
    {/if}
    <!-- Coach Feedback joins this strip wherever the strip is up: in the
         page header it sat under the strip's buttons. The header copy
         below takes over where the pinned rail shows. -->
    {#if showCoachInboxButton}
      <button class="btn-icon accent tap diary-topbar-coach"
              on:click={openCoachInbox}
              aria-label={$_('coaching.sheets.coach_feedback')} title={$_('coaching.sheets.coach_feedback')}>
        <span class="material-symbols-rounded">
          {unreadFeedbackCount > 0 ? 'mark_email_unread' : 'forum'}
        </span>
        {#if unreadFeedbackCount > 0}
          <span class="diary-topbar-badge">{unreadFeedbackCount}</span>
        {/if}
      </button>
    {/if}
    <button class="btn-icon accent tap" on:click={() => showGymTools = true} aria-label={$_('diary.actions.gym_tools')} title={$_('diary.actions.gym_tools_long')}>
      <span class="material-symbols-rounded">calculate</span>
    </button>
    <button class="btn-icon accent tap" on:click={() => showBodyStats = true} aria-label={$_('diary.actions.body_stats')} title={$_('diary.actions.body_stats_long')}>
      <span class="material-symbols-rounded">scale</span>
    </button>
    <button class="btn-icon accent tap" on:click={() => showWorkoutActions = true} aria-label={$_('diary.actions.workout_actions')} title={$_('diary.actions.workout_options')}>
      <span class="material-symbols-rounded">more_vert</span>
    </button>
  </div>
  {/if}


  <!-- Sticky-top container — keeps the page header AND the date sub-bar
       pinned together as a single block. Without this wrap, both were
       separately sticky with computed top offsets that drifted relative
       to one another as the header re-laid out. -->
  <div class="diary-sticky-top">
  <!-- Page header — same pattern as Exercises/Programs/Statistics/Settings -->
  <header class="page-header" class:banner-gradient={$bannerStyle === 'gradient'} class:banner-animated={$bannerStyle === 'animated'}>
    <h1>{$_('routes.diary.title')}</h1>
    <!-- Header actions only where the pinned rail shows; everywhere else
         the top-right strip owns this corner and carries them. The
         FAB is Add below html.wide-content, the strip's Add from there
         to the rail, this one with the rail: never none and never two. -->
    {#if _railPinnedShown && exercises.length > 0}
      <button class="diary-header-action diary-header-add"
              on:click={() => showAddMenu = true}
              title={$_('diary_extra.add_menu_title')} aria-label={$_('diary_extra.add_menu_title')}>
        <span class="material-symbols-rounded">add</span>
      </button>
    {/if}
    {#if _railPinnedShown && showCoachInboxButton}
      <button class="diary-header-action" class:dim={unreadFeedbackCount === 0}
              on:click={openCoachInbox}
              title={$_('coaching.sheets.coach_feedback')} aria-label={$_('coaching.sheets.coach_feedback')}>
        <span class="material-symbols-rounded">
          {unreadFeedbackCount > 0 ? 'mark_email_unread' : 'forum'}
        </span>
        {#if unreadFeedbackCount > 0}
          <span class="diary-header-badge">{unreadFeedbackCount}</span>
        {/if}
      </button>
    {/if}
  </header>

  <!-- Sticky date sub-bar — sits below the header inside the sticky-top
       container so the two move as one block instead of computing
       separate top offsets. -->
  <div class="date-nav">
    <button class="btn-icon accent tap" on:click={prevDay} aria-label={$_('diary.nav.previous_day')} title={$_('diary.nav.previous_day')}>
      <span class="material-symbols-rounded">chevron_left</span>
    </button>
    <button class="date-btn tap" on:click={openDatePicker} title={$_('diary.nav.jump_to_date')}>
      <span class="date-text">{formatDateHeader($currentDate)}</span>
      <span class="date-sub">{formatDateSub($currentDate)}</span>
    </button>
    {#if streakCount >= 2}
      <span class="streak-chip" title={$_('training.day_streak', { values: { n: streakCount } })}>
        🔥 {streakCount}
      </span>
    {/if}
    {#if !isToday}
      <button class="today-pill" on:click={goToday} title={$_('diary.nav.jump_to_today')}>
        <span class="material-symbols-rounded today-pill-icon">today</span>
        {$_('progress.date_today')}
      </button>
    {/if}
    <button class="btn-icon accent tap" on:click={nextDay} aria-label={$_('diary.nav.next_day')} title={$_('diary.nav.next_day')}>
      <span class="material-symbols-rounded">chevron_right</span>
    </button>
  </div>
  </div>

  <!-- (The redundant .workout-name-bar used to live here. The editable
       .workout-title below the summary row is the canonical rename spot.) -->

  <!-- Diary body — wraps every in-flow content block (excluding the
       sticky top-bar, FAB, and modal sheets). At >=1280px on non-forced-
       mobile viewports this becomes a three-column grid: left column
       hoists the .summary-bar and .now-strip (session HUD), center is
       the exercise list + banners + notes + cardio, right column is a
       program-context rail (Active program, Today's plan, Session stats).
       On mobile the wrapper is a plain block — DOM order stays intact,
       .diary-right-rail is display:none. Gated by
       html:not(.force-mobile-layout) so the desktop opt-out toggle
       still delivers the mobile flow at any width. -->
  <div class="diary-body" class:edge-tab-room={$wideContent && !_railPinnedShown} class:rail-hidden={_railMode === 'hidden'} class:rail-room={_railRoom} class:center-room={_centerRoom} bind:this={_diaryBodyEl}>

  <!-- Left column wrapper (desktop only via grid; mobile just stacks).
       Groups the session HUD (summary-bar + now-strip) into one grid
       cell so column heights are independent — otherwise grid shares
       row heights across all columns and the tall stacked summary-bar
       inflates row 1 in the center column, leaving a big gap between
       the workout title and the exercise list. -->
  <div class="diary-hud-col">
    <!-- Rail-style header (desktop only). Same "OVERVIEW" pattern
         the right rail uses so the two columns read as one system.
         Hidden on mobile via CSS since mobile inlines the summary
         bar without any header. -->
    <div class="hud-title">
      <span class="hud-title-text">{$_('training.session')}</span>
    </div>
    <!-- Summary bar — single dense row (mobile) / vertical stack
         (desktop left column). Sets / exercises / volume / timer /
         wake-lock. -->
    {#if exercises.length > 0}
      <div class="summary-bar" class:done={stats.total > 0 && stats.completed === stats.total}>
        <div class="sb-fill" style:width={`${stats.total > 0 ? Math.round(stats.completed / stats.total * 100) : 0}%`}></div>
        <div class="stat">
          <span class="material-symbols-rounded stat-icon">check_circle</span>
          <span class="stat-val">{stats.completed}/{stats.total}</span>
          <span class="stat-label">{$_('diary_extra.sets')}</span>
        </div>
        <div class="stat">
          <span class="material-symbols-rounded stat-icon">fitness_center</span>
          <span class="stat-val">{exercises.length}</span>
          <span class="stat-label">{$_('diary_extra.exercises')}</span>
        </div>
        {#if totalVolume > 0}
          <div class="stat">
            <span class="material-symbols-rounded stat-icon">monitoring</span>
            <span class="stat-val">{totalVolume >= 1000 ? (totalVolume/1000).toFixed(1) + 'k' : Math.round(totalVolume)}</span>
            <span class="stat-label">{$weightUnit}</span>
          </div>
        {/if}
        {#if !$todayLog?.completed}
          <WorkoutTimer bind:minutes={durationMin} on:update={e => updateDuration(e.detail)} />
        {/if}
        <button class="wake-toggle tap" class:active={$screenOn} on:click={toggleWakeLock} title={$screenOn ? $_('training.screen_on') : $_('training.screen_off')}>
          <span class="material-symbols-rounded">
            {$screenOn ? 'stay_current_portrait' : 'screen_lock_portrait'}
          </span>
        </button>
      </div>
    {/if}
    <!-- "Now doing" pill — moved up from between workout-title-row and
         exercise-list so it stays adjacent to summary-bar in the left
         HUD column at wide widths (and appears right below session
         progress on mobile too, which reads at least as well). -->
    {#if currentStatus}
      <button class="now-strip" on:click={scrollToCurrent} title={$_('training.jump_exercise')}>
        <span class="material-symbols-rounded now-icon">play_arrow</span>
        <div class="now-info">
          <span class="now-label">{$_('training.now')}</span>
          <span class="now-exercise">{currentStatus.label}</span>
        </div>
        <span class="now-set">{currentStatus.setInfo}</span>
        <span class="material-symbols-rounded now-chev">chevron_right</span>
      </button>
    {/if}
    <!-- Desktop-only empty-state card. Renders when there's no
         active session so the left column reads intentional instead
         of blank. Hidden on mobile via CSS. -->
    {#if exercises.length === 0 && !loading && !isFuture}
      <div class="hud-empty-card">
        <span class="material-symbols-rounded hud-empty-icon">fitness_center</span>
        <p class="hud-empty-title">{$_('training.nothing_logged')}</p>
        <p class="hud-empty-desc">{$_('training.nothing_logged_hint')}</p>
        <button type="button" class="rail-action" on:click={openLoadWorkout}>
          <span class="material-symbols-rounded">library_books</span>
          {$_('diary_extra.load_workout')}
        </button>
      </div>
    {/if}
    <!-- Desktop-only Finish button. Duplicate of the .finish-btn
         that lives at the end of .exercise-list on mobile — sticky
         at the top of the HUD column so you don't have to scroll
         to the bottom of an 8-exercise session to end it. Uses the
         same finishWorkout({auto:false}) handler. Original hidden
         on desktop via CSS. Guard mirrors the original. -->
    {#if stats.completed > 0 && !isFuture}
      <button class="hud-finish-btn"
              class:reopen={$todayLog?.completed}
              on:click={() => finishWorkout({ auto: false })}>
        <span class="material-symbols-rounded">
          {$todayLog?.completed ? 'task_alt' : 'flag'}
        </span>
        <span class="hud-finish-text">
          {$todayLog?.completed ? $_('training.view_summary') : $_('training.finish_workout')}
        </span>
        {#if !$todayLog?.completed}
          <span class="hud-finish-sub">{$_('training.sets_done', { values: { done: stats.completed, total: stats.total } })}</span>
        {/if}
      </button>
    {/if}
    <!-- Desktop-only session notes card. Duplicate of the
         .notes-card that lives inside .exercise-list on mobile —
         both bind to the same `notes` variable so state is shared
         and edits from either place stick. Original hidden on
         desktop via CSS to keep the notes single-source visually. -->
    {#if exercises.length > 0}
      <div class="hud-notes-card">
        <div class="hud-notes-head">
          <span class="material-symbols-rounded">edit_note</span>
          <span class="hud-notes-title">{$_('training.session_notes')}</span>
        </div>
        <textarea
          class="hud-notes-input"
          placeholder={$_('diary_extra.notes_ph')}
          bind:value={notes}
          on:focus={notesFocused}
          on:blur={saveNotes}
          rows="4"
        ></textarea>
      </div>
    {/if}
  </div>

  <!-- Center column wrapper. On mobile this is just a plain block; on
       desktop it becomes the single grid cell in column 2, so the
       content stacks by flex without its row heights being influenced
       by anything in the HUD or rail columns. -->
  <div class="diary-main-col">

  <!-- Session switcher (issue #76) — only appears once a date has more
       than one session; a lone session's date keeps looking exactly
       like it always has. "+" reuses the existing Load Workout flow,
       which now asks replace-vs-new-session once there's something to
       protect (loadTemplate's confirm gate). -->
  {#if $todaySessions.length > 1}
    <div class="session-tabs" role="tablist">
      {#each $todaySessions as s (s.id)}
        <div class="session-tab-wrap" class:active={s.id === $currentSessionId}>
          <button
            class="session-tab"
            role="tab"
            aria-selected={s.id === $currentSessionId}
            on:click={() => handleSwitchSession(s.id)}
          >
            <span class="session-tab-name">{s.name || $_('diary_extra.toast.workout_fallback')}</span>
            {#if s.completed}<span class="material-symbols-rounded session-tab-check">check_circle</span>{/if}
          </button>
          <button
            class="session-tab-delete"
            on:click={() => handleDeleteSessionTab(s.id)}
            title={$_('diary.confirm.delete_workout_confirm')}
            aria-label={$_('diary.confirm.delete_workout_confirm')}
          >
            <span class="material-symbols-rounded">close</span>
          </button>
        </div>
      {/each}
      <button class="session-tab session-tab-add" on:click={openLoadWorkoutForNewSession} title={$_('diary.actions.add_session')} aria-label={$_('diary.actions.add_session')}>
        <span class="material-symbols-rounded">add</span>
      </button>
    </div>
  {/if}

  <!-- Planning badge when viewing a future date (not on one excused ahead:
       the banner below says what that day is). -->
  {#if isFuture && !excusedHere}
    <div class="planning-badge">
      <span class="material-symbols-rounded">event_note</span>
      {$_('training.planned_for', { values: { date: formatDateHeader($currentDate) } })}
    </div>
  {/if}

  <!-- An excused day (issue #121): the reason, the note, and Edit / Remove.
       Trained anyway, it says the day counts as trained. -->
  {#if excusedHere}
    <div class="excused-banner" class:trained={trainedHere} role="status" in:fade={{ duration: 180 }}>
      <span class="material-symbols-rounded excused-icon" aria-hidden="true">{excuseIcon(excusedHere.reason)}</span>
      <div class="excused-body">
        <div class="excused-title" class:muted={trainedHere}>{excuseLabel(excusedHere.reason)}</div>
        {#if excusedHere.note}<div class="excused-note">{excusedHere.note}</div>{/if}
        <!-- The empty day below says what an excused day means; with work on
             the day, this line does. -->
        {#if trainedHere}
          <div class="excused-sub">{$_('excused.trained_anyway')}</div>
        {:else if exercises.length > 0}
          <div class="excused-sub">{$_('excused.banner_hint')}</div>
        {/if}
      </div>
      <div class="excused-actions">
        <button type="button" class="excused-btn" on:click={openExcuseSheet} disabled={excuseSaving}
                aria-label={$_('excused.edit_aria')}>{$_('common.edit')}</button>
        <button type="button" class="excused-btn" on:click={() => removeExcuse($currentDate)} disabled={excuseSaving}
                aria-label={$_('excused.remove_aria')}>{$_('excused.remove')}</button>
      </div>
    </div>
  {/if}


  {#if $todayPrescription && ($todayPrescription.id || $todayPrescription.template_id || $todayPrescription.exercises) && pxStatus($todayPrescription) !== 'declined'}
    {@const px = $todayPrescription}
    {@const alreadyLoaded = $todayLog?.template_id && $todayLog.template_id === px.template_id && ($todayLog?.exercises?.length > 0)}
    <div class="coach-banner" class:loaded={alreadyLoaded && pxStatus(px) !== 'pending'} class:asking={pxStatus(px) === 'pending'}>
      <span class="material-symbols-rounded coach-icon">supervisor_account</span>
      <div class="coach-body">
        <div class="coach-title">
          {$_('diary.prescription.title', { values: { name: px.trainer_name || $_('diary.prescription.your_coach') } })}
          <strong>{px.template_name || px.name || $_('diary.prescription.a_workout')}</strong>
        </div>
        {#if px.notes}
          <div class="coach-notes">{px.notes}</div>
        {/if}
      </div>
      {#if pxStatus(px) === 'pending'}
        <div class="coach-answer">
          <button class="btn btn-secondary coach-btn" on:click={() => answerPrescription(px, 'decline')}>{$_('diary.prescription.decline')}</button>
          <button class="btn btn-primary coach-btn" on:click={() => answerPrescription(px, 'accept')}>{$_('diary.prescription.accept')}</button>
        </div>
      {:else if alreadyLoaded}
        <span class="coach-loaded-chip">
          <span class="material-symbols-rounded" style="font-size:14px">check_circle</span>
          {$_('diary.prescription.loaded')}
        </span>
      {:else}
        <button class="btn btn-primary coach-btn" on:click={loadFromPrescription}>
          {$_('diary.prescription.load')}
        </button>
      {/if}
    </div>
  {/if}

  <!-- Coach feedback banner — workout-level note (exercise_idx NULL) left by
       the trainer for this workout. Includes inline reply UI. -->
  {#if $todayLog?.feedback && $todayLog.feedback.some(f => f.exercise_idx == null)}
    {#each $todayLog.feedback.filter(f => f.exercise_idx == null) as f (f.id)}
      <div class="coach-feedback-banner" in:fade={{ duration: 200 }}>
        <div class="avatar-chip coach">
          {#if f.trainer_avatar_url}
            <img src={resolveAssetUrl(f.trainer_avatar_url)} alt="" />
          {:else}
            {(f.trainer_name || 'C')[0].toUpperCase()}
          {/if}
        </div>
        <div class="coach-feedback-body">
          <div class="coach-feedback-head">
            <span>{f.trainer_name ? $_('training.coach_named', { values: { name: f.trainer_name } }) : $_('training.your_coach')}</span>
            {#if f.updated_at}<span class="coach-feedback-time">· {relInboxTime(f.updated_at)}</span>{/if}
          </div>
          <div class="coach-feedback-note">{f.note}</div>

          {#if replyOpenId === f.id}
            <div class="reply-edit">
              <textarea class="reply-input" rows="2"
                use:autofocus
                bind:value={replyDrafts[f.id]}
                placeholder={$_('diary_extra.reply_ph')}></textarea>
              <div class="reply-actions">
                {#if f.member_reply}
                  <button class="reply-link danger" on:click={() => deleteReply(f.id)}>{$_('diary_extra.delete')}</button>
                {/if}
                <button class="reply-link" on:click={() => replyOpenId = null}>{$_('diary_extra.cancel')}</button>
                <button class="reply-save" class:flashed={replySavedFlash === f.id}
                        on:click={() => saveReply(f.id)}
                        disabled={replySaving === f.id || !(replyDrafts[f.id] || '').trim()}>
                  {#if replySavedFlash === f.id}<span class="material-symbols-rounded" style="font-size:14px">check</span>{:else}{replySaving === f.id ? $_('common.saving') : $_('training.reply')}{/if}
                </button>
              </div>
            </div>
          {:else if f.member_reply}
            <button class="my-reply" on:click={() => openReply(f)}>
              <span class="my-reply-label">
                {$_('training.you')}{#if f.member_replied_at}{' · '}{relInboxTime(f.member_replied_at)}{/if}
              </span>
              <span class="my-reply-text">{f.member_reply}</span>
              <span class="material-symbols-rounded my-reply-edit-icon">edit</span>
            </button>
          {:else}
            <button class="reply-add" on:click={() => openReply(f)}>
              <span class="material-symbols-rounded" style="font-size:14px">reply</span>
              {$_('training.reply')}
            </button>
          {/if}
        </div>
      </div>
    {/each}
  {/if}

  {#if askingShown.length > 0}
    <!-- Waiting for an answer: on any day, so the dot always leads somewhere. -->
    <div class="suggested-section">
      <div class="suggested-head">
        <span class="material-symbols-rounded suggested-icon">assignment</span>
        {$_('diary.prescription.waiting_head')}
      </div>
      {#each askingShown as px (px.id)}
        <div class="suggested-row asking">
          <div class="suggested-body">
            <span class="suggested-title">{px.template_name || px.name || $_('diary.prescription.coach_pick')}</span>
            <span class="suggested-sub">
              {#if px.date}{formatDateHeader(px.date)} · {/if}
              {#if px.program_name}{px.program_name} · {/if}
              {$_('diary.prescription.from', { values: { name: px.trainer_name || $_('diary.prescription.your_coach') } })}
              {#if px.notes} · {px.notes}{/if}
            </span>
          </div>
          <div class="coach-answer">
            <button class="btn btn-secondary coach-btn" on:click={() => answerPrescription(px, 'decline')}>{$_('diary.prescription.decline')}</button>
            <button class="btn btn-primary coach-btn" on:click={() => answerPrescription(px, 'accept')}>{$_('diary.prescription.accept')}</button>
          </div>
        </div>
      {/each}
    </div>
  {/if}

  {#if suggestedPrescriptions.length > 0 && exercises.length === 0 && !isFuture}
    <div class="suggested-section">
      <div class="suggested-head">
        <span class="material-symbols-rounded suggested-icon">recommend</span>
        {$_('diary.prescription.suggested_head')}
      </div>
      {#each suggestedPrescriptions as px (px.id)}
        <button class="suggested-row" on:click={() => startSuggestedPrescription(px)}>
          <div class="suggested-body">
            <span class="suggested-title">{px.template_name || px.name || $_('diary.prescription.coach_pick')}</span>
            <span class="suggested-sub">
              {#if px.program_name}{px.program_name} · {/if}
              {$_('diary.prescription.from', { values: { name: px.trainer_name || $_('diary.prescription.your_coach') } })}
              {#if px.notes} · {px.notes}{/if}
            </span>
          </div>
          <span class="material-symbols-rounded suggested-chev">chevron_right</span>
        </button>
      {/each}
    </div>
  {/if}

  {#if exercises.length > 0 && !loading}
    <div class="workout-title-row">
      {#if editingName}
        <input
          class="workout-title-input"
          type="text"
          bind:value={editNameValue}
          on:blur={commitName}
          on:keydown={e => { if (e.key === 'Enter') e.target.blur(); if (e.key === 'Escape') cancelEditName(); }}
          autofocus
          placeholder={$_('diary.workout_name_placeholder')}
        />
      {:else}
        <button class="workout-title tap" on:click={startEditName} title={$_('diary.tap_to_rename')}>
          <span class="workout-title-text">{workoutName || $_('diary_extra.untitled_workout')}</span>
          <span class="material-symbols-rounded title-edit-icon">edit</span>
        </button>
      {/if}
      {#if $todayLog?.program_week}
        <!-- Plan week this session was logged in (issue #13). Persisted on the
             log, so it stays accurate even after the athlete advances. -->
        <span class="week-chip" title={$_('diary.week_chip_title')}>
          {$todayLog.program_duration_weeks
            ? $_('programs.week_of', { values: { week: $todayLog.program_week, total: $todayLog.program_duration_weeks } })
            : $_('workout_editor.week', { values: { n: $todayLog.program_week } })}
        </span>
      {/if}
    </div>
  {/if}

  <!-- (progress-strip removed: the data it carried — sets count, volume,
       timer — now lives in the single summary-bar above. This used to
       duplicate the fill + sets count, doubling visual weight at the top
       of the diary on every page load.) -->

  <!-- (now-strip lives in .diary-hud-col above — moved so it sits
       next to summary-bar in the desktop left column, and appears
       right below session progress on mobile.) -->

  <!-- Exercise list -->
  <div class="exercise-list">
    {#if loading}
      <Spinner block label={$_('training.loading_workout')} />
    {:else if exercises.length === 0}
      <div class="empty-state">
        {#if excusedHere}
          <span class="material-symbols-rounded empty-icon excused-empty-icon">{excuseIcon(excusedHere.reason)}</span>
          <h3>{$_('excused.empty_title')}</h3>
          <p>{$_('excused.empty_desc')}</p>
        {:else}
          <span class="material-symbols-rounded empty-icon">{isFuture ? 'event_note' : 'fitness_center'}</span>
          <h3>{isFuture ? $_('training.plan_ahead') : $_('training.ready')}</h3>
          <p>{isFuture ? $_('training.plan_ahead_hint') : $_('training.ready_hint')}</p>
        {/if}

        <!-- Quick-start cards: active program, coach pick, last workout.
             Replaces the plain Recent list with three tappable cards so
             the most likely "what should I do today" answers are one tap
             away. Cards only render when there's data; the buttons below
             still cover the manual path. -->
        <div class="quick-starts">
          {#if $activeProgram}
            <button class="quick-card" on:click={openLoadWorkout}>
              <span class="qc-tag">{$_('diary_extra.active_program')}</span>
              <span class="qc-title">{$activeProgram.name}</span>
              <span class="qc-meta">{$_('diary_extra.tap_pick_workout')}</span>
            </button>
          {/if}
          <!-- Only one the client accepted: a waiting one asks first, above. -->
          {#each suggestedPrescriptions.filter(p => pxStatus(p) === 'accepted').slice(0, 1) as px (px.id)}
            <button class="quick-card coach" on:click={() => startSuggestedPrescription(px)}>
              <span class="qc-tag">{$_('diary_extra.coach_pick')}</span>
              <span class="qc-title">{px.template_name || px.name || $_('diary.prescription.coach_pick')}</span>
              <span class="qc-meta">{$_('diary.prescription.from_card', { values: { name: px.trainer_name || $_('diary.prescription.your_coach') } })}</span>
            </button>
          {/each}
          {#each recentWorkouts.slice(0, 1) as rw (rw.id)}
            {@const exs = exercisesOf(rw)}
            <button class="quick-card" on:click={() => quickLoad(rw)}>
              <span class="qc-tag">{$_('diary_extra.last_workout')}</span>
              <span class="qc-title">{rw.name || $_('diary_extra.untitled_workout')}</span>
              <span class="qc-meta">{$_('diary_extra.exercise_count', { values: { count: exs.length } })}</span>
            </button>
          {/each}
        </div>

        <div class="empty-actions">
          <button class="btn btn-primary" on:click={openLoadWorkout}>
            <span class="material-symbols-rounded">calendar_month</span>
            {$_('diary_extra.load_workout')}
          </button>
          <button class="btn btn-secondary" on:click={() => showPicker = true}>
            <span class="material-symbols-rounded">add</span>
            {$_('diary_extra.add_exercise_action')}
          </button>
        </div>
        {#if !excusedHere && !trainedHere}
          <!-- Couldn't train? The quiet way to say why (issue #121). -->
          <button type="button" class="excuse-link" on:click={openExcuseSheet}>
            <span class="material-symbols-rounded" aria-hidden="true">event_busy</span>
            {$_('excused.empty_link')}
          </button>
        {/if}
      </div>
    {:else}
      {#each supersetGroups as group, gIdx (group.startIdx)}
        <!-- svelte-ignore a11y-no-static-element-interactions -->
        <div
          class="drag-group"
          data-ex-idx={group.startIdx}
          class:dragging={showDragReorder && draggedGroupIdx === gIdx}
          class:drag-over={showDragReorder && dragOverIdx === gIdx && draggedGroupIdx !== gIdx}
          draggable={showDragReorder}
          on:dragstart={e => showDragReorder && onGroupDragStart(e, gIdx)}
          on:dragover={e => showDragReorder && onGroupDragOver(e, gIdx)}
          on:drop={e => showDragReorder && onGroupDrop(e, gIdx)}
          on:dragend={showDragReorder ? onGroupDragEnd : null}
        >
          {#if group.type === 'superset'}
            <SupersetCard
              exercises={group.exercises}
              startIdx={group.startIdx}
              supersetId={group.supersetId}
              targetSets={group.targetSets}
              unit={$weightUnit}
              date={$currentDate}
              workoutDone={!!$todayLog?.completed}
              autoCollapse={$autoCollapseCompleted}
              feedback={$todayLog?.feedback || []}
              {prFlagsByIdx}
              {replyOpenId}
              {replyDrafts}
              {replySaving}
              onOpenReply={openReply}
              onSaveReply={saveReply}
              onCancelReply={() => replyOpenId = null}
              onDeleteReply={deleteReply}
              relTime={relInboxTime}
              {replySavedFlash}
              on:update={e => updateExercise(e.detail.idx, e.detail.exercise)}
              on:remove={e => removeExercise(e.detail.idx)}
              on:removeSuperset={e => removeSuperset(e.detail)}
              on:addToSuperset={e => openSupersetPicker(e.detail)}
              {mediaBySet}
              on:openMedia={e => openClip(e.detail)}
              on:menu={e => openExMenu(e.detail.idx)}
              on:info={e => openInfoSheet(e.detail.idx)}
              on:moveWithinSuperset={e => moveWithinSuperset(e.detail)}
            />
          {:else}
            <ExerciseCard
              exercise={group.exercises[0]}
              idx={group.startIdx}
              unit={$weightUnit}
              date={$currentDate}
              workoutDone={!!$todayLog?.completed}
              canMoveUp={showReorderButtons && gIdx > 0}
              canMoveDown={showReorderButtons && gIdx < supersetGroups.length - 1}
              autoCollapse={$autoCollapseCompleted}
              prSetIndices={prFlagsByIdx[group.startIdx]}
              on:update={e => updateExercise(group.startIdx, e.detail)}
              on:remove={() => removeExercise(group.startIdx)}
              on:moveUp={() => moveExercise(group.startIdx, -1)}
              on:moveDown={() => moveExercise(group.startIdx, 1)}
              {mediaBySet}
              on:openMedia={e => openClip(e.detail)}
              on:menu={() => openExMenu(group.startIdx)}
              on:info={() => openInfoSheet(group.startIdx)}
            />
          {/if}
          <!-- Per-exercise coach feedback for single-exercise groups.
               Supersets render their feedback INSIDE the SupersetCard
               next to each member exercise, so they get filtered out
               here to avoid duplicate display below the whole block. -->
          {#if group.type !== 'superset'}
            {#each group.exercises as gEx, gOff}
              <!-- A note follows its exercise by uuid; the position is only
                   used for notes written before notes carried one. -->
              {#each ($todayLog?.feedback || []).filter(f => (f.exercise_uuid ? f.exercise_uuid === gEx.uuid : f.exercise_idx === group.startIdx + gOff)) as f (f.id)}
                <div class="ex-feedback" in:fade={{ duration: 180 }}>
                  <div class="avatar-chip coach sm">
                    {#if f.trainer_avatar_url}
                      <img src={resolveAssetUrl(f.trainer_avatar_url)} alt="" />
                    {:else}
                      {(f.trainer_name || 'C')[0].toUpperCase()}
                    {/if}
                  </div>
                  <div class="ex-feedback-body">
                    <span class="ex-feedback-text">
                      <strong>{f.trainer_name || $_('settings.users.new_coach')}:</strong> {f.note}
                    </span>
                    {#if f.updated_at}
                      <span class="ex-feedback-time">{relInboxTime(f.updated_at)}</span>
                    {/if}
                    {#if replyOpenId === f.id}
                      <div class="reply-edit">
                        <textarea class="reply-input" rows="2"
                          bind:value={replyDrafts[f.id]}
                          placeholder={$_('diary_extra.reply_ph')}></textarea>
                        <div class="reply-actions">
                          {#if f.member_reply}
                            <button class="reply-link danger" on:click={() => deleteReply(f.id)}>{$_('diary_extra.delete')}</button>
                          {/if}
                          <button class="reply-link" on:click={() => replyOpenId = null}>{$_('diary_extra.cancel')}</button>
                          <button class="reply-save"
                                  on:click={() => saveReply(f.id)}
                                  disabled={replySaving === f.id || !(replyDrafts[f.id] || '').trim()}>
                            {replySaving === f.id ? $_('common.saving') : $_('training.reply')}
                          </button>
                        </div>
                      </div>
                    {:else if f.member_reply}
                      <button class="my-reply" on:click={() => openReply(f)}>
                        <span class="my-reply-label">{$_('training.you_replied')}</span>
                        <span class="my-reply-text">{f.member_reply}</span>
                        <span class="material-symbols-rounded my-reply-edit-icon">edit</span>
                      </button>
                    {:else}
                      <button class="reply-add" on:click={() => openReply(f)}>
                        <span class="material-symbols-rounded" style="font-size:14px">reply</span>
                        {$_('training.reply')}
                      </button>
                    {/if}
                  </div>
                </div>
              {/each}
            {/each}
          {/if}
        </div>
      {/each}

      <!-- Notes (collapsed unless user expands or notes exist) -->
      {#if notesExpanded || notes?.trim()}
        <div class="notes-card">
          <textarea
            class="notes-input"
            placeholder={$_('diary_extra.notes_ph')}
            bind:value={notes}
            on:focus={notesFocused}
            on:blur={saveNotes}
            rows="2"
          ></textarea>
        </div>
      {:else}
        <button class="notes-trigger tap" on:click={() => notesExpanded = true}>
          <span class="material-symbols-rounded">edit_note</span>
          {$_('training.add_notes')}
        </button>
      {/if}

      <!-- Finish workout — explicit end-of-session. Visible once at least one
           set is logged; re-opens the summary if already completed. -->
      {#if stats.completed > 0 && !isFuture}
        <button class="finish-btn" class:reopen={$todayLog?.completed} on:click={() => finishWorkout({ auto: false })}>
          <span class="material-symbols-rounded">
            {$todayLog?.completed ? 'task_alt' : 'flag'}
          </span>
          <span class="finish-text">
            {$todayLog?.completed ? $_('training.view_workout_summary') : $_('training.finish_workout')}
          </span>
          {#if !$todayLog?.completed}
            <span class="finish-sub">{$_('training.sets_done', { values: { done: stats.completed, total: stats.total } })} · {formatTimerMs($timerMs, { centi: false })}</span>
          {/if}
        </button>
      {/if}
    {/if}
  </div>

  <!-- Cardio sessions for the current date. Opt-in per user (see
       settings.cardioEnabled — off by default for pure lifters).
       Sits OUTSIDE the exercises-length guard so cardio can be logged
       on rest days without needing to add a lifting exercise first. -->
  {#if $cardioEnabled}
    <div class="cardio-slot">
      <!-- Logging or deleting a session changes whether this day counts,
           so reload the date sets the streak/dots read instead of waiting
           for the next visit to the Diary. -->
      <CardioCard on:change={loadWorkoutDates} />
    </div>
  {/if}

  </div><!-- /.diary-main-col -->

  <!-- Right rail, program context. Only renders where the grid has room
       for its column and it is pinned (_railPinnedShown). NT-parity: pinned mode portals
       to document.body so position:fixed resolves against the viewport
       (not against .page-transition, which has will-change:transform
       and breaks fixed positioning for descendants). Hidden+overlay
       mode renders the same {@render railWidgets()} snippet as a
       fixed overlay outside .diary-body. The snippet itself is
       defined at outer scope below so both call sites can reach it. -->
  {#if _railPinnedShown}
    <aside
      use:portal
      class="diary-right-rail"
      aria-label={$_('training.widgets.context')}
      bind:this={_diaryRightRailEl}
      style="--diary-rail-top:{_railStickyTopPx}px; --diary-rail-left:{_railFixedLeftPx}px; --diary-rail-width:{_railFixedWidthPx}px">
      {@render railWidgets()}
    </aside>
  {/if}

  </div><!-- /.diary-body -->

  <!-- Portaled edge tab: at wide-content widths wherever the pinned rail
       is not up (hidden, or no room for its column). Tap toggles the overlay open/closed. Chevron flips
       to signal which action the tab performs next. -->
  {#if $wideContent && !_railPinnedShown}
    <button
      use:portal
      type="button"
      class="rail-edge-tab"
      on:click={railToggleOverlay}
      aria-label={_railOverlay ? $_('training.widgets.close') : $_('training.widgets.open')}
      aria-expanded={_railOverlay}
      title={_railOverlay ? $_('training.widgets.close_short') : $_('training.widgets.show')}
    >
      <span class="material-symbols-rounded" style="pointer-events:none">
        {_railOverlay ? 'chevron_right' : 'chevron_left'}
      </span>
    </button>
  {/if}

  <!-- Hidden+overlay: portaled fixed slide-in that reuses the same
       widget snippet. Only mounts when the overlay is actually open
       so widgets don't double-instantiate under the pinned aside. -->
  {#if _railOverlay && $wideContent && !_railPinnedShown}
    <aside use:portal class="diary-right-rail diary-right-rail-overlay" use:closeOnBack={() => _railOverlay = false} aria-label={$_('training.widgets.context')}>
      {@render railWidgets()}
    </aside>
  {/if}

{#snippet railWidgets()}
  <!-- Rail title bar. Always the first row of the widget stack —
       gives the panel a clear identity and a consistent home for
       the mode controls (pin/hide/close). Icons match NT so both
       apps read as one system. -->
  <header class="rail-title">
    <span class="rail-title-text">{$_('training.widgets.overview')}</span>
    <div class="rail-title-actions">
      {#if _railPinnedShown}
        <button
          type="button"
          class="rail-ctrl-btn"
          on:click={railHide}
          aria-label={$_('training.widgets.hide')}
          title={$_('training.widgets.hide_hint')}
        >
          <span class="material-symbols-rounded">right_panel_close</span>
        </button>
      {:else}
        <!-- Pin only where the grid has room for the rail's column. -->
        {#if _railRoom}
        <button
          type="button"
          class="rail-ctrl-btn"
          on:click={railPin}
          aria-label={$_('training.widgets.pin')}
          title={$_('training.widgets.pin_short')}
        >
          <span class="material-symbols-rounded">push_pin</span>
        </button>
        {/if}
        <button
          type="button"
          class="rail-ctrl-btn"
          on:click={() => _railOverlay = false}
          aria-label={$_('training.widgets.close')}
          title={$_('common.close')}
        >
          <span class="material-symbols-rounded">close</span>
        </button>
      {/if}
    </div>
  </header>
  <!-- 7-day peek — always visible. Dots colored by whether that
       date is in activeDateSet (a completed set, a cardio session, or
       both). Today gets a ring. Clicking a day jumps the diary there. -->
  <div class="rail-card">
      <div class="rail-card-head">
        <span class="material-symbols-rounded">calendar_view_week</span>
        <span class="rail-card-title">{$_('training.widgets.this_week')}</span>
        <span class="rail-card-count">{weekWorkoutCount}/7</span>
      </div>
      <div class="rail-week-strip">
        {#each weekPeekDays as day (day.key)}
          <button
            type="button"
            class="rail-week-day"
            class:done={day.done}
            class:excused={!!day.excused}
            class:today={day.isToday}
            on:click={() => goToDiaryDate(day.key)}
            title={day.excused ? `${day.key} · ${excuseLabel(day.excused.reason)}` : day.key}>
            <span class="rail-week-dow">{day.dow}</span>
            <span class="rail-week-dom">{day.dom}</span>
            <span class="rail-week-dot" class:on={day.done} class:excused={!!day.excused}></span>
          </button>
        {/each}
      </div>
      {#if streakCount >= 2}
        <div class="rail-card-meta">🔥 {$_('training.day_streak', { values: { n: streakCount } })}</div>
      {/if}
    </div>
    {#if recentWorkouts.length > 0}
      <div class="rail-card">
        <div class="rail-card-head">
          <span class="material-symbols-rounded">history</span>
          <span class="rail-card-title">{$_('training.widgets.recent')}</span>
        </div>
        <div class="rail-recent-list">
          <!-- Keyed by id: two sessions on one day (#76) share a date, and a
               duplicate key throws. The name field is `name`; there is no
               `workout_name`, so every row read as untitled. -->
          {#each recentWorkouts as w (w.id)}
            <button type="button" class="rail-recent-row" on:click={() => goToDiaryDate(w.date)}>
              <span class="rail-recent-date">{new Date(w.date + 'T12:00:00').toLocaleDateString(dateLocale($locale), { month: 'short', day: 'numeric' })}</span>
              <span class="rail-recent-name">{w.name || $_('diary_extra.untitled_workout')}</span>
            </button>
          {/each}
        </div>
      </div>
    {/if}
    {#if $activeProgram}
      <div class="rail-card">
        <div class="rail-card-head">
          <span class="material-symbols-rounded">event_note</span>
          <span class="rail-card-title">{$activeProgram.name}</span>
        </div>
        {#if $todayLog?.program_week}
          <div class="rail-card-meta">
            {$todayLog.program_duration_weeks
              ? $_('programs.week_of', { values: { week: $todayLog.program_week, total: $todayLog.program_duration_weeks } })
              : $_('workout_editor.week', { values: { n: $todayLog.program_week } })}
          </div>
        {:else if $activeProgram.duration_weeks}
          <div class="rail-card-meta">
            {$_('programs.n_week_program', { values: { n: $activeProgram.duration_weeks } })}
          </div>
        {/if}
      </div>
    {/if}
    {#if $todayPrescription}
      <div class="rail-card">
        <div class="rail-card-head">
          <span class="material-symbols-rounded">assignment</span>
          <span class="rail-card-title">{$_('training.widgets.todays_plan')}</span>
        </div>
        <div class="rail-card-body">
          <div class="rail-plan-name">{$todayPrescription.template_name || $todayPrescription.name || $_('training.scheduled_workout')}</div>
          {#if $todayPrescription.day_label}
            <div class="rail-plan-sub">{$todayPrescription.day_label}</div>
          {/if}
        </div>
      </div>
    {/if}
    <!-- (Session stats card removed — .diary-hud-col in the left
         column already owns session progress; two Session displays
         on one screen was redundant. Live stats stay in the summary
         bar over there.) -->
    <!-- The tools below only in the pinned rail: wherever the overlay opens
         instead, the top-right strip already has every one of them. -->
    {#if _railPinnedShown}
    <button class="rail-action" on:click={openLoadWorkout}>
      <span class="material-symbols-rounded">library_books</span>
      {$_('diary_extra.load_workout')}
    </button>
    <!-- Body Stats — summary widget (weight + measurements +
         Log CTA) matching NT's BodyStatsWidget pattern. The full
         entry form still lives in the modal (showBodyStats) which
         the Log Stats and open-full icon both trigger. -->
    <BodyStatsWidget onOpen={() => showBodyStats = true} />
    <!-- Gym Tools — utilities inline (plate calc, converter).
         Not status data so it stays as-is (no summary view to
         port from NT — NT doesn't have gym tools). -->
    <GymTools embed />
    <!-- Workout Actions widget — desktop rail gets the actions
         inline as a card instead of the tiny hamburger launcher
         (which read as "half a widget" next to the full cards
         above it). Mobile still opens the ActionSheet via the
         top-right ⋮ button; both surfaces share `workoutActions`
         so the labels stay in sync. Clear row picks up the
         .danger variant so destruction reads clearly. -->
    <div class="rail-card rail-actions-card">
      <div class="rail-card-head">
        <span class="material-symbols-rounded">tune</span>
        <span class="rail-card-title">{$_('diary.actions.workout_actions')}</span>
      </div>
      <div class="rail-actions-list">
        {#each workoutActions as a (a.value)}
          <button type="button"
                  class="rail-action-row"
                  class:danger={a.danger}
                  on:click={() => _runWorkoutAction(a.value)}
                  aria-label={a.label}
                  title={a.label}>
            <span class="material-symbols-rounded">{a.icon}</span>
            <span class="rail-action-row-label">{a.label}</span>
          </button>
        {/each}
      </div>
    </div>
    {/if}
{/snippet}

  <!-- Add FAB (visible only mid-workout — empty state has its own buttons).
       Tap opens a small menu: Add Exercise, or Add Workout (issue #76 —
       starts a new session via the same Load Workout flow the ⋮ menu's
       "Replace Workout" already used, now surfaced somewhere people
       actually look instead of only in that overflow menu). -->
  {#if exercises.length > 0}
    <div class="fab-group" class:positioned={!!addFabPos} style={addFabStyle}>
      <button
        class="fab fab-primary"
        on:pointerdown={startAddFabDrag}
        data-no-pull-sync
        on:click={handleAddFabClick}
        aria-label={$_('training.fab_aria')}
        title={$_('training.fab_title')}
      >
        <span class="material-symbols-rounded">add</span>
      </button>
    </div>
  {/if}

  <!-- Exercise picker -->
  <Sheet open={showPicker} on:close={() => { showPicker = false; replacingIdx = null; pickerTargetSupersetId = null; }} height="full" wide>
    <ExercisePicker on:select={e => addExercise(e.detail)} />
  </Sheet>

  <SmartLogModal
    bind:open={showSmartLog}
    date={$currentDate}
    existingLog={$todayLog}
    onSave={handleSmartLogSave}
  />

  <!-- Load Workout sheet -->
  <Sheet open={showLoadWorkout} on:close={() => { showLoadWorkout = false; selectedProgram = null; loadWorkoutForcedMode = null; }}>
    <div class="load-workout">
      <h3 class="lw-title">{$_('diary_extra.load_workout')}</h3>

      {#if loadingPrograms}
        <div class="lw-loading">{$_('programs.loading_list')}</div>
      {:else if programs.length === 0}
        <div class="lw-empty">
          <p>{$_('training.no_programs')}</p>
        </div>
      {:else}
        <!-- Program selector -->
        <div class="lw-programs">
          {#each programs as p}
            <button
              class="lw-program-btn"
              class:active={selectedProgram?.id === p.id}
              on:click={() => selectProgram(p.id)}
            >
              {p.name}
              {#if p.is_active}<span class="lw-active-dot"></span>{/if}
            </button>
          {/each}
        </div>

        <!-- Multi-week progression: current plan week + repeat/regress. Only
             shown for a progressed program (duration_weeks > 1). -->
        {#if selectedProgram?.duration_weeks > 1 && selectedProgram?.is_active}
          <div class="lw-week-bar">
            <button class="lw-week-nav" title={$_('training.week_back')}
              disabled={(selectedProgram.current_week || 1) <= 1}
              on:click={() => setPlanWeek((selectedProgram.current_week || 1) - 1)}>
              <span class="material-symbols-rounded">chevron_left</span>
            </button>
            <span class="lw-week-label">{$_('programs.week_of', { values: { week: selectedProgram.current_week || 1, total: selectedProgram.duration_weeks } })}</span>
            <button class="lw-week-nav" title={$_('training.week_forward')}
              disabled={selectedProgram.on_complete !== 'repeat' && (selectedProgram.current_week || 1) >= selectedProgram.duration_weeks}
              on:click={advancePlanWeek}>
              <span class="material-symbols-rounded">chevron_right</span>
            </button>
            <button class="lw-week-auto" title={$_('training.week_auto')}
              on:click={() => setPlanWeek(null)}>{$_('diary_extra.auto')}</button>
          </div>
          <!-- Excused days push a calendar program back a day each (#121). -->
          {#if selectedProgram.paused_days > 0}
            <div class="lw-week-paused">
              <span class="material-symbols-rounded" aria-hidden="true">event_busy</span>
              {$_('programs.paused_days', { values: { count: selectedProgram.paused_days } })}
            </div>
          {/if}
        {/if}

        <!-- Templates list — restored to the original single-button-per-row
             layout that was reliably full-width. The info preview is now
             reached via the small "i" badge tucked into the right edge of
             the same button (stops propagation so it doesn't trigger the
             row's main load action). -->
        {#if selectedProgram?.templates?.length}
          <div class="lw-templates">
            {#each selectedProgram.templates as t, idx}
              <button class="lw-template" on:click={() => loadTemplate(t)}>
                <span class="lw-tpl-num">{idx + 1}</span>
                <div class="lw-tpl-info">
                  <span class="lw-tpl-name">{t.name}</span>
                  <span class="lw-tpl-meta">{$_('diary_extra.exercise_count', { values: { count: (t.exercises || []).length } })}</span>
                </div>
                <span class="lw-tpl-info-badge"
                  role="button" tabindex="0"
                  aria-label={$_('training.show_details_of', { values: { name: t.name } })} title={$_('training.show_details')}
                  on:click|stopPropagation={() => openTemplateInfo(t)}
                  on:keydown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openTemplateInfo(t); } }}>
                  <span class="material-symbols-rounded">info</span>
                </span>
                <span class="material-symbols-rounded lw-tpl-arrow">chevron_right</span>
              </button>
            {/each}
          </div>
        {:else if selectedProgram}
          <p class="lw-empty">{$_('training.program_empty')}</p>
        {:else}
          <p class="lw-hint">{$_('training.select_program')}</p>
        {/if}
      {/if}
    </div>
  </Sheet>

  <!-- Template info preview sheet — shows the contents of a workout
       template (exercise list with target sets/reps/weight, superset
       grouping pills) without loading it into the diary. Equivalent to
       NutriTrace's meal/recipe info-button → contents sheet on the Foods
       picker. The "Load Workout" CTA at the bottom hands off to the
       existing loadTemplate() flow. -->
  <Sheet open={templateInfo != null}
    title={templateInfo ? templateInfo.name : ''}
    on:close={() => templateInfo = null}>
    {#if templateInfo}
      <div class="tpl-info-body">
        {#if templateInfo.day_label}
          <div class="tpl-info-meta">{templateInfo.day_label}</div>
        {/if}
        {#if (templateInfo.exercises || []).length === 0}
          <p class="lw-empty" style="padding:24px 0">{$_('training.template_empty')}</p>
        {:else}
          <div class="tpl-info-list">
            {#each templateInfo.exercises as ex, i}
              {@const prevSsId = i > 0 ? templateInfo.exercises[i - 1]?.superset_id : null}
              {@const showSsHeader = ex.superset_id && ex.superset_id !== prevSsId}
              {#if showSsHeader}
                <div class="tpl-info-ss-header">
                  <span class="material-symbols-rounded" style="font-size:14px">link</span>
                  {$_('superset_card.superset')}
                </div>
              {/if}
              <div class="tpl-info-row" class:in-superset={!!ex.superset_id}>
                <span class="tpl-info-row-num">{i + 1}</span>
                <div class="tpl-info-row-text">
                  <span class="tpl-info-row-name">{ex.exercise_name}</span>
                  <span class="tpl-info-row-target">{_fmtTplExerciseTarget(ex)}</span>
                  {#if ex.notes}<span class="tpl-info-row-notes">{ex.notes}</span>{/if}
                </div>
              </div>
            {/each}
          </div>
        {/if}
        <button class="btn btn-primary tpl-info-cta"
          on:click={loadFromInfo}
          disabled={!(templateInfo.exercises || []).length}>
          <span class="material-symbols-rounded" style="font-size:18px">play_arrow</span>
          {$_('diary_extra.load_workout')}
        </button>
      </div>
    {/if}
  </Sheet>

  <!-- Workout actions sheet -->
  <ActionSheet
    bind:open={showWorkoutActions}
    title={$_('statistics.hm_workout')}
    actions={workoutActions}
    on:select={handleWorkoutAction}
    on:cancel={() => showWorkoutActions = false}
  />

  <!-- Replace vs start-new-session choice (issue #76) — the loadTemplate
       confirm gate, shown whenever the current day already has exercises. -->
  <ActionSheet
    bind:open={showReplaceOrNewSession}
    title={replaceOrNewSessionTitle}
    actions={replaceOrNewSessionActions}
    on:select={_handleReplaceOrNewSessionChoice}
    on:cancel={_cancelReplaceOrNewSession}
  />

  <!-- Add menu (issue #76) — the + FAB / header button's own small menu:
       Add Exercise (today's existing single action) or Add Workout
       (opens Load Workout, surfacing "start a new session" somewhere
       more discoverable than only the ⋮ overflow menu). -->
  <!-- Hold timer for timed sets (issue #89). Lives here rather than in
       App.svelte because its result is applied by this page's exercise
       cards; the store keeps it running if you navigate away. -->
  <HoldTimer on:goToDate={(e) => goToDiaryDate(e.detail)} />

<SetVideoSheet
  bind:open={videoSheetOpen}
  exercise={videoSheetExercise}
  workoutId={$todayLog?.id ?? null}
  online={$offlineState.online !== false}
  on:attached={() => loadSetMedia($currentDate)} />

<SetVideoPlayer
  bind:open={playerOpen}
  media={playerMedia}
  subtitle={playerSubtitle}
  on:deleted={onClipDeleted} />

  <ActionSheet
    bind:open={showAddMenu}
    title={$_('diary_extra.add_menu_title')}
    actions={addMenuActions}
    on:select={handleAddMenuChoice}
    on:cancel={() => showAddMenu = false}
  />

  <!-- Per-exercise action sheet (superset actions) -->
  <ActionSheet
    bind:open={exActionsOpen}
    title={exActionsTitle}
    actions={exActionsList}
    on:select={handleExAction}
    on:cancel={() => exActionsOpen = false}
  />

  <!-- How long to rest for one exercise -->
  <ActionSheet
    bind:open={restSheetOpen}
    title={$_('training.rest_time_for', { values: { name: restSheetEx?.exercise_name || '' } })}
    actions={restSheetActions}
    on:select={(e) => restPerExercise.update(cur => withOwnRest(cur, restSheetEx.exercise_id, e.detail.value))}
  />

  <!-- Join existing superset picker -->
  <Sheet bind:open={joinPickerOpen} title={$_('workout_editor_ss.add_to_superset')}>
    <div class="ss-picker-body">
      <p class="ss-picker-hint">{$_('workout_editor_ss.join_hint')}</p>
      {#each existingSupersets as ss}
        <button class="ss-option" on:click={() => handleJoinSs(ss.id)}>
          <span class="material-symbols-rounded ss-option-icon">link</span>
          <div class="ss-option-info">
            <span class="ss-option-count">{$_('diary_extra.exercise_count', { values: { count: ss.names.length } })}</span>
            <span class="ss-option-names">{ss.names.join(' · ')}</span>
          </div>
        </button>
      {/each}
    </div>
  </Sheet>

  <!-- Create new superset: pick companions -->
  <Sheet bind:open={newSsPickerOpen} title={$_('workout_editor_ss.create_superset')}>
    <div class="ss-picker-body">
      <p class="ss-picker-hint">
        {$_('workout_editor_ss.create_hint', { values: { name: exercises[exActionsIdx]?.exercise_name || '' } })}
      </p>
      <div class="ss-pick-list">
        {#each exercises as ex, i}
          {#if i !== exActionsIdx && !(ex.superset_id != null && ex.superset_size > 1)}
            <label class="ss-pick-row">
              <input type="checkbox" bind:group={newSsPicks} value={i} />
              <span class="ss-pick-name">{ex.exercise_name}</span>
            </label>
          {/if}
        {/each}
      </div>
      <button class="btn btn-primary ss-confirm" disabled={newSsPicks.length === 0} on:click={handleCreateSs}>
        {$_('workout_editor_ss.create_confirm', { values: { count: newSsPicks.length + 1 } })}
      </button>
    </div>
  </Sheet>

  <!-- Calendar date picker (NutriTrace-style portal sheet) -->
  {#if showDatePicker}
    <!-- svelte-ignore a11y-click-events-have-key-events -->
    <!-- svelte-ignore a11y-no-static-element-interactions -->
    <div use:portal class="dp-backdrop" use:closeOnBack={() => showDatePicker = false}
      in:fade={{ duration: 180 }} out:fade={{ duration: 140 }}
      on:click={() => showDatePicker = false}>
      <div class="dp-sheet"
        in:fly={{ y: 60, duration: 260, easing: cubicOut }}
        out:fly={{ y: 60, duration: 180 }}
        on:click|stopPropagation>
        <div class="dp-handle"></div>
        <div class="dp-nav">
          <button class="btn-icon dp-nav-btn" on:click={calPrevMonth}>
            <span class="material-symbols-rounded">chevron_left</span>
          </button>
          <div class="dp-month-year">
            <button class="dp-month-btn" on:click={() => { showMonthPicker = !showMonthPicker; showYearPicker = false; }}>
              {calMonthName}<span class="material-symbols-rounded" style="font-size:14px;vertical-align:middle;margin-left:2px">{showMonthPicker ? 'expand_less' : 'expand_more'}</span>
            </button>
            <button class="dp-year-btn" on:click={() => { showYearPicker = !showYearPicker; showMonthPicker = false; }}>
              {calYear}<span class="material-symbols-rounded" style="font-size:14px;vertical-align:middle;margin-left:2px">{showYearPicker ? 'expand_less' : 'expand_more'}</span>
            </button>
          </div>
          <button class="btn-icon dp-nav-btn" on:click={calNextMonth}>
            <span class="material-symbols-rounded">chevron_right</span>
          </button>
        </div>

        {#if showYearPicker}
          <div class="dp-year-grid">
            {#each yearRange as y}
              <button class="dp-yr-btn" class:dp-yr-sel={y === calYear} on:click={() => calPickYear(y)}>{y}</button>
            {/each}
          </div>
        {:else if showMonthPicker}
          <div class="dp-month-grid">
            {#each monthNames($locale) as m, i}
              <button class="dp-mo-btn" class:dp-mo-sel={i === calMonth} on:click={() => calPickMonth(i)}>{m}</button>
            {/each}
          </div>
        {:else}
          <div class="dp-grid">
            {#each DAY_LABELS as d}<div class="dp-dh">{d}</div>{/each}
            {#each Array(calFirstDay) as _}<div></div>{/each}
            {#each Array(calDaysInMonth) as _, i}
              {@const day = i + 1}
              {@const dateStr = `${calYear}-${String(calMonth+1).padStart(2,'0')}-${String(day).padStart(2,'0')}`}
              {@const hasUnread = unreadFeedbackDates.has(dateStr)}
              <!-- Each check reads this cell's own dateStr. They used to call
                   helpers that worked the month out inside, which the calendar
                   never re-ran when the arrows changed month: the workout dots
                   stayed on the first month's days (issue #125). -->
              {@const excusedDay = excusedDateSet.has(dateStr) ? excusedByDate.get(dateStr) : null}
              <button class="dp-day"
                class:dp-today={dateStr === localDateStr()}
                class:dp-sel={dateStr === $currentDate}
                class:dp-has-workout={activeDateSet.has(dateStr)}
                class:dp-has-feedback={hasUnread}
                class:dp-excused={!!excusedDay}
                title={excusedDay ? excuseLabel(excusedDay.reason) : undefined}
                on:click={() => calPickDay(day)}
              >
                {day}
                {#if activeDateSet.has(dateStr)}<span class="dp-dot"></span>{/if}
                {#if excusedDay}<span class="dp-dot dp-dot-excused"><span class="sr-only">{excuseLabel(excusedDay.reason)}</span></span>{/if}
                {#if hasUnread}<span class="dp-dot dp-dot-feedback"></span>{/if}
              </button>
            {/each}
          </div>
          <!-- What the marks mean, once there's more than one kind. -->
          {#if excusedDateSet.size > 0}
            <div class="dp-legend" aria-hidden="true">
              <span class="dp-legend-item"><span class="dp-dot"></span>{$_('excused.legend_workout')}</span>
              <span class="dp-legend-item"><span class="dp-dot dp-dot-excused"></span>{$_('excused.legend_excused')}</span>
            </div>
          {/if}
        {/if}
      </div>
    </div>
  {/if}
</div>

<ExcuseDaySheet bind:open={showExcuseSheet} date={$currentDate} current={excusedHere}
  coachSees={!!$coachingState?.as_client}
  dateLabel={_longDate($currentDate)} saving={excuseSaving}
  on:save={saveExcuse} on:remove={(e) => removeExcuse(e.detail.date)} />
<BodyStats bind:open={showBodyStats} />
<GymTools bind:open={showGymTools} />

<!-- Coach Feedback Inbox — list every note the member's coach has left.
     Tapping a row marks that specific row seen and jumps to the workout's
     date. "Mark All Seen" clears the inbox without navigating. -->
<Sheet open={showCoachInbox} on:close={() => showCoachInbox = false} title={$_('coaching.sheets.coach_feedback')}>
  <div class="inbox-sheet">
    {#if !inboxLoading && inboxRows.some(r => !r.seen_by_member_at)}
      <div class="inbox-toolbar">
        <button class="btn-link" on:click={markAllInboxSeen}>{$_('diary_extra.mark_all_seen')}</button>
      </div>
    {/if}
    {#if inboxLoading}
      <div class="inbox-empty">{$_('common.loading')}</div>
    {:else if inboxRows.length === 0}
      <div class="inbox-empty">{$_('training.no_feedback')}</div>
    {:else}
      {#each inboxRows as r (r.id)}
        <button class="inbox-row" class:unread={!r.seen_by_member_at}
                on:click={() => inboxOpenDate(r)}>
          <span class="material-symbols-rounded inbox-icon">comment</span>
          <div class="inbox-body">
            <span class="inbox-title">
              {r.trainer_name || $_('settings.users.new_coach')} ·
              {new Date(r.workout_date + 'T12:00:00').toLocaleDateString(dateLocale($locale), { weekday: 'short', month: 'short', day: 'numeric' })}
              {#if r.exercise_name} · {r.exercise_name}{/if}
            </span>
            <span class="inbox-note">{r.note}</span>
            <span class="inbox-time">{relInboxTime(r.updated_at)}</span>
          </div>
          {#if !r.seen_by_member_at}<span class="inbox-dot" aria-hidden="true"></span>{/if}
        </button>
      {/each}
    {/if}
  </div>
</Sheet>
<WorkoutSummary bind:open={showSummary} workout={$todayLog} prCount={prCountToday} streak={streakCount} onDurationChange={handleSummaryDurationChange} />
<ExerciseInfoSheet bind:open={infoSheetOpen} exerciseId={infoSheetExerciseId} exerciseName={infoSheetExerciseName} on:replace={handleInfoReplace} />

<style>
  .page {
    min-height: 100dvh;
    background: var(--bg);
    padding-bottom: calc(var(--nav-h) + var(--safe-bottom) + var(--mini-player-h, 0px) + 80px);
  }

  /* Pull-to-refresh indicator. Lives above the page header at translate
     Y=0 (out of view), the touch handler shifts it down based on pull
     distance. .refreshing locks it at 60px while loading completes. */
  .ptr-indicator {
    position: fixed;
    top: var(--safe-top, 0);
    left: 50%;
    width: 36px; height: 36px;
    border-radius: 50%;
    background: var(--surface-1); border: 1px solid var(--border);
    box-shadow: 0 2px 8px rgba(0,0,0,0.3);
    display: flex; align-items: center; justify-content: center;
    color: var(--accent);
    z-index: 200;
    pointer-events: none;
    transition: transform 0.15s ease-out, opacity 0.15s ease-out;
  }
  .ptr-indicator.refreshing {
    transition: transform 0.3s ease-out;
  }
  .ptr-indicator .material-symbols-rounded { font-size: 20px; transition: transform 0.08s linear; }
  .ptr-indicator .spin { animation: ptr-spin 0.8s linear infinite; }
  @keyframes ptr-spin { to { transform: rotate(360deg); } }

  /* Action icons fixed at top-right, same level as hamburger */
  :global(.diary-topbar-actions) {
    position: fixed;
    top: calc(var(--safe-top, 0px) + 10px);
    right: 12px;
    z-index: 41;
    display: flex;
    align-items: center;
    gap: 2px;
    pointer-events: all;
  }
  /* Touch screens: 4px apart, so each button's tap area (.tap) reaches 44px
     across without taking its neighbor's. */
  @media (pointer: coarse) {
    :global(.diary-topbar-actions) { gap: 4px; }
    :global(.diary-topbar-actions .btn-icon) { --tap-w: 44px; }
  }

  /* Sticky date sub-bar — sits directly below the page-header.
     Compact (banner-off) header: page-top + 10 (pad-top) + ~40 (h1)
                                + 0 (pad-bottom, removed) = page-top + 50.
     Banner-on: extra 60px for the illustration's padding-bottom. */
  /* Sticky-top wrapper — pins the page header and the date sub-bar
     together as one block so the date row doesn't drift relative to
     the header during scroll. The nested .page-header is forced to
     static (!important to override base.css's .page-header sticky
     rule) so it doesn't double-stick inside this container. */
  .diary-sticky-top {
    position: sticky;
    top: 0;
    z-index: 20;
    background: var(--bg);
  }
  :global(.diary-sticky-top .page-header) {
    position: static !important;
    top: auto !important;
    z-index: auto !important;
  }
  .date-nav {
    background: var(--glass-surface);
    backdrop-filter: blur(20px); -webkit-backdrop-filter: blur(20px);
    border-bottom: 1px solid var(--border);
    padding: 6px var(--page-px);
    display: flex; align-items: center; justify-content: space-between;
    gap: 4px;
  }
  .nav-btn {
    width: 32px; height: 32px;
    border-radius: var(--radius-md);
    background: var(--surface-2); border: 1px solid var(--border);
    display: flex; align-items: center; justify-content: center;
    cursor: pointer; color: var(--text-2);
    transition: all var(--dur-fast);
    flex-shrink: 0;
  }
  .nav-btn .material-symbols-rounded { font-size: 20px; }
  .nav-btn:active { transform: scale(0.92); }

  .date-center {
    display: flex; flex-direction: column; align-items: center; gap: 1px;
    flex: 1; min-width: 0;
  }
  .date-btn {
    flex: 1;
    display: flex; flex-direction: column; align-items: center;
    background: none; border: none; cursor: pointer;
    gap: 1px;
  }
  .date-label {
    display: flex; flex-direction: column; align-items: center; gap: 0;
    background: none; border: none; cursor: pointer; color: var(--accent);
    padding: 0;
  }
  .date-text { font-size: 17px; font-weight: 700; color: var(--accent); line-height: 1.15; }
  .date-sub  { font-size: 12px; color: var(--text-3); line-height: 1.1; }

  .today-pill {
    display: inline-flex; align-items: center; gap: 3px;
    padding: 1px 8px 1px 5px;
    border-radius: var(--radius-full);
    background: var(--accent-dim);
    border: 1px solid var(--accent);
    color: var(--accent);
    font-size: 10px; font-weight: 700;
    cursor: pointer;
    transition: all var(--dur-fast);
  }
  .today-pill:active { transform: scale(0.95); }
  .today-pill-icon { font-size: 12px; }

  /* Streak chip — small motivational pill near the date showing
     consecutive training days. Hides at 0-1 (no streak to flex yet). */
  .streak-chip {
    display: inline-flex; align-items: center; gap: 3px;
    padding: 2px 8px;
    border-radius: var(--radius-full);
    background: color-mix(in srgb, #ff7a00 16%, transparent);
    border: 1px solid color-mix(in srgb, #ff7a00 35%, transparent);
    color: #ff7a00;
    font-size: 11px; font-weight: 700;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }

  .nav-right {
    display: flex; align-items: center; gap: 6px;
  }

  /* Workout name bar */
  .workout-name-bar {
    display: flex; align-items: center; gap: 8px;
    padding: 8px var(--page-px);
    background: var(--accent-dim);
    border-bottom: 1px solid var(--border);
  }
  .wn-icon { font-size: 18px; color: var(--accent); }
  .wn-text { font-size: 13px; font-weight: 600; color: var(--accent); }

  /* Session switcher (issue #76) — only rendered once a date has more
     than one session, so a single-session day's layout is unaffected. */
  .session-tabs {
    display: flex; align-items: center; gap: 6px;
    padding: 8px var(--page-px) 0;
    overflow-x: auto;
  }
  /* One visual pill per session: the wrap carries the pill's border/
     background, the switch button and delete "x" inside it are both
     borderless/transparent so there's no seam between them. */
  .session-tab-wrap {
    display: flex; align-items: center;
    border: 1px solid var(--border);
    border-radius: 999px;
    background: var(--surface-1);
    flex: 0 0 auto;
    overflow: hidden;
  }
  .session-tab-wrap.active {
    background: var(--accent-dim);
    border-color: var(--accent);
  }
  .session-tab {
    display: flex; align-items: center; gap: 4px;
    padding: 6px 4px 6px 12px;
    border: none;
    background: transparent;
    color: var(--text-2);
    font-size: 12px; font-weight: 600;
    white-space: nowrap;
  }
  .session-tab-wrap.active .session-tab { color: var(--accent); }
  .session-tab-name {
    max-width: 140px; overflow: hidden; text-overflow: ellipsis;
  }
  .session-tab-check { font-size: 14px; color: var(--accent); }
  .session-tab-delete {
    display: flex; align-items: center; justify-content: center;
    width: 22px; height: 22px;
    margin-right: 4px;
    border: none; border-radius: 50%;
    background: transparent;
    color: var(--text-3);
    flex: 0 0 auto;
  }
  .session-tab-wrap.active .session-tab-delete { color: var(--accent); }
  .session-tab-delete:hover { background: var(--danger); color: #fff; }
  .session-tab-delete .material-symbols-rounded { font-size: 14px; }
  .session-tab-add {
    display: flex; align-items: center; justify-content: center;
    padding: 6px 8px;
    border: 1px solid var(--border);
    border-radius: 999px;
    background: var(--surface-1);
    color: var(--text-2);
    flex: 0 0 auto;
  }
  .session-tab-add .material-symbols-rounded { font-size: 16px; }

  .summary-bar {
    position: relative;
    display: flex; align-items: center; justify-content: space-between;
    gap: 12px;
    padding: 10px var(--page-px);
    background: var(--surface-1);
    border-bottom: 1px solid var(--border);
    overflow: hidden;
    /* Each stat shrinks proportionally instead of pushing past the edges. */
  }
  .summary-bar > .stat {
    flex: 0 1 auto; min-width: 0;
  }
  .summary-bar .stat-val {
    font-weight: 700; color: var(--text-1);
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }
  .summary-bar .stat-label {
    color: var(--text-3); font-size: 12px;
  }
  /* On narrow phones the row was hitting both edges, clipping "23/27 Sets"
     on the left and crowding the timer pill on the right. Tighten the gap,
     hide the descriptive stat labels (icons + values still tell the story),
     and let the timer button sit at the right edge without being squashed. */
  @media (max-width: 480px) {
    .summary-bar { gap: 6px; padding: 10px 10px; }
    .summary-bar .stat-label { display: none; }
    .summary-bar .stat-icon { font-size: 18px; }
    .summary-bar .stat-val { font-size: 14px; }
  }
  /* Accent-colored horizontal fill behind the stats that grows with set
     completion — turns the stat row into a subtle "progress bar". */
  .sb-fill {
    position: absolute; top: 0; left: 0; bottom: 0;
    background: linear-gradient(
      90deg,
      color-mix(in srgb, var(--accent) 14%, transparent),
      color-mix(in srgb, var(--accent) 22%, transparent)
    );
    border-right: 1px solid color-mix(in srgb, var(--accent) 40%, transparent);
    transition: width 0.3s ease;
    pointer-events: none;
    z-index: 0;
  }
  .summary-bar.done .sb-fill {
    background: linear-gradient(
      90deg,
      color-mix(in srgb, var(--success, #2FD66F) 16%, transparent),
      color-mix(in srgb, var(--success, #2FD66F) 24%, transparent)
    );
    border-right-color: color-mix(in srgb, var(--success, #2FD66F) 50%, transparent);
  }
  .summary-bar > .stat,
  .summary-bar > :not(.sb-fill) { position: relative; z-index: 1; }
  .stat { display: flex; align-items: center; gap: 6px; }

  /* "Now doing" pill */
  .now-strip {
    display: flex; align-items: center; gap: 10px;
    width: calc(100% - var(--page-px) * 2);
    margin: 10px var(--page-px) 0;
    padding: 10px 14px;
    background: color-mix(in srgb, var(--accent) 14%, var(--surface-1));
    border: 1px solid color-mix(in srgb, var(--accent) 50%, transparent);
    border-radius: var(--radius-md);
    color: var(--text-1);
    font-family: inherit; text-align: left;
    cursor: pointer;
    transition: transform var(--dur-fast), background var(--dur-fast);
  }
  .now-strip:hover  { background: color-mix(in srgb, var(--accent) 20%, var(--surface-1)); }
  .now-strip:active { transform: scale(0.99); }
  .now-icon {
    font-size: 22px; color: var(--accent); flex-shrink: 0;
    background: var(--surface-1); border-radius: 50%;
    padding: 2px;
  }
  .now-info { flex: 1; display: flex; flex-direction: column; gap: 1px; min-width: 0; }
  .now-label {
    font-size: 9px; font-weight: 800; letter-spacing: 0.08em; text-transform: uppercase;
    color: var(--accent);
  }
  .now-exercise {
    font-size: 14px; font-weight: 700; color: var(--text-1);
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  }
  .now-set {
    font-size: 12px; font-weight: 700; color: var(--accent);
    padding: 3px 10px; border-radius: var(--radius-full);
    background: color-mix(in srgb, var(--accent) 18%, transparent);
    flex-shrink: 0;
    font-variant-numeric: tabular-nums;
  }
  .now-chev { color: var(--accent); opacity: 0.6; flex-shrink: 0; }
  .stat-icon { font-size: 18px; color: var(--accent); }
  .stat-val  { font-size: 15px; font-weight: 700; color: var(--text-1); }
  .stat-label { font-size: 12px; color: var(--text-3); }

  /* Wake lock toggle */
  .wake-toggle {
    width: 36px; height: 36px;
    border-radius: var(--radius-md);
    background: var(--surface-2); border: 1px solid var(--border);
    display: flex; align-items: center; justify-content: center;
    cursor: pointer; color: var(--text-3);
    transition: all var(--dur-fast);
    flex-shrink: 0;
  }
  .wake-toggle .material-symbols-rounded { font-size: 20px; }
  .wake-toggle.active {
    background: var(--accent-dim);
    border-color: var(--accent);
    color: var(--accent);
  }
  .wake-toggle:active { transform: scale(0.92); }

  .exercise-list { padding: 12px var(--page-px); display: flex; flex-direction: column; gap: 12px; }

  /* Inline workout title */
  .workout-title-row { padding: 8px var(--page-px) 0; display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
  .week-chip {
    flex-shrink: 0;
    padding: 3px 10px;
    background: var(--accent-dim); color: var(--accent);
    border-radius: var(--radius-full);
    font-size: 12px; font-weight: 800; white-space: nowrap;
    font-variant-numeric: tabular-nums;
  }
  .workout-title {
    display: inline-flex; align-items: center; gap: 6px;
    background: none; border: none; cursor: pointer;
    color: var(--text-1); font-size: 18px; font-weight: 700;
    padding: 4px 8px; margin-left: -8px;
    border-radius: var(--radius-sm);
    letter-spacing: -0.01em;
    font-family: inherit;
    transition: background var(--dur-fast);
  }
  .workout-title:hover { background: var(--surface-2); }
  .title-edit-icon { font-size: 14px; color: var(--text-3); opacity: 0.5; transition: opacity var(--dur-fast); }
  .workout-title:hover .title-edit-icon { opacity: 1; color: var(--accent); }
  .workout-title-input {
    width: 100%;
    background: var(--surface-2); border: 1px solid var(--accent);
    border-radius: var(--radius-sm);
    padding: 6px 10px;
    color: var(--text-1); font-size: 18px; font-weight: 700;
    outline: none; font-family: inherit;
    letter-spacing: -0.01em;
  }

  /* Session progress strip — sits under coach-banner / rest-timer, above exercises */
  .progress-strip {
    margin: 6px var(--page-px) 0;
    padding: 10px 14px;
    background: var(--surface-1);
    border: 1px solid var(--border);
    border-radius: var(--radius-lg);
    display: flex; flex-direction: column; gap: 10px;
  }
  .progress-strip.done { border-color: var(--success); background: linear-gradient(135deg, color-mix(in srgb, var(--success) 10%, transparent), var(--surface-1)); }
  .ps-bar { height: 4px; background: var(--surface-2); border-radius: var(--radius-full); overflow: hidden; }
  .ps-fill {
    height: 100%;
    background: linear-gradient(90deg, var(--accent), var(--accent-2));
    border-radius: var(--radius-full);
    transition: width var(--dur-base) var(--ease-out);
    box-shadow: 0 0 10px var(--accent-dim);
  }
  .progress-strip.done .ps-fill { background: var(--success); box-shadow: 0 0 10px color-mix(in srgb, var(--success) 40%, transparent); }
  .ps-stats { display: flex; align-items: center; gap: 10px; }
  .ps-stat { flex: 1; display: flex; flex-direction: column; align-items: center; gap: 2px; min-width: 0; }
  .ps-val { font-size: 15px; font-weight: 700; color: var(--text-1); font-variant-numeric: tabular-nums; white-space: nowrap; }
  .ps-label { font-size: 10px; font-weight: 600; color: var(--text-3); text-transform: uppercase; letter-spacing: 0.06em; }
  .ps-sep { width: 1px; height: 24px; background: var(--border); flex-shrink: 0; }

  /* Finish workout button — prominent end-of-list CTA */
  .finish-btn {
    display: flex; align-items: center; justify-content: center; gap: 8px;
    width: 100%; padding: 16px;
    background: linear-gradient(135deg, var(--accent), var(--accent-2));
    border: none; border-radius: var(--radius-lg);
    color: var(--accent-text, #fff); font-size: 15px; font-weight: 700;
    cursor: pointer;
    transition: transform var(--dur-fast), box-shadow var(--dur-fast);
    box-shadow: 0 4px 14px color-mix(in srgb, var(--accent) 35%, transparent);
    letter-spacing: 0.01em;
  }
  .finish-btn:hover { transform: translateY(-1px); box-shadow: 0 6px 18px color-mix(in srgb, var(--accent) 45%, transparent); }
  .finish-btn:active { transform: translateY(0) scale(0.99); }
  .finish-btn .material-symbols-rounded { font-size: 20px; }
  .finish-btn.reopen {
    background: var(--surface-1);
    color: var(--success);
    border: 1px solid var(--success);
    box-shadow: 0 0 0 1px color-mix(in srgb, var(--success) 18%, transparent);
  }
  .finish-text { flex: 1; text-align: left; }
  .finish-sub { font-size: 11px; font-weight: 500; opacity: 0.8; white-space: nowrap; }

  /* Drag-to-reorder wrapper (desktop — mobile uses the up/down arrows) */
  .drag-group { transition: opacity var(--dur-fast), transform var(--dur-fast); }
  .drag-group.dragging { opacity: 0.5; transform: scale(0.98); }
  .drag-group.drag-over {
    position: relative;
  }
  .drag-group.drag-over::before {
    content: '';
    position: absolute;
    left: 0; right: 0; top: -6px;
    height: 3px;
    background: linear-gradient(90deg, var(--accent), var(--accent-2));
    border-radius: var(--radius-full);
    box-shadow: 0 0 10px var(--accent-dim);
  }

  /* Per-exercise coach feedback inline below the card */
  .ex-feedback {
    display: flex; align-items: flex-start; gap: 6px;
    margin: 6px 0 4px;
    padding: 8px 10px;
    background: color-mix(in srgb, var(--accent) 8%, transparent);
    border-left: 3px solid var(--accent);
    border-radius: var(--radius-sm);
  }
  .ex-feedback-text { flex: 1; min-width: 0; font-size: 13px; color: var(--text-1); line-height: 1.4; white-space: pre-wrap; }
  .ex-feedback-text strong { color: var(--accent); font-weight: 700; margin-right: 2px; }
  .ex-feedback-target { color: var(--text-2); font-weight: 600; }
  :global(.ex-feedback-body) { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 6px; }
  :global(.ex-feedback-time) { font-size: 11px; color: var(--text-3); }

  /* Reply controls — marked :global() so SupersetCard inherits them
     without re-declaring. Shared by per-exercise + workout-level UI. */
  :global(.reply-edit) { display: flex; flex-direction: column; gap: 6px; margin-top: 2px; }
  :global(.reply-input) {
    width: 100%;
    background: var(--surface-1); border: 1px solid var(--border);
    border-radius: var(--radius-sm); padding: 8px 10px;
    color: var(--text-1); font-size: 13px; font-family: inherit;
    outline: none; resize: vertical; min-height: 50px;
  }
  :global(.reply-input:focus) { border-color: var(--accent); }
  :global(.reply-actions) { display: flex; justify-content: flex-end; gap: 6px; align-items: center; }
  :global(.reply-link) {
    background: none; border: none; cursor: pointer;
    color: var(--text-2); font-size: 12px; font-weight: 600;
    padding: 4px 8px; border-radius: var(--radius-sm); font-family: inherit;
  }
  :global(.reply-link:hover) { color: var(--text-1); background: var(--surface-2); }
  :global(.reply-link.danger) { color: var(--danger); }
  :global(.reply-link.danger:hover) { background: color-mix(in srgb, var(--danger) 12%, transparent); }
  :global(.reply-save) {
    background: var(--accent); color: var(--accent-text);
    border: none; cursor: pointer;
    font-size: 12px; font-weight: 700;
    padding: 6px 12px; border-radius: var(--radius-sm); font-family: inherit;
  }
  :global(.reply-save:disabled) { opacity: 0.5; cursor: not-allowed; }
  :global(.reply-save.flashed),
  :global(.btn.flashed),
  :global(.wd-feedback-save.flashed) {
    background: var(--success) !important;
    color: white !important;
    transition: background 0.15s ease;
  }
  :global(.reply-save.flashed .material-symbols-rounded),
  :global(.btn.flashed .material-symbols-rounded),
  :global(.wd-feedback-save.flashed .material-symbols-rounded) {
    animation: check-pop 0.4s ease-out;
  }
  @keyframes check-pop {
    0% { transform: scale(0); }
    60% { transform: scale(1.2); }
    100% { transform: scale(1); }
  }
  :global(.reply-add) {
    display: inline-flex; align-items: center; gap: 4px;
    background: none; border: 1px dashed var(--border);
    color: var(--text-2); font-size: 12px; font-weight: 600;
    padding: 4px 10px; border-radius: var(--radius-sm); cursor: pointer;
    align-self: flex-start; font-family: inherit;
  }
  :global(.reply-add:hover) { color: var(--accent); border-color: var(--accent); }
  /* Member's reply bubble — right-aligned + accent-tinted so the coach
     note (left, accent border) + member reply read as a conversation
     instead of two stacked records. Indent from the left to leave
     room for the visual offset. */
  :global(.my-reply) {
    display: flex; align-items: center; gap: 6px;
    background: color-mix(in srgb, var(--accent) 14%, transparent);
    border: 1px solid color-mix(in srgb, var(--accent) 35%, transparent);
    border-radius: var(--radius-md);
    border-bottom-right-radius: 4px;
    padding: 8px 12px;
    margin-left: 32px;  /* shifts the bubble right so it sits opposite the coach's note */
    font-size: 12px; color: var(--text-1);
    cursor: pointer; text-align: left; font-family: inherit;
  }
  :global(.my-reply-label) { font-weight: 700; color: var(--accent); flex-shrink: 0; }
  :global(.my-reply-text) { flex: 1; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  :global(.my-reply-edit-icon) { font-size: 14px; color: var(--text-3); flex-shrink: 0; }
  :global(.my-reply:hover) { background: color-mix(in srgb, var(--accent) 22%, transparent); }

  /* Diary header action — coach feedback inbox button + unread badge */
  .diary-header-action {
    margin-left: auto;
    position: relative;
    background: var(--surface-2); border: 1px solid var(--border);
    border-radius: var(--radius-md);
    padding: 6px 10px;
    min-height: 40px;  /* the row's 40px tap target, same as the hamburger and the strip */
    color: var(--text-2); cursor: pointer;
    display: flex; align-items: center; gap: 4px;
  }
  .diary-header-action:hover { color: var(--accent); border-color: var(--accent); }
  /* Full strength like its neighbors, not dimmed as in the header: a dim
     icon in this row reads as disabled. The icon and badge carry unread. */
  .diary-topbar-coach { position: relative; }
  .diary-topbar-badge {
    position: absolute; top: -6px; right: -2px;  /* stays inside the 2px gap */
    min-width: 18px; height: 18px; padding: 0 4px;
    box-sizing: border-box;
    border-radius: var(--radius-full);
    border: 2px solid var(--bg);
    background: var(--accent); color: white;
    font-size: 10px; font-weight: 700; line-height: 14px;
    text-align: center;
    pointer-events: none;
  }
  /* Only the first .diary-header-action needs the margin-left:auto to
     push the button group to the right; subsequent siblings sit next
     to it with a small gap. */
  .diary-header-action ~ .diary-header-action { margin-left: 6px; }
  /* Accent variant for the Add-exercise header button so it reads as
     the primary action in the group; the Coach Feedback button stays
     in its default surface-2 look next to it. */
  .diary-header-add { color: var(--accent); }
  .diary-header-add:hover { background: var(--accent-dim); }
  .diary-header-action.dim { opacity: 0.55; }
  .diary-header-action.dim:hover { opacity: 1; }
  .diary-header-badge {
    background: var(--accent); color: white;
    font-size: 11px; font-weight: 700;
    padding: 1px 7px; border-radius: var(--radius-full);
    line-height: 1.4; min-width: 18px; text-align: center;
  }

  /* Coach feedback inbox sheet */
  .inbox-sheet { display: flex; flex-direction: column; gap: 4px; padding: 4px 0 12px; }
  .inbox-empty { padding: 24px; text-align: center; color: var(--text-3); font-size: 13px; }
  .inbox-toolbar { display: flex; justify-content: flex-end; padding: 0 8px 4px; }
  .btn-link {
    background: none; border: none; cursor: pointer;
    color: var(--accent); font-size: 12px; font-weight: 600;
    padding: 4px 8px; border-radius: var(--radius-sm);
  }
  .btn-link:hover { background: var(--accent-dim); }
  .inbox-row {
    display: flex; align-items: flex-start; gap: 10px;
    width: 100%; padding: 12px 14px;
    background: none; border: none; cursor: pointer; text-align: left;
    border-radius: var(--radius-md);
    transition: background var(--dur-fast);
  }
  .inbox-row:hover { background: var(--surface-2); }
  .inbox-row.unread { background: color-mix(in srgb, var(--accent) 8%, transparent); }
  .inbox-icon { color: var(--accent); font-size: 20px; flex-shrink: 0; margin-top: 2px; }
  .inbox-body { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 3px; }
  .inbox-title { font-size: 13px; font-weight: 600; color: var(--text-1); }
  .inbox-note { font-size: 13px; color: var(--text-2); line-height: 1.35; white-space: pre-wrap; }
  .inbox-time { font-size: 11px; color: var(--text-3); }
  .inbox-dot {
    width: 8px; height: 8px; border-radius: 50%;
    background: var(--accent); flex-shrink: 0; margin-top: 6px;
  }

  /* Calendar picker — unread coach-feedback dot rendered alongside the
     existing workout dot, but in the accent color to differentiate. */
  .dp-day { position: relative; }
  .dp-dot-feedback {
    background: var(--accent) !important;
    transform: translateX(8px);  /* sit next to the workout dot, not on top */
  }

  /* Avatar chip — small circular bubble used next to coach / member
     notes + replies so the conversation feels human, not system-y.
     :global() so SupersetCard renders with the same styling. */
  :global(.avatar-chip) {
    width: 28px; height: 28px;
    border-radius: 50%;
    display: inline-flex; align-items: center; justify-content: center;
    flex-shrink: 0;
    font-size: 12px; font-weight: 700;
    overflow: hidden;
    background: var(--accent-dim); color: var(--accent);
  }
  :global(.avatar-chip.sm) { width: 22px; height: 22px; font-size: 10px; }
  :global(.avatar-chip.coach) { background: var(--accent-dim); color: var(--accent); }
  :global(.avatar-chip.member) {
    background: color-mix(in srgb, var(--text-2) 18%, transparent);
    color: var(--text-2);
  }
  :global(.avatar-chip img) {
    width: 100%; height: 100%; object-fit: cover; border-radius: 50%;
  }

  /* Coach feedback banner (workout-level) */
  .coach-feedback-banner {
    display: flex; align-items: flex-start; gap: 12px;
    margin: 10px var(--page-px) 0;
    padding: 12px 14px;
    background: color-mix(in srgb, var(--accent) 10%, transparent);
    border: 1px solid color-mix(in srgb, var(--accent) 35%, transparent);
    border-radius: var(--radius-lg);
  }
  .coach-feedback-icon { font-size: 22px; color: var(--accent); flex-shrink: 0; margin-top: 1px; }
  .coach-feedback-body { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 4px; }
  .coach-feedback-head {
    font-size: 12px; font-weight: 700; letter-spacing: 0.04em;
    text-transform: uppercase; color: var(--text-3);
    display: flex; align-items: center; gap: 4px; flex-wrap: wrap;
  }
  .coach-feedback-time { font-weight: 600; text-transform: none; letter-spacing: 0; }
  .coach-feedback-note { font-size: 14px; color: var(--text-1); line-height: 1.4; white-space: pre-wrap; }

  /* Suggested-by-coach undated prescriptions */
  .suggested-section {
    margin: 10px var(--page-px) 0;
    background: var(--surface-1);
    border: 1px solid var(--border);
    border-radius: var(--radius-lg);
    overflow: hidden;
  }
  .suggested-head {
    display: flex; align-items: center; gap: 8px;
    padding: 12px 14px;
    font-size: 12px; font-weight: 700; letter-spacing: 0.05em;
    text-transform: uppercase; color: var(--text-3);
    border-bottom: 1px solid var(--border);
  }
  .suggested-icon { font-size: 18px; color: var(--accent); }
  .suggested-row {
    display: flex; align-items: center; gap: 12px;
    width: 100%; padding: 12px 14px;
    background: none; border: none; cursor: pointer;
    text-align: left;
    border-bottom: 1px solid var(--border);
  }
  .suggested-row:last-child { border-bottom: none; }
  .suggested-row:hover { background: var(--surface-2); }
  .suggested-body { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
  .suggested-title { font-size: 14px; font-weight: 600; color: var(--text-1); }
  .suggested-sub { font-size: 12px; color: var(--text-3); }
  .suggested-chev { color: var(--text-3); flex-shrink: 0; }

  /* Coach prescription banner */
  .coach-banner {
    display: flex; align-items: center; gap: 12px;
    margin: 10px var(--page-px) 0;
    padding: 12px 14px;
    background: linear-gradient(135deg, var(--accent-dim), transparent);
    border: 1px solid var(--accent);
    border-radius: var(--radius-lg);
  }
  .coach-banner.loaded { border-color: var(--success); background: linear-gradient(135deg, color-mix(in srgb, var(--success) 14%, transparent), transparent); }
  .coach-icon { font-size: 22px; color: var(--accent); flex-shrink: 0; }
  .coach-banner.loaded .coach-icon { color: var(--success); }
  .coach-body { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
  .coach-title { font-size: 13px; color: var(--text-1); line-height: 1.4; }
  .coach-title strong { font-weight: 700; }
  .coach-notes { font-size: 12px; color: var(--text-3); line-height: 1.3; font-style: italic; }
  .coach-btn { height: 36px; padding: 0 16px; font-size: 13px; flex-shrink: 0; }
  .coach-answer { display: flex; gap: 8px; flex-shrink: 0; margin-left: auto; }
  /* Asking: the buttons go under the title when there isn't room beside it. */
  .coach-banner.asking { flex-wrap: wrap; }
  .coach-banner.asking .coach-body { min-width: min(180px, 100%); }
  .suggested-row.asking { cursor: default; flex-wrap: wrap; }
  .suggested-row.asking:hover { background: none; }
  .coach-loaded-chip {
    display: inline-flex; align-items: center; gap: 4px;
    padding: 5px 10px; border-radius: var(--radius-full);
    background: color-mix(in srgb, var(--success) 16%, transparent);
    color: var(--success); font-size: 11px; font-weight: 700;
    text-transform: uppercase; letter-spacing: 0.04em; flex-shrink: 0;
  }

  .empty-state {
    text-align: center;
    padding: 48px 24px;
    color: var(--text-3);
  }
  .empty-icon { font-size: 56px; color: var(--accent-dim); display: block; margin: 0 auto 16px; }
  .empty-state h3 { font-size: 20px; font-weight: 700; color: var(--text-2); margin: 0 0 8px; }
  .empty-state p { font-size: 14px; margin: 0 0 20px; }
  .empty-actions { display: flex; gap: 10px; justify-content: center; flex-wrap: wrap; }
  .empty-actions button { display: flex; align-items: center; gap: 6px; padding: 12px 20px; font-size: 14px; }
  .empty-actions .material-symbols-rounded { font-size: 20px; }

  /* Quick-start cards on the empty state. Three cards stacked
     (active program / coach pick / last workout), each tappable and
     visually distinct from the manual Add Exercise / Smart Add buttons. */
  .quick-starts {
    width: 100%;
    display: flex; flex-direction: column; gap: 8px;
    margin: 8px 0 20px;
  }
  .quick-card {
    display: flex; flex-direction: column; gap: 4px;
    width: 100%; padding: 14px 16px;
    background: var(--surface-1); border: 1px solid var(--border);
    border-radius: var(--radius-lg);
    cursor: pointer; text-align: left;
    transition: background var(--dur-fast), transform var(--dur-fast), border-color var(--dur-fast);
    font-family: inherit;
  }
  .quick-card:hover { background: var(--surface-2); border-color: var(--accent); }
  .quick-card:active { transform: scale(0.98); }
  .quick-card.coach { border-color: color-mix(in srgb, var(--accent) 30%, var(--border)); background: color-mix(in srgb, var(--accent) 4%, var(--surface-1)); }
  .qc-tag {
    font-size: 10px; font-weight: 700;
    letter-spacing: 0.06em; text-transform: uppercase;
    color: var(--accent);
  }
  .qc-title { font-size: 15px; font-weight: 700; color: var(--text-1); }
  .qc-meta  { font-size: 12px; color: var(--text-3); }

  .recent-section { width: 100%; margin-top: 20px; }
  .recent-label {
    font-size: 11px; font-weight: 700; text-transform: uppercase;
    letter-spacing: 0.06em; color: var(--text-3);
    display: block; text-align: left; margin-bottom: 8px;
  }
  .recent-card {
    display: flex; align-items: center; justify-content: space-between;
    width: 100%; padding: 12px 14px;
    background: var(--surface-1); border: 1px solid var(--border);
    border-radius: var(--radius-md); cursor: pointer;
    text-align: left; margin-bottom: 6px;
    transition: background var(--dur-fast);
  }
  .recent-card:hover { background: var(--surface-2); }
  .recent-info { display: flex; flex-direction: column; gap: 2px; }
  .recent-name { font-size: 14px; font-weight: 600; color: var(--text-1); }
  .recent-meta { font-size: 12px; color: var(--text-3); }

  /* Cardio slot lives outside the workout container so it renders on
     rest days too. Uses the same horizontal padding (--page-px) the
     workout region uses so the cardio card always lines up with
     exercise cards left and right. Full viewport width otherwise —
     the earlier max-width cap caused inconsistent alignment against
     full-width exercise cards. */
  .cardio-slot {
    padding: 16px var(--page-px) 0;
    box-sizing: border-box;
  }

  .notes-card {
    background: var(--surface-1); border: 1px solid var(--border);
    border-radius: var(--radius-lg); padding: 12px;
  }
  .notes-input {
    width: 100%; background: none; border: none; color: var(--text-1);
    font-size: 14px; resize: none; outline: none; font-family: inherit;
  }
  .notes-input::placeholder { color: var(--text-3); }

  .notes-trigger {
    display: inline-flex; align-items: center; gap: 6px;
    width: fit-content; padding: 8px 14px;
    background: none; border: 1px dashed var(--border);
    border-radius: var(--radius-md);
    color: var(--text-3); font-size: 12px; font-weight: 600;
    cursor: pointer; font-family: inherit;
    transition: color var(--dur-fast), border-color var(--dur-fast);
    align-self: flex-start;
  }
  .notes-trigger:hover { color: var(--accent); border-color: var(--accent); }
  .notes-trigger .material-symbols-rounded { font-size: 16px; }

  /* FABs */
  .fab-group {
    position: fixed;
    bottom: calc(var(--nav-h) + var(--safe-bottom) + var(--mini-player-h, 0px) + 16px);
    right: 16px;
    display: flex; flex-direction: column; gap: 10px;
    z-index: 30;
  }
  /* When user has dragged to a custom spot, inline style takes over. The
     `.positioned` class strips the default bottom/right anchors so the
     inline left/top values apply cleanly. */
  .fab-group.positioned { bottom: auto; right: auto; }
  .fab {
    width: 56px; height: 56px;
    border-radius: 50%;
    border: none;
    display: flex; align-items: center; justify-content: center;
    box-shadow: var(--shadow-lg);
    cursor: grab;
    touch-action: none;
    user-select: none;
    -webkit-user-select: none;
    transition: transform var(--dur-fast) var(--ease-spring);
  }
  .fab:active { cursor: grabbing; }
  .fab:active { transform: scale(0.9); }
  .fab .material-symbols-rounded { font-size: 24px; }
  .fab-primary { background: var(--accent); color: var(--accent-text); }
  .fab-primary .material-symbols-rounded { font-size: 28px; }
  .fab-secondary {
    width: 44px; height: 44px;
    background: var(--surface-1); border: 1px solid var(--border);
    color: var(--accent);
  }
  .fab-secondary .material-symbols-rounded { font-size: 22px; }

  /* Load Workout sheet */
  .load-workout { padding: 4px 0 8px; }
  .lw-title { font-size: 20px; font-weight: 700; color: var(--text-1); margin: 0 0 16px; }

  .lw-programs {
    display: flex; gap: 6px; overflow-x: auto; scrollbar-width: none;
    padding-bottom: 12px; margin-bottom: 4px;
  }
  .lw-programs::-webkit-scrollbar { display: none; }
  .lw-program-btn {
    display: flex; align-items: center; gap: 6px;
    white-space: nowrap; padding: 8px 16px;
    border-radius: var(--radius-full);
    background: var(--surface-2); border: 1px solid var(--border);
    color: var(--text-2); font-size: 13px; font-weight: 600;
    cursor: pointer; flex-shrink: 0;
    transition: all var(--dur-fast);
  }
  .lw-program-btn.active { background: var(--accent-dim); border-color: var(--accent); color: var(--accent); }
  .lw-active-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--accent); }

  /* Current plan week + repeat/regress controls (issue #13) */
  .lw-week-bar {
    display: flex; align-items: center; gap: 8px;
    margin: 0 0 12px; padding: 6px 8px;
    background: var(--surface-2); border: 1px solid var(--border);
    border-radius: var(--radius-md);
  }
  .lw-week-label { flex: 1; text-align: center; font-size: 14px; font-weight: 700; color: var(--text-1); }
  .lw-week-nav {
    width: 32px; height: 32px; padding: 0; flex-shrink: 0;
    display: flex; align-items: center; justify-content: center;
    background: var(--surface-1); border: 1px solid var(--border);
    border-radius: var(--radius-sm); color: var(--text-1); cursor: pointer;
  }
  .lw-week-nav:disabled { opacity: 0.35; cursor: default; }
  .lw-week-nav .material-symbols-rounded { font-size: 20px; }
  .lw-week-auto {
    flex-shrink: 0; padding: 6px 10px;
    background: var(--surface-1); border: 1px solid var(--border);
    border-radius: var(--radius-sm); color: var(--text-2);
    font-size: 12px; font-weight: 700; font-family: inherit; cursor: pointer;
  }
  .lw-week-auto:hover { color: var(--text-1); border-color: var(--text-3); }
  .lw-week-paused {
    display: flex; align-items: center; justify-content: center; gap: 4px;
    margin: -6px 0 12px; font-size: 12px; color: var(--text-3);
  }
  .lw-week-paused .material-symbols-rounded { font-size: 15px; color: var(--excused); }

  .lw-templates {
    display: flex; flex-direction: column; gap: 4px;
    max-height: 50dvh; overflow-y: auto;
  }
  /* Restored to original full-width single-button row. The earlier
     wrapper-with-sibling-info-button refactor introduced an intrinsic-
     width bug on desktop PWA where the row failed to stretch across
     the sheet panel. The info button now lives INSIDE the same flex
     row as a clickable badge — same visual placement, simpler layout. */
  .lw-template {
    display: flex; align-items: center; gap: 12px;
    padding: 12px;
    background: var(--surface-1); border: 1px solid var(--border);
    border-radius: var(--radius-md);
    cursor: pointer; width: 100%; text-align: left;
    transition: background var(--dur-fast);
  }
  .lw-template:hover { background: var(--surface-2); }
  .lw-template:active { transform: scale(0.99); }
  .lw-tpl-info-badge {
    flex-shrink: 0;
    width: 32px; height: 32px;
    border-radius: var(--radius-sm);
    display: flex; align-items: center; justify-content: center;
    color: var(--text-3);
    cursor: pointer;
    transition: background var(--dur-fast), color var(--dur-fast);
  }
  .lw-tpl-info-badge:hover {
    background: var(--surface-2); color: var(--accent);
  }
  .lw-tpl-info-badge .material-symbols-rounded { font-size: 20px; }
  .lw-tpl-num {
    width: 28px; height: 28px; border-radius: var(--radius-sm);
    background: var(--accent-dim); color: var(--accent);
    font-size: 12px; font-weight: 700;
    display: flex; align-items: center; justify-content: center;
    flex-shrink: 0;
  }
  .lw-tpl-info { flex: 1; display: flex; flex-direction: column; gap: 2px; min-width: 0; }
  .lw-tpl-name { font-size: 14px; font-weight: 600; color: var(--text-1); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .lw-tpl-meta { font-size: 12px; color: var(--text-3); }
  .lw-tpl-arrow { color: var(--text-3); font-size: 20px; }

  .lw-loading, .lw-empty, .lw-hint { text-align: center; padding: 24px 16px; color: var(--text-3); font-size: 14px; }

  /* Template-info preview sheet (info-button → contents). */
  .tpl-info-body { padding: 4px 4px 12px; display: flex; flex-direction: column; gap: 12px; }
  .tpl-info-meta {
    font-size: 11px; font-weight: 700; letter-spacing: 0.08em;
    text-transform: uppercase; color: var(--text-3);
    padding: 0 4px;
  }
  .tpl-info-list { display: flex; flex-direction: column; gap: 4px; }
  .tpl-info-ss-header {
    display: flex; align-items: center; gap: 4px;
    font-size: 10px; font-weight: 700; letter-spacing: 0.08em;
    text-transform: uppercase; color: var(--accent);
    padding: 8px 8px 2px;
  }
  .tpl-info-row {
    display: flex; align-items: flex-start; gap: 10px;
    padding: 10px 12px;
    background: var(--surface-1);
    border: 1px solid var(--border);
    border-radius: var(--radius-md);
  }
  .tpl-info-row.in-superset { border-left: 3px solid var(--accent); }
  .tpl-info-row-num {
    flex-shrink: 0; width: 22px; height: 22px; border-radius: 50%;
    background: var(--accent-dim); color: var(--accent);
    font-size: 11px; font-weight: 700;
    display: flex; align-items: center; justify-content: center;
  }
  .tpl-info-row-text { flex: 1; display: flex; flex-direction: column; gap: 2px; min-width: 0; }
  .tpl-info-row-name {
    font-size: 14px; font-weight: 600; color: var(--text-1);
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  }
  .tpl-info-row-target {
    font-size: 12px; color: var(--text-3);
    font-variant-numeric: tabular-nums;
  }
  .tpl-info-row-notes {
    font-size: 11px; color: var(--text-3); font-style: italic;
  }
  .tpl-info-cta {
    width: 100%; height: 44px;
    display: inline-flex; align-items: center; justify-content: center; gap: 6px;
    font-size: 14px; font-weight: 600;
    margin-top: 4px;
  }
  .tpl-info-cta:disabled { opacity: 0.5; cursor: default; }

  .spin { animation: spin 1s linear infinite; }
  @keyframes spin { to { transform: rotate(360deg); } }

  /* ── Calendar date picker ────────────────────────────────────────── */
  .dp-backdrop { position: fixed; inset: 0; z-index: 200; background: rgba(0,0,0,0.5); display: flex; align-items: flex-end; }
  /* Never taller than the screen, and never up under the status bar (same as NutriTrace #228). */
  .dp-sheet { background: var(--surface-1); border-radius: var(--radius-xl) var(--radius-xl) 0 0; width: 100%; max-width: 600px; margin: 0 auto; padding-bottom: var(--safe-bottom); max-height: min(90dvh, calc(100dvh - var(--safe-top) - 8px)); overflow-y: auto; overscroll-behavior: contain; }
  .dp-handle { width: 36px; height: 4px; background: var(--border); border-radius: 2px; margin: 10px auto 0; }
  .dp-nav { display: flex; align-items: center; justify-content: space-between; padding: 12px 8px 8px; }
  .dp-nav-btn { color: var(--text-2); }
  .dp-nav-btn:disabled { opacity: 0.3; cursor: default; }
  .dp-month-year { display: flex; align-items: center; gap: 6px; }
  .dp-month-btn { font-size: 16px; font-weight: 700; color: var(--text-1); background: var(--surface-2); border: none; cursor: pointer; border-radius: var(--radius-sm); padding: 2px 8px; display: flex; align-items: center; transition: background var(--dur-fast); }
  .dp-month-btn:hover { background: var(--surface-3); }
  .dp-year-btn { font-size: 16px; font-weight: 700; color: var(--accent); background: var(--accent-dim); border: none; cursor: pointer; border-radius: var(--radius-sm); padding: 2px 8px; display: flex; align-items: center; transition: background var(--dur-fast); }
  .dp-year-btn:hover { background: color-mix(in srgb, var(--accent) 20%, transparent); }
  .dp-year-grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 4px; padding: 4px 8px 8px; max-height: 220px; overflow-y: auto; }
  .dp-yr-btn { padding: 8px 4px; font-size: 14px; font-weight: 500; border-radius: var(--radius-sm); background: none; border: none; cursor: pointer; color: var(--text-1); transition: background var(--dur-fast); text-align: center; }
  .dp-yr-btn:hover { background: var(--surface-2); }
  .dp-yr-btn.dp-yr-sel { background: var(--accent); color: #fff; font-weight: 700; }
  .dp-month-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 4px; padding: 4px 8px 8px; }
  .dp-mo-btn { padding: 10px 4px; font-size: 14px; font-weight: 500; border-radius: var(--radius-sm); background: none; border: none; cursor: pointer; color: var(--text-1); transition: background var(--dur-fast); text-align: center; }
  .dp-mo-btn:hover { background: var(--surface-2); }
  .dp-mo-btn.dp-mo-sel { background: var(--accent); color: #fff; font-weight: 700; }
  .dp-grid { display: grid; grid-template-columns: repeat(7, 1fr); gap: 2px; padding: 0 8px 4px; }
  .dp-dh { text-align: center; font-size: 11px; font-weight: 600; color: var(--text-3); padding: 4px 0; }
  .dp-day { aspect-ratio: 1; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 2px; font-size: 14px; border-radius: var(--radius-full); background: none; border: none; cursor: pointer; color: var(--text-1); transition: background var(--dur-fast); -webkit-tap-highlight-color: transparent; position: relative; }
  .dp-day:hover:not(:disabled) { background: var(--surface-2); }
  .dp-day.dp-today { color: var(--accent); font-weight: 700; }
  .dp-day.dp-sel { background: var(--accent) !important; color: #fff; font-weight: 600; }
  .dp-dot { width: 4px; height: 4px; border-radius: 50%; background: var(--accent); flex-shrink: 0; }
  .dp-day.dp-sel .dp-dot { background: #fff; }
  /* Excused (issue #121): a ring, not a dot, so it never reads as a
     workout whatever the accent; selected, it turns white like the dot. */
  .dp-dot.dp-dot-excused { width: 6px; height: 6px; background: transparent; border: 1.5px solid var(--excused); box-sizing: border-box; }
  .dp-day.dp-sel .dp-dot.dp-dot-excused { background: transparent; border-color: #fff; }
  .dp-legend { display: flex; justify-content: center; gap: 16px; padding: 4px 8px 12px; font-size: 12px; color: var(--text-3); }
  .dp-legend-item { display: inline-flex; align-items: center; gap: 6px; }

  /* ── Superset picker ─────────────────────────────────────────────── */
  .ss-picker-body { display: flex; flex-direction: column; gap: 12px; padding: 8px 0 16px; }
  .ss-picker-hint { font-size: 13px; color: var(--text-3); margin: 0; }
  .ss-option {
    display: flex; align-items: center; gap: 12px; width: 100%;
    padding: 12px 14px; background: var(--surface-2); border: 1px solid var(--border);
    border-radius: var(--radius-md); cursor: pointer; text-align: left;
    transition: all var(--dur-fast);
  }
  .ss-option:hover { background: var(--accent-dim); border-color: var(--accent); }
  .ss-option-icon { color: var(--accent); font-size: 20px; }
  .ss-option-info { flex: 1; display: flex; flex-direction: column; gap: 2px; min-width: 0; }
  .ss-option-count { font-size: 13px; font-weight: 600; color: var(--text-1); }
  .ss-option-names { font-size: 12px; color: var(--text-3); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .ss-pick-list { display: flex; flex-direction: column; gap: 4px; max-height: 40vh; overflow-y: auto; }
  .ss-pick-row {
    display: flex; align-items: center; gap: 10px;
    padding: 10px 12px; background: var(--surface-2); border-radius: var(--radius-md);
    cursor: pointer; transition: background var(--dur-fast);
  }
  .ss-pick-row:hover { background: var(--surface-3); }
  .ss-pick-row input[type=checkbox] { width: 18px; height: 18px; accent-color: var(--accent); cursor: pointer; }
  .ss-pick-name { font-size: 14px; color: var(--text-1); }
  .ss-confirm { width: 100%; height: 44px; justify-content: center; margin-top: 4px; }

  /* Planning badge for future-date workouts */
  .planning-badge {
    display: flex; align-items: center; gap: 8px;
    margin: 12px var(--page-px) 0;
    padding: 10px 14px;
    background: var(--accent-dim);
    border: 1px solid var(--accent);
    border-radius: var(--radius-md);
    font-size: 13px; font-weight: 500; color: var(--accent);
  }
  .planning-badge .material-symbols-rounded { font-size: 18px; }

  /* An excused day (issue #121): calm, not an alert. The slate of
     --excused on the left edge and the reason's icon say what the day is;
     the actions stay quiet text buttons. */
  .excused-banner {
    display: flex; align-items: flex-start; gap: 12px;
    margin: 12px var(--page-px) 0;
    padding: 12px 12px 12px 14px;
    background: color-mix(in srgb, var(--excused) 10%, var(--surface-1));
    border: 1px solid color-mix(in srgb, var(--excused) 35%, var(--border));
    border-left: 3px solid var(--excused);
    border-radius: var(--radius-md);
  }
  .excused-icon { font-size: 22px; color: var(--excused); flex-shrink: 0; margin-top: 1px; }
  .excused-body { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 3px; }
  .excused-title { font-size: 14px; font-weight: 700; color: var(--text-1); line-height: 1.35; }
  .excused-note { font-size: 13px; color: var(--text-2); line-height: 1.4; white-space: pre-wrap; overflow-wrap: anywhere; }
  .excused-sub { font-size: 12px; color: var(--text-3); line-height: 1.35; }
  .excused-actions { display: flex; gap: 2px; flex-shrink: 0; margin: -4px -4px 0 0; }
  .excused-btn {
    min-height: 32px; padding: 0 10px;
    border-radius: var(--radius-sm);
    font-size: 13px; font-weight: 600; color: var(--text-2);
    background: transparent;
    transition: background var(--dur-fast) var(--ease-out), color var(--dur-fast) var(--ease-out);
  }
  .excused-btn:hover:not(:disabled) { background: color-mix(in srgb, var(--excused) 16%, transparent); color: var(--text-1); }
  .excused-btn:focus-visible { outline: 2px solid var(--excused); outline-offset: 1px; }
  .excused-btn:disabled { opacity: 0.5; }
  /* Narrow: the actions go under the text rather than squeezing it. */
  @media (max-width: 360px) {
    .excused-banner { flex-wrap: wrap; }
    .excused-actions { width: 100%; justify-content: flex-end; margin: 0; }
  }
  .excused-empty-icon { color: color-mix(in srgb, var(--excused) 45%, transparent); }
  .excused-title.muted { color: var(--text-2); font-weight: 600; }
  .excuse-link {
    display: flex; align-items: center; gap: 6px;
    margin: 14px auto 0; padding: 8px 12px; min-height: 40px;
    border-radius: var(--radius-sm);
    background: transparent; color: var(--text-2);
    font-size: 14px; font-weight: 600;
  }
  .excuse-link .material-symbols-rounded { font-size: 18px; color: var(--excused); }
  .excuse-link:hover { background: var(--surface-2); color: var(--text-1); }
  .excuse-link:focus-visible { outline: 2px solid var(--excused); outline-offset: 2px; }

  /* ────────────────────────────────────────────────────────────────
     Diary large-screen layout (>=1280px, non-forced-mobile).

     Phase 1 shell: three-column grid — session HUD (left, summary +
     now-strip), main content (center, exercise list + banners +
     notes + cardio), program context (right, active-program +
     today's plan + session stats + Load Workout).

     Mobile default: .diary-body is a plain block; the right rail is
     display:none; DOM order is unchanged so summary-bar / coach-
     banner / workout-title / now-strip / exercise-list stack exactly
     as before.

     The whole desktop grid is opt-out via the existing
     force-mobile-layout toggle (Settings → Appearance → "Force
     Mobile Layout") so a user on a wide screen can revert to the
     phone-shaped diary if they prefer it.
     ──────────────────────────────────────────────────────────────── */

  /* Rail hidden by default on mobile — its content lives only on the
     desktop shell. Rail-card styles are shared so the same tokens
     work if we ever expose the rail on tablet later. */
  .diary-right-rail { display: none; }
  .rail-edge-tab    { display: none; }
  .rail-title       { display: none; }
  .hud-title        { display: none; }
  .hud-empty-card   { display: none; }
  .hud-notes-card   { display: none; }
  .hud-finish-btn   { display: none; }
  .rail-card {
    background: var(--surface-1);
    border: 1px solid var(--border);
    border-radius: var(--radius-md);
    padding: 12px 14px;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .rail-card-head {
    display: flex;
    align-items: center;
    gap: 8px;
    color: var(--text-1);
    font-weight: 600;
    font-size: 13px;
  }
  .rail-card-head .material-symbols-rounded {
    font-size: 18px;
    color: var(--accent);
  }
  .rail-card-title { flex: 1; min-width: 0; }
  .rail-card-meta {
    font-size: 12px;
    color: var(--text-3);
  }
  .rail-card-count {
    font-size: 11px;
    font-weight: 600;
    color: var(--text-3);
    padding: 2px 6px;
    background: var(--surface-2);
    border-radius: 999px;
  }
  /* 7-day peek: dow letter on top, day-of-month, then completion dot.
     Today gets a subtle ring; completed days fill the dot with accent. */
  .rail-week-strip {
    display: grid;
    grid-template-columns: repeat(7, 1fr);
    gap: 4px;
  }
  .rail-week-day {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 3px;
    padding: 6px 2px 5px;
    background: transparent;
    border: 1px solid transparent;
    border-radius: 6px;
    cursor: pointer;
    color: var(--text-2);
    transition: background var(--dur-fast), border-color var(--dur-fast);
  }
  .rail-week-day:hover { background: var(--surface-2); }
  .rail-week-day.today { border-color: color-mix(in srgb, var(--accent) 55%, transparent); }
  .rail-week-day.done  { color: var(--text-1); }
  .rail-week-dow {
    font-size: 10px;
    letter-spacing: 0.05em;
    text-transform: uppercase;
    color: var(--text-3);
  }
  .rail-week-dom { font-size: 13px; font-weight: 600; }
  .rail-week-dot {
    width: 6px; height: 6px; border-radius: 50%;
    background: var(--surface-2);
    border: 1px solid var(--border);
  }
  .rail-week-dot.on {
    background: var(--accent);
    border-color: var(--accent);
  }
  /* Excused (issue #121): an outlined ring in --excused, beside the filled
     accent of a trained day and the plain dot of a rest day. */
  .rail-week-dot.excused {
    background: transparent;
    border: 1.5px solid var(--excused);
  }
  .rail-week-day.excused { color: var(--text-1); }
  /* Recent workouts list — three most-recent completed sessions. */
  .rail-recent-list { display: flex; flex-direction: column; gap: 2px; }
  .rail-recent-row {
    display: flex;
    align-items: baseline;
    gap: 8px;
    padding: 6px 8px;
    margin: 0 -8px;
    background: transparent;
    border: none;
    border-radius: 6px;
    cursor: pointer;
    text-align: left;
    transition: background var(--dur-fast);
  }
  .rail-recent-row:hover { background: var(--surface-2); }
  .rail-recent-date {
    font-size: 11px;
    color: var(--text-3);
    min-width: 44px;
    flex-shrink: 0;
  }
  .rail-recent-name {
    font-size: 13px;
    color: var(--text-1);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    min-width: 0;
    flex: 1;
  }
  .rail-card-body { display: flex; flex-direction: column; gap: 4px; }
  .rail-plan-name { font-size: 14px; font-weight: 500; color: var(--text-1); }
  .rail-plan-sub  { font-size: 12px; color: var(--text-3); }
  .rail-stats {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(60px, 1fr));
    gap: 8px;
    margin-top: 2px;
  }
  .rail-stat {
    display: flex;
    flex-direction: column;
    gap: 2px;
    align-items: flex-start;
  }
  .rail-stat-val {
    font-size: 18px;
    font-weight: 700;
    color: var(--text-1);
    line-height: 1.1;
  }
  .rail-stat-div {
    font-size: 13px;
    font-weight: 500;
    color: var(--text-3);
  }
  .rail-stat-label {
    font-size: 11px;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: var(--text-3);
  }
  .rail-action {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    padding: 10px 14px;
    background: color-mix(in srgb, var(--accent) 15%, transparent);
    color: var(--accent);
    border: 1px solid color-mix(in srgb, var(--accent) 40%, transparent);
    border-radius: var(--radius-md);
    font-size: 13px;
    font-weight: 500;
    cursor: pointer;
    transition: background var(--dur-fast);
  }
  .rail-action:hover { background: color-mix(in srgb, var(--accent) 25%, transparent); }
  .rail-action .material-symbols-rounded { font-size: 18px; }

  /* Gated on the room available, not a 1280px viewport. The override below
     drops the third column where there is not room for it. */
  @media all {
    /* Three-column shell. Two wrapper divs (.diary-hud-col and
       .diary-main-col) plus the .diary-right-rail sibling are the
       three grid children — each is a single cell so heights don't
       bleed between columns. */
    :global(html.wide-content) .diary-body {
      display: grid;
      /* Center takes all remaining width — the earlier max-width:1440px
         cap centred the grid and left dead margins on wide monitors.
         Center's own content (exercise-list) still reads well because
         individual cards inside cap themselves at their component
         level; letting the column grow just kills the outer margins. */
      grid-template-columns: 280px minmax(720px, 1fr) 340px;
      gap: 24px;
      align-items: start;
      padding: 0 var(--page-px);
      box-sizing: border-box;
    }
    /* Left column — session HUD wrapper. Sticks with the user as the
       center column scrolls so the timer + now-doing stay visible. */
    :global(html.wide-content) .diary-body > .diary-hud-col {
      grid-column: 1;
      display: flex;
      flex-direction: column;
      gap: 10px;
      position: sticky;
      top: calc(var(--page-top, var(--safe-top)) + 130px + var(--hamburger-row, 0px));
      align-self: start;
    }
    :global(html.wide-content) .diary-body > .diary-hud-col > .summary-bar,
    :global(html.wide-content) .diary-body > .diary-hud-col > .now-strip {
      margin: 0;
      width: 100%;
    }
    /* HUD title — mirrors the right rail's .rail-title look so the
       two columns read as one system. */
    :global(html.wide-content) .diary-body > .diary-hud-col > .hud-title {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 0 4px 4px;
    }
    :global(html.wide-content) .diary-body > .diary-hud-col > .hud-title > .hud-title-text {
      font-size: 11px;
      font-weight: 600;
      letter-spacing: 0.08em;
      text-transform: uppercase;
      color: var(--text-3);
    }
    /* Summary-bar becomes a proper vertical HUD card in the left
       column — stat grid on top, timer + wake-lock as a footer row.
       Uses the same surface + border tokens the rail cards use so
       the left column visually matches the right. */
    :global(html.wide-content) .diary-body > .diary-hud-col > .summary-bar {
      display: grid;
      grid-template-columns: 1fr 1fr;
      grid-auto-rows: min-content;
      gap: 14px 12px;
      align-items: start;
      padding: 14px;
      background: var(--surface-1);
      border: 1px solid var(--border);
      border-radius: var(--radius-md);
    }
    :global(html.wide-content) .diary-body > .diary-hud-col > .summary-bar > .sb-fill {
      /* Hide the horizontal fill sliver in the vertical HUD layout —
         the sets stat below already communicates progress. */
      display: none;
    }
    :global(html.wide-content) .diary-body > .diary-hud-col > .summary-bar > .stat {
      display: flex;
      flex-direction: column;
      align-items: flex-start;
      gap: 2px;
      min-width: 0;
    }
    :global(html.wide-content) .diary-body > .diary-hud-col > .summary-bar > .stat > .stat-icon {
      display: none;
    }
    :global(html.wide-content) .diary-body > .diary-hud-col > .summary-bar > .stat > .stat-val {
      font-size: 20px;
      font-weight: 700;
      line-height: 1.1;
      color: var(--text-1);
    }
    :global(html.wide-content) .diary-body > .diary-hud-col > .summary-bar > .stat > .stat-label {
      font-size: 11px;
      text-transform: uppercase;
      letter-spacing: 0.06em;
      color: var(--text-3);
      display: inline;
    }
    /* Timer + wake-lock as a footer row spanning both columns. */
    :global(html.wide-content) .diary-body > .diary-hud-col > .summary-bar > :global(.workout-timer) {
      grid-column: 1 / -1;
      justify-self: start;
    }
    :global(html.wide-content) .diary-body > .diary-hud-col > .summary-bar > .wake-toggle {
      grid-column: 1 / -1;
      justify-self: end;
      margin-top: -32px;
    }
    /* Center column — the actual training content. Plain flex stack. */
    :global(html.wide-content) .diary-body > .diary-main-col {
      grid-column: 2;
      min-width: 0;
      display: flex;
      flex-direction: column;
      gap: 0;
    }
    /* Kill the page-px horizontal padding on center-col children —
       the grid gap already handles spacing. Otherwise every card
       is double-padded and drifts right. */
    :global(html.wide-content) .diary-body > .diary-main-col > .exercise-list,
    :global(html.wide-content) .diary-body > .diary-main-col > .cardio-slot {
      padding-left: 0;
      padding-right: 0;
    }
    :global(html.wide-content) .diary-body > .diary-main-col > .workout-title-row,
    :global(html.wide-content) .diary-body > .diary-main-col > .coach-banner,
    :global(html.wide-content) .diary-body > .diary-main-col > .coach-feedback-banner,
    :global(html.wide-content) .diary-body > .diary-main-col > .suggested-section,
    :global(html.wide-content) .diary-body > .diary-main-col > .cardio-slot,
    :global(html.wide-content) .diary-body > .diary-main-col > .excused-banner,
    :global(html.wide-content) .diary-body > .diary-main-col > .planning-badge {
      margin-left: 0;
      margin-right: 0;
    }
    /* When the rail is hidden via _railMode, drop the third column
       so the center column reclaims that width. The rail aside itself
       is not rendered in hidden mode. */
    :global(html.wide-content) .diary-body.rail-hidden {
      grid-template-columns: 280px minmax(0, 1fr);
    }
    /* Right column — program context rail. Pinned mode is portaled
       to document.body so position:fixed resolves against the viewport
       (not against .page-transition, which has will-change:transform
       and breaks fixed positioning for descendants). JS keeps the
       aside aligned to the grid column via --diary-rail-top /
       --diary-rail-left / --diary-rail-width set on the aside itself
       (custom properties don't inherit across a portal). Grid still
       reserves the 340px column because its track size is explicit,
       so the center column doesn't reflow when the aside leaves flow. */
    :global(html.wide-content) .diary-right-rail {
      display: flex;
      flex-direction: column;
      gap: 12px;
      position: fixed;
      top: calc(var(--page-top, var(--safe-top)) + var(--diary-rail-top, 130px) + var(--hamburger-row, 0px));
      left: var(--diary-rail-left, auto);
      width: var(--diary-rail-width, 340px);
      z-index: 5;
      max-height: calc(100vh
        - var(--page-top, var(--safe-top))
        - var(--diary-rail-top, 130px)
        - 10px
        - var(--hamburger-row, 0px)
        - var(--nav-h, 0px)
        - var(--bottom-overlays, 0px)
        - var(--safe-bottom, 0px));
      overflow-y: auto;
      scrollbar-width: thin;
      scrollbar-color: var(--border) transparent;
      padding-right: 4px;
    }
    :global(html.wide-content) .diary-right-rail::-webkit-scrollbar { width: 8px; }
    :global(html.wide-content) .diary-right-rail::-webkit-scrollbar-track { background: transparent; }
    :global(html.wide-content) .diary-right-rail::-webkit-scrollbar-thumb {
      background: var(--border);
      border-radius: var(--radius-full);
    }
    :global(html.wide-content) .diary-right-rail::-webkit-scrollbar-thumb:hover { background: var(--text-3); }
    /* Widgets keep natural size; rail scrolls internally when the
       stack exceeds max-height. :global(*) because widget component
       roots (BodyStatsWidget, GymTools) don't carry Diary's scoping
       hash, so an un-globalized `> *` would miss. */
    :global(html.wide-content) .diary-right-rail > :global(*) { flex-shrink: 0; }
    /* Overlay variant: same widget stack, positioned as a fixed
       slide-in on the viewport's right edge instead of tracking the
       grid column. Sits above page content, doesn't dim the
       background (widgets are additive, not a modal task). */
    :global(html.wide-content) .diary-right-rail-overlay {
      top: calc(var(--page-top, var(--safe-top)) + 60px + var(--hamburger-row, 0px));
      right: 12px;
      /* As tall as its cards, and never into the bottom nav or the rest
         and hold timers (the pinned rail's max-height leaves the same room). */
      bottom: auto;
      left: auto;
      width: 380px;
      max-width: calc(100vw - 24px);
      z-index: 40;
      background: var(--surface-1);
      border: 1px solid var(--border);
      border-radius: var(--radius-lg);
      box-shadow: 0 20px 50px -20px rgba(0,0,0,0.35);
      padding: 12px;
      overflow-y: auto;
      max-height: calc(100dvh - var(--page-top, var(--safe-top)) - 60px - var(--hamburger-row, 0px)
        - 12px - var(--nav-bar-h, 0px) - var(--safe-bottom, 0px) - var(--bottom-overlays, 0px));
      align-self: auto;
      animation: rail-slide-in 200ms ease-out;
    }
    @keyframes rail-slide-in {
      from { transform: translateX(24px); opacity: 0; }
      to   { transform: translateX(0);    opacity: 1; }
    }
    @media (prefers-reduced-motion: reduce) {
      :global(html.wide-content) .diary-right-rail-overlay { animation: none; }
    }
    /* Rail title bar — tiny "Overview" label + collapse button that
       drops the rail into the fixed edge tab. Sits above the first
       card in the sticky column. */
    /* Rail title bar — matches NT verbatim so both apps read as one
       system. Tiny "Overview" label on the left; pin/hide/close
       controls on the right. */
    :global(html.wide-content) .rail-title {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 2px 4px 4px;
    }
    :global(html.wide-content) .rail-title-text {
      font-size: 12px;
      font-weight: 600;
      color: var(--text-3);
      text-transform: uppercase;
      letter-spacing: 0.08em;
    }
    :global(html.wide-content) .rail-title-actions {
      display: flex;
      gap: 2px;
    }
    :global(html.wide-content) .rail-ctrl-btn {
      background: transparent;
      border: 1px solid transparent;
      border-radius: var(--radius-full);
      width: 22px;
      height: 22px;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      color: var(--text-3);
      cursor: pointer;
      padding: 0;
      transition: background 120ms ease, color 120ms ease, border-color 120ms ease;
    }
    :global(html.wide-content) .rail-ctrl-btn:hover {
      background: var(--surface-2);
      color: var(--text-1);
      border-color: var(--border);
    }
    :global(html.wide-content) .rail-ctrl-btn .material-symbols-rounded { font-size: 16px; }
    /* On a touch screen (a tablet, an open foldable) the overlay's Close and
       Pin get a full 40px target. */
    @media (pointer: coarse) {
      :global(html.wide-content) .rail-ctrl-btn { width: 40px; height: 40px; }
      :global(html.wide-content) .rail-ctrl-btn .material-symbols-rounded { font-size: 20px; }
    }
    /* Desktop empty-state card in the left HUD column. */
    :global(html.wide-content) .diary-body > .diary-hud-col > .hud-empty-card {
      display: flex;
      flex-direction: column;
      align-items: flex-start;
      gap: 8px;
      padding: 16px 14px;
      background: var(--surface-1);
      border: 1px dashed var(--border);
      border-radius: var(--radius-md);
    }
    :global(html.wide-content) .diary-body > .diary-hud-col > .hud-empty-card > .hud-empty-icon {
      font-size: 22px;
      color: var(--accent);
      opacity: 0.85;
    }
    :global(html.wide-content) .diary-body > .diary-hud-col > .hud-empty-card > .hud-empty-title {
      margin: 0;
      font-size: 13px;
      font-weight: 700;
      color: var(--text-1);
    }
    :global(html.wide-content) .diary-body > .diary-hud-col > .hud-empty-card > .hud-empty-desc {
      margin: 0;
      font-size: 12px;
      color: var(--text-3);
      line-height: 1.4;
    }
    :global(html.wide-content) .diary-body > .diary-hud-col > .hud-empty-card > .rail-action {
      align-self: stretch;
      margin-top: 4px;
    }

    /* Desktop session-notes card in the left HUD column. Mirrors
       rail-card visual tokens for consistency with the right rail. */
    :global(html.wide-content) .diary-body > .diary-hud-col > .hud-notes-card {
      display: flex;
      flex-direction: column;
      gap: 8px;
      padding: 12px 14px;
      background: var(--surface-1);
      border: 1px solid var(--border);
      border-radius: var(--radius-md);
    }
    :global(html.wide-content) .diary-body > .diary-hud-col > .hud-notes-card > .hud-notes-head {
      display: flex;
      align-items: center;
      gap: 8px;
      font-size: 13px;
      font-weight: 600;
      color: var(--text-1);
    }
    :global(html.wide-content) .diary-body > .diary-hud-col > .hud-notes-card > .hud-notes-head > .material-symbols-rounded {
      font-size: 18px;
      color: var(--accent);
    }
    :global(html.wide-content) .diary-body > .diary-hud-col > .hud-notes-card > .hud-notes-input {
      width: 100%;
      background: var(--surface-2);
      border: 1px solid var(--border);
      border-radius: var(--radius-sm);
      padding: 8px 10px;
      color: var(--text-1);
      font-family: inherit;
      font-size: 13px;
      line-height: 1.4;
      resize: vertical;
      min-height: 72px;
    }
    :global(html.wide-content) .diary-body > .diary-hud-col > .hud-notes-card > .hud-notes-input::placeholder {
      color: var(--text-3);
    }
    /* Suppress the in-list day-notes affordances at wide widths so
       the notes card is single-source (the HUD copy above). Same
       for the in-list finish button — the HUD copy above is now
       the desktop entry point so it stays reachable without
       scrolling past the last exercise. */
    :global(html.wide-content) .diary-body .exercise-list :global(.notes-card),
    :global(html.wide-content) .diary-body .exercise-list :global(.notes-trigger),
    :global(html.wide-content) .diary-body .exercise-list :global(.finish-btn) {
      display: none;
    }
    /* HUD finish button — accent-tinted CTA that mirrors the mobile
       .finish-btn's role. Same reopen (task_alt) affordance for
       already-completed sessions. */
    :global(html.wide-content) .diary-body > .diary-hud-col > .hud-finish-btn {
      display: flex;
      align-items: center;
      justify-content: center;
      gap: 8px;
      flex-wrap: wrap;
      padding: 12px 14px;
      background: var(--accent);
      color: var(--surface-1);
      border: 1px solid var(--accent);
      border-radius: var(--radius-md);
      font-size: 14px;
      font-weight: 600;
      cursor: pointer;
      transition: filter var(--dur-fast), transform var(--dur-fast);
    }
    :global(html.wide-content) .diary-body > .diary-hud-col > .hud-finish-btn:hover {
      filter: brightness(1.08);
    }
    :global(html.wide-content) .diary-body > .diary-hud-col > .hud-finish-btn:active {
      transform: scale(0.99);
    }
    :global(html.wide-content) .diary-body > .diary-hud-col > .hud-finish-btn.reopen {
      background: transparent;
      color: var(--accent);
    }
    :global(html.wide-content) .diary-body > .diary-hud-col > .hud-finish-btn .material-symbols-rounded {
      font-size: 20px;
    }
    :global(html.wide-content) .diary-body > .diary-hud-col > .hud-finish-btn > .hud-finish-sub {
      flex-basis: 100%;
      text-align: center;
      font-size: 11px;
      font-weight: 500;
      opacity: 0.85;
      margin-top: -2px;
    }

    /* Hide the bottom-right FAB stack on wide viewports — the Add
       button now lives in the top-right strip, or in the page header
       (.diary-header-add) where the pinned rail shows, and the FAB
       overlaps the pinned rail column (and gets covered outright by
       the overlay, which sits at z-index 40). */
    :global(html.wide-content) .fab-group {
      display: none;
    }
    /* Workout Actions rail card — inline action rows instead of the
       old hamburger launcher. Each row is a full-width button that
       matches .rail-action's visual weight but slimmer, so the card
       reads as a cluster of secondary actions and doesn't compete
       with Load Workout above it. */
    :global(html.wide-content) .rail-actions-card { gap: 6px; }
    :global(html.wide-content) .rail-actions-list {
      display: flex;
      flex-direction: column;
      gap: 4px;
    }
    :global(html.wide-content) .rail-action-row {
      display: flex;
      align-items: center;
      gap: 10px;
      width: 100%;
      padding: 8px 10px;
      background: transparent;
      border: 1px solid transparent;
      border-radius: var(--radius-sm);
      color: var(--text-2);
      font-size: 13px;
      font-family: inherit;
      text-align: left;
      cursor: pointer;
      transition: background var(--dur-fast), color var(--dur-fast), border-color var(--dur-fast);
    }
    :global(html.wide-content) .rail-action-row:hover {
      background: var(--surface-2);
      color: var(--text-1);
      border-color: var(--border);
    }
    :global(html.wide-content) .rail-action-row .material-symbols-rounded {
      font-size: 18px;
      color: var(--accent);
      flex-shrink: 0;
    }
    :global(html.wide-content) .rail-action-row-label { flex: 1; min-width: 0; }
    /* Danger variant for Clear Workout so destruction reads distinctly
       from the reversible actions above it. */
    :global(html.wide-content) .rail-action-row.danger { color: var(--danger); }
    :global(html.wide-content) .rail-action-row.danger .material-symbols-rounded { color: var(--danger); }
    :global(html.wide-content) .rail-action-row.danger:hover {
      background: color-mix(in srgb, var(--danger) 12%, transparent);
      border-color: color-mix(in srgb, var(--danger) 40%, transparent);
      color: var(--danger);
    }

    /* ExerciseCard 2-col split at wide widths. Header + target-info
       span full width; .last-row (previous session) sits in the left
       context column while .sets-wrap (the actual set entry) takes
       the right main column. This is the phase-3 workout-specific
       win: "last time" comparison always at eye level next to the
       fields you're typing into, so progressive overload becomes
       visible instead of a memory game.

       Scoped to .ex-card.standalone (the class ExerciseCard sets
       when NOT inside a superset) so nested ex-cards inside a
       SupersetCard keep their linear layout — the .ss-connector
       + narrower nested container makes a 2-col grid there squish
       badly. */
    :global(html.wide-content) .diary-body .exercise-list :global(.ex-card.standalone) {
      display: grid;
      grid-template-columns: minmax(200px, 260px) 1fr;
      column-gap: 20px;
      align-items: start;
    }
    :global(html.wide-content) .diary-body .exercise-list :global(.ex-card.standalone > .ex-header) {
      grid-column: 1 / -1;
    }
    :global(html.wide-content) .diary-body .exercise-list :global(.ex-card.standalone > .last-row) {
      grid-column: 1;
      /* When the row is a standalone card cell, drop the linear-
         gradient background — it was designed to run edge-to-edge
         across a full-width card, looks stripey inside a narrow col.
         Keep the dashed top border as a divider. */
      background: none;
      /* Vertical breathing room since it sits alone in a column. */
      padding: 10px 14px 12px;
      /* Restack the last-row from an inline strip into a compact
         column so each previous set gets its own line — much more
         scannable when it sits next to the sets grid. */
      flex-direction: column;
      align-items: stretch;
      gap: 6px;
    }
    :global(html.wide-content) .diary-body .exercise-list :global(.ex-card.standalone > .last-row > .last-label) {
      font-size: 10px;
      color: var(--text-3);
    }
    /* Convert the horizontal .last-sets strip into a per-set list.
       CSS counter labels each row "Set N" so users can match rows
       one-for-one with the sets grid on the right without any
       markup changes to ExerciseCard. */
    :global(html.wide-content) .diary-body .exercise-list :global(.ex-card.standalone > .last-row > .last-sets) {
      display: flex;
      flex-direction: column;
      gap: 3px;
      counter-reset: last-set-counter;
      width: 100%;
    }
    :global(html.wide-content) .diary-body .exercise-list :global(.ex-card.standalone > .last-row > .last-sets > .last-set) {
      counter-increment: last-set-counter;
      display: flex;
      justify-content: space-between;
      align-items: baseline;
      padding: 2px 0;
      font-variant-numeric: tabular-nums;
    }
    :global(html.wide-content) .diary-body .exercise-list :global(.ex-card.standalone > .last-row > .last-sets > .last-set::before) {
      content: "Set " counter(last-set-counter);
      color: var(--text-3);
      font-weight: 500;
      font-size: 11px;
    }
    :global(html.wide-content) .diary-body .exercise-list :global(.ex-card.standalone > .last-row > .last-sets > .last-sep) {
      display: none;
    }
    :global(html.wide-content) .diary-body .exercise-list :global(.ex-card.standalone > .last-row > .vol-delta) {
      margin-left: 0;
      align-self: flex-start;
      margin-top: 4px;
    }
    :global(html.wide-content) .diary-body .exercise-list :global(.ex-card.standalone > .sets-wrap) {
      grid-column: 2;
    }
    :global(html.wide-content) .diary-body .exercise-list :global(.ex-card.standalone > .target-info) {
      grid-column: 1 / -1;
    }
    /* Empty-card fallback: when the card has NO .last-row (fresh
       exercise, no prior history), the grid still reserves col 1 —
       leaving dead space next to a lonely .sets-wrap. Cap the sets
       column so the layout doesn't look weirdly offset. */
    :global(html.wide-content) .diary-body .exercise-list :global(.ex-card.standalone:not(:has(.last-row))) {
      grid-template-columns: 1fr;
    }
    :global(html.wide-content) .diary-body .exercise-list :global(.ex-card.standalone:not(:has(.last-row)) > .sets-wrap) {
      grid-column: 1;
    }

    /* Fixed edge tab — appears when the rail is hidden. Half-round
       chip anchored to the right viewport edge, vertically centered.
       Same sticky-top math so it sits below the header. */
    /* Right-edge tab — small vertical chevron button pinned to the
       viewport's right side, visible only in hidden mode. Matches NT
       verbatim so the two apps read as one system. */
    :global(html.wide-content) .rail-edge-tab {
      position: fixed;
      right: 0;
      top: 50%;
      transform: translateY(-50%);
      width: 24px;
      height: 56px;
      background: var(--surface-2);
      border: 1px solid var(--border);
      border-right: none;
      border-top-left-radius: var(--radius-md);
      border-bottom-left-radius: var(--radius-md);
      color: var(--text-2);
      cursor: pointer;
      padding: 0;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      z-index: 41;
      transition: background 120ms ease, color 120ms ease, width 120ms ease;
    }
    :global(html.wide-content) .rail-edge-tab:hover {
      background: var(--surface-3);
      color: var(--text-1);
      width: 28px;
    }
    :global(html.wide-content) .rail-edge-tab .material-symbols-rounded { font-size: 18px; }
    /* On a touch screen (an open foldable, a tablet) the tab takes a 44px
       tap: its tap area reaches 20px in from the edge, and the Diary keeps
       that strip clear so the area never lies over a card's own buttons.
       While the panel is open the panel is there, so the tab is as drawn. */
    @media (pointer: coarse) {
      :global(html.wide-content) .rail-edge-tab[aria-expanded='false']::before {
        content: '';
        position: absolute;
        top: 0;
        bottom: 0;
        right: 0;
        width: 44px;
      }
      :global(html.wide-content) .diary-body.edge-tab-room {
        padding-right: calc(var(--page-px) + 24px);
      }
    }
  }


  /* Two of the three columns wherever the grid has no room for the rail:
     desktop wants 280 + 720 + 340 plus gaps and padding (1420px of
     .diary-body, see _railRoom), and a foldable open flat has 820. The
     session column is what is in use while training, so it keeps its place
     beside the exercise list; the top-right strip carries the rail's tools.
     A 1280px viewport used to be the gate, so a 1280px window, or any window
     beside a pinned sidebar up to 1700px, put the rail over the exercises.
     The pinned rail itself is not rendered without room (_railPinnedShown). */
  :global(html.wide-content) .diary-body:not(.rail-room) {
    grid-template-columns: 280px minmax(0, 1fr);
    gap: 20px;
  }
  /* The exercise card's own two-column split (history beside the sets) needs
     the desktop center column. Below 1280px the center is about 520px on a
     foldable, so the sets were left roughly 210px and the weight and reps
     boxes clipped their own numbers; beside a pinned sidebar a desktop window
     can have as little. The card stays linear and the inputs get the full
     width. */
  @media (max-width: 1279px) {
    :global(html.wide-content) .diary-body .exercise-list :global(.ex-card.standalone) {
      display: block;
    }
  }
  :global(html.wide-content) .diary-body:not(.center-room) .exercise-list :global(.ex-card.standalone) {
    display: block;
  }
</style>

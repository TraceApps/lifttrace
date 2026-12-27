<script>
  import { onMount } from 'svelte';
  import { isRepSet, setKind, fmtSetAmount, distanceUnitOf, repsLabel } from '../lib/workout.js';
  import { push } from 'svelte-spa-router';
  import { _, locale } from 'svelte-i18n';
  import { goalLabel } from '../lib/training-labels.js';
  import { dateLocale } from '../lib/rel-time.js';
  import { escapeHtml } from '../lib/escape-html.js';
  import { LtApi } from '../lib/api.js';
  import SetVideoPlayer from '../components/diary/SetVideoPlayer.svelte';
  import { currentUser } from '../stores/auth.js';
  import { showError, showSuccess } from '../stores/toast.js';
  import { confirmDialog } from '../stores/confirmDialog.js';
  import Sheet from '../components/ui/Sheet.svelte';
  import Spinner from '../components/ui/Spinner.svelte';
  import DateInput from '../components/ui/DateInput.svelte';
  import CoachTabs from '../components/layout/CoachTabs.svelte';
  import { pageBanners, bannerStyle } from '../stores/settings.js';
  import { resolveAssetUrl } from '../lib/platform.js';
  import { coachingSupported, coachingVersion, coachingState, inCoaching, coachingNeedsServer, coachingFetch, refreshCoaching } from '../stores/coaching.js';
  import { coachingErrorText } from '../lib/coaching-view.js';
  import RequestSheet from '../components/coaching/RequestSheet.svelte';
  import CoachingNeedsServer from '../components/coaching/CoachingNeedsServer.svelte';
  import Conversation from '../components/coaching/Conversation.svelte';
  import { excuseIcon } from '../lib/excused-view.js';
  import { onComeBack, newestRead } from '../lib/sync-refresh.js';

  // Android with no server: say so, never an empty list.
  const needsServer = coachingNeedsServer();

  export let params = {};

  $: memberId = params.memberId ? parseInt(params.memberId) : null;

  let members = [];
  let loadingList = true;

  // Recent coach activity feed — completions + missed prescriptions across
  // all of this trainer's members. Drives the "Recent activity" section on
  // the members list and unread badges on each member card.
  let activity = [];
  $: unseenActivityIds = activity.filter(a => !a.seen_at).map(a => a.id);
  $: unreadByMember = (() => {
    const map = {};
    for (const a of activity) if (!a.seen_at) map[a.member_id] = (map[a.member_id] || 0) + 1;
    return map;
  })();

  let overview = null;
  let prescriptions = [];
  let loadingOverview = false;

  // Prescribe sheet state
  let showPrescribe = false;
  let pxDate = '';
  let pxTemplateId = null;
  let pxNotes = '';
  let pxPrograms = [];  // coach's programs + member's assigned programs
  let pxSaving = false;

  // Assign-program sheet state (in-place: scoped to current memberId)
  let showAssignProgram = false;
  let assignablePrograms = [];
  let assignProgramId = null;
  let assignStartDate = '';
  let assignMakeActive = true;
  let assigning = false;

  // Add Client: ask someone to be your client (RequestSheet). Requests
  // waiting for an answer, and answers from the last week, show above the
  // list so a declined request or a client who left is seen.
  let showAddClient = false;
  let requests = [];
  let cancelling = null;

  // Edit-prescription sheet (change date / notes after creation)
  let showEditPrescription = false;
  let editingPxId = null;
  let editPxDate = '';
  let editPxNotes = '';
  let editPxSaving = false;

  // quiet: read again on coming back to the app, without the loading state;
  // a quiet read that fails keeps what is shown.
  async function loadMembers({ quiet = false } = {}) {
    if (!quiet) loadingList = true;
    try { members = await LtApi.getMyMembers(); }
    catch(e) { if (!quiet) { showError(e.message); members = []; } }
    if (!quiet) loadingList = false;
  }

  // Asked for only when this coach has requests waiting or answered this
  // week (the state says so): a coach with none makes no extra request. A
  // server from before consent has none to list.
  $: _c = $coachingState?.as_coach || {};
  $: _requestCount = (Number(_c.pending) || 0) + (Number(_c.recent) || 0);
  // Each count on its own: a decline moves one from waiting to answered,
  // an accept from waiting to clients, and the lists follow.
  $: _countsKey = `${Number(_c.pending) || 0}.${Number(_c.recent) || 0}.${Number(_c.active) || 0}.${Number(_c.unread) || 0}`;
  async function loadRequests() {
    if (!$coachingSupported || !_requestCount) { requests = []; return; }
    try { requests = await coachingFetch('GET', '/api/coaching/requests'); }
    catch { requests = []; }
  }
  let _countsFor = null;
  // Back on the list from a client's page: their unread count is fresh.
  let _wasOnClient = false;
  $: { if (memberId) _wasOnClient = true; else if (_wasOnClient && _listReady) { _wasOnClient = false; loadMembers(); } }
  $: if (_listReady && !needsServer && _countsKey !== _countsFor) {
    const first = _countsFor === null;
    _countsFor = _countsKey;
    loadRequests();
    if (!first) loadMembers();
  }

  async function cancelRequest(r) {
    if (cancelling) return;
    if (!await confirmDialog({
      title: $_('coaching.requests.cancel_title', { values: { name: r.client.name } }),
      message: $_('coaching.requests.cancel_message', { values: { name: r.client.name } }),
      confirmText: $_('coaching.requests.cancel'),
      cancelText: $_('common.cancel'),
      dangerous: true,
    })) return;
    cancelling = r.id;
    try {
      await coachingFetch('POST', `/api/coaching/pairings/${r.id}/end`, { expect: 'pending' });
      showSuccess($_('coaching.requests.cancelled'));
    } catch (e) { showError(coachingErrorText(e, $_)); }
    cancelling = null;
    // The state's counts change, and the lists follow (below).
    await refreshCoaching();
  }

  async function onRequestSent() {
    await refreshCoaching();
  }

  async function loadActivity({ quiet = false } = {}) {
    try { activity = await LtApi.getCoachActivity(50); }
    catch { if (!quiet) activity = []; }
  }

  async function markActivitySeen(id) {
    try {
      await LtApi.markCoachActivitySeen(id);
      activity = activity.map(a => a.id === id ? { ...a, seen_at: new Date().toISOString() } : a);
    } catch {}
  }

  async function markAllActivitySeen() {
    if (unseenActivityIds.length === 0) return;
    try {
      await LtApi.markCoachActivitySeen();
      activity = activity.map(a => ({ ...a, seen_at: a.seen_at || new Date().toISOString() }));
    } catch {}
  }

  function activityLabel(a) {
    const tpl = a.template_name || a.prescription_name || $_('coaching.activity.a_workout');
    if (a.kind === 'prescription_completed') return $_('coaching.activity.completed', { values: { workout: tpl } });
    if (a.kind === 'prescription_missed')    return $_('coaching.activity.missed', { values: { workout: tpl, date: a.prescription_date } });
    if (a.kind === 'prescription_excused')   return $_('coaching.activity.excused', { values: { workout: tpl, date: a.prescription_date, reason: a.excused_reason ? $_(`excused.reason.${a.excused_reason}`) : $_('excused.reason.other') } });
    if (a.kind === 'feedback_reply') {
      const text = a.feedback_reply_text || '';
      const max = 80;
      const trimmed = text.length > max ? text.slice(0, max - 1) + '…' : text;
      return trimmed ? $_('coaching.activity.replied', { values: { text: trimmed } }) : $_('coaching.activity.replied_note');
    }
    return a.kind;
  }

  function activityIcon(a) {
    if (a.kind === 'prescription_completed') return 'check_circle';
    if (a.kind === 'prescription_missed')    return 'error';
    if (a.kind === 'prescription_excused')   return excuseIcon(a.excused_reason);
    if (a.kind === 'feedback_reply')         return 'reply';
    return 'notifications';
  }

  function activityColor(a) {
    if (a.kind === 'prescription_completed') return 'var(--success)';
    if (a.kind === 'prescription_missed')    return 'var(--danger)';
    if (a.kind === 'prescription_excused')   return 'var(--excused)';
    if (a.kind === 'feedback_reply')         return 'var(--accent)';
    return 'var(--text-3)';
  }

  /**
   * SQLite writes datetime('now') as "YYYY-MM-DD HH:MM:SS" with no zone, and
   * that string is UTC. Handed to Date as it stands, the browser reads it as
   * local time, so a reply sent seconds earlier came back "2h ago" for
   * anyone not on UTC (found by @backmind while testing #57).
   */
  function serverDate(s) {
    const t = String(s || '').trim();
    return /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}$/.test(t)
      ? new Date(t.replace(' ', 'T') + 'Z')
      : new Date(t);
  }

  function activityRelative(occurred) {
    if (!occurred) return '';
    const then = serverDate(occurred).getTime();
    const diff = Date.now() - then;
    const mins = Math.round(diff / 60000);
    if (mins < 60) return mins <= 1 ? $_('coaching.time.just_now') : $_('coaching.time.minutes', { values: { n: mins } });
    const hrs = Math.round(mins / 60);
    if (hrs < 24) return $_('coaching.time.hours', { values: { n: hrs } });
    const days = Math.round(hrs / 24);
    if (days < 7) return $_('coaching.time.days', { values: { n: days } });
    return serverDate(occurred).toLocaleDateString(dateLocale($locale));
  }
  // Alias used by the coach's read-receipt + reply-time labels. Same shape.
  const relTime = activityRelative;

  // End Coaching: the client no longer has you as their coach.
  async function removeCoachee() {
    if (!memberId || !overview?.user) return;
    const name = memberLabel(overview.user);
    if (!await confirmDialog({
      title: $_('coaching.confirm.end_title', { values: { name } }),
      message: $_('coaching.confirm.end_msg', { values: { name } }),
      confirmText: $_('coaching.confirm.end_confirm'),
      cancelText: $_('common.cancel'),
      dangerous: true,
    })) return;
    try {
      await LtApi.removeCoachee(memberId);
      showSuccess($_('coaching.toast.ended', { values: { name } }));
      refreshCoaching();
      push('/coaching');
    } catch(e) { showError(e.message); }
  }

  async function setActiveProgramForMember(programId, programName) {
    if (!memberId) return;
    try {
      // Re-use the assign endpoint with make_active=true; on the server this
      // deactivates the member's other assignments and activates this one.
      // Idempotent if the row already exists (ON CONFLICT DO UPDATE).
      await LtApi.assignProgram(programId, { user_id: memberId, make_active: true });
      showSuccess($_('coaching.toast.program_active', { values: { program: programName, name: memberLabel(overview?.user) } }));
      await loadOverview(memberId);
    } catch(e) { showError(e.message); }
  }

  // Workout-detail sheet — coach taps a row in Recent workouts, we open this
  // sheet with the full exercise list + set breakdown plus editable coach
  // feedback (workout-level note + per-exercise notes).
  let showWorkoutDetail = false;
  let workoutDetailLoading = false;
  let workoutDetail = null;
  // Local working copies of feedback so the coach can type, then save.
  // workoutNote holds the workout-level draft; exerciseNotes is keyed by
  // POSITION INDEX in the workout's exercises array so two slots that
  // reference the same library exercise stay independent.
  let workoutNote = '';
  let exerciseNotes = {};
  let savingFeedback = null; // null | 'workout' | <exercise_idx>
  let editingExerciseIdx = null;
  // Workout-level editor is collapsed by default. Auto-expands when there's
  // an existing note from the current trainer (so the coach can edit it
  // immediately on open) or when the coach taps "Add a note".
  let workoutEditorOpen = false;

  // Svelte action — focus on mount. Used on every feedback / reply
  // textarea so opening one immediately becomes typeable (no extra tap
  // on the field itself).
  function autofocus(node) { setTimeout(() => node.focus(), 0); return {}; }
  // Brief checkmark state after a successful save — replaces the spinner
  // with a satisfying ✓ for ~900ms so the coach gets a visual close-out
  // beyond just the toast.
  let savedFlash = null;
  function flashSaved(key) {
    savedFlash = key;
    setTimeout(() => { if (savedFlash === key) savedFlash = null; }, 900);
  }

  async function openWorkoutDetail(w) {
    showWorkoutDetail = true;
    workoutDetailLoading = true;
    workoutDetail = null;
    clips = [];
    workoutNote = '';
    exerciseNotes = {};
    editingExerciseIdx = null;
    try {
      const res = await fetch(`/api/trainer/members/${memberId}/workout/${w.date}`, { credentials: 'include' });
      if (!res.ok) throw new Error($_('coaching.toast.workout_failed'));
      workoutDetail = await res.json();
      loadClips(workoutDetail?.id);
      const mine = (workoutDetail?.feedback || []).filter(f => f.trainer_id === $currentUser?.id);
      const wl = mine.find(f => f.exercise_idx == null);
      if (wl) workoutNote = wl.note || '';
      // Only show the workout-level editor expanded when there's already a
      // note to edit; otherwise show the compact "+ Add" CTA so the sheet
      // doesn't carry visual weight for unused affordances.
      workoutEditorOpen = !!wl;
      // A note belongs to an exercise, not to a position in the list. Put it
      // back where its uuid says, so a session the member reordered since
      // still shows each note against its own lift.
      for (const f of mine) {
        if (f.exercise_idx == null && !f.exercise_uuid) continue;
        const byUuid = f.exercise_uuid
          ? (workoutDetail?.exercises || []).findIndex(e => e.uuid === f.exercise_uuid)
          : -1;
        const at = byUuid >= 0 ? byUuid : f.exercise_idx;
        if (at != null && at >= 0) exerciseNotes[at] = f.note || '';
      }
      exerciseNotes = exerciseNotes; // trigger reactivity
    } catch(e) { showError(e.message); }
    workoutDetailLoading = false;
  }

  async function saveWorkoutFeedback() {
    if (!workoutDetail) return;
    savingFeedback = 'workout';
    try {
      await LtApi.saveCoachFeedback({
        workout_id: workoutDetail.id,
        exercise_idx: null,
        note: workoutNote,
      });
      showSuccess(workoutNote?.trim() ? $_('coaching.toast.feedback_saved') : $_('coaching.toast.feedback_removed'));
      flashSaved('workout');
      const res = await fetch(`/api/trainer/members/${memberId}/workout/${workoutDetail.date}`, { credentials: 'include' });
      if (res.ok) workoutDetail = await res.json();
      loadClips(workoutDetail?.id);
    } catch(e) { showError(e.message); }
    savingFeedback = null;
  }

  async function deleteWorkoutFeedback() {
    if (!workoutDetail) return;
    if (!await confirmDialog({
      title: $_('coaching.confirm.delete_note_title'),
      message: $_('coaching.confirm.delete_workout_note_msg'),
      confirmText: $_('common.delete'),
      dangerous: true,
    })) return;
    workoutNote = '';
    await saveWorkoutFeedback();
  }

  // ── Set videos (issue #57) ────────────────────────
  // The whole point of a clip is that the coach can watch it, so the session
  // view shows one per exercise that has footage and opens it with a note
  // composer stamped at whatever moment they paused on.
  let clips = [];
  let clipOpen = false;
  let clipMedia = null;
  let clipIdx = null;
  // Every clip on an exercise, not one. Keying the map by exercise_uuid and
  // storing the row meant the last write won, so a member who filmed two
  // sets of the same lift got one Watch chip on the coach's side, opening
  // the older clip, while their own diary showed both (issue #57, found by
  // @backmind). Oldest first, so the chips read in set order.
  $: clipsByExercise = (clips || []).filter(c => c.exercise_uuid).reduce((m, c) => {
    const list = m.get(c.exercise_uuid) || [];
    list.unshift(c);                       // the server sends newest first
    m.set(c.exercise_uuid, list);
    return m;
  }, new Map());

  /** Which set a clip is on, 1-based, or null when the set is gone. */
  function clipSetNumber(ex, clip) {
    if (!clip?.set_uuid) return null;
    const i = (ex?.sets || []).findIndex(s => s.uuid === clip.set_uuid);
    return i >= 0 ? i + 1 : null;
  }

  async function loadClips(workoutId) {
    if (!workoutId) { clips = []; return; }
    try {
      const r = await LtApi.getSetMediaForWorkout(workoutId);
      clips = r?.media || [];
    } catch {
      clips = [];
    }
  }

  function openClip(media, idx) {
    clipMedia = media;
    clipIdx = idx;
    clipOpen = true;
  }

  async function onClipNoted() {
    // The note lives on coach_feedback, so refresh the session to show it.
    if (!workoutDetail) return;
    const res = await fetch(`/api/trainer/members/${memberId}/workout/${workoutDetail.date}`, { credentials: 'include' });
    if (res.ok) workoutDetail = await res.json();
    loadClips(workoutDetail?.id);
  }

  async function saveExerciseFeedback(idx) {
    if (!workoutDetail || idx == null) return;
    savingFeedback = idx;
    try {
      await LtApi.saveCoachFeedback({
        workout_id: workoutDetail.id,
        exercise_idx: idx,
        exercise_uuid: (workoutDetail.exercises || [])[idx]?.uuid || null,
        note: exerciseNotes[idx] || '',
      });
      showSuccess((exerciseNotes[idx] || '').trim() ? $_('coaching.toast.note_saved') : $_('coaching.toast.note_removed'));
      flashSaved(idx);
      editingExerciseIdx = null;
      const res = await fetch(`/api/trainer/members/${memberId}/workout/${workoutDetail.date}`, { credentials: 'include' });
      if (res.ok) workoutDetail = await res.json();
      loadClips(workoutDetail?.id);
    } catch(e) { showError(e.message); }
    savingFeedback = null;
  }

  async function deleteExerciseFeedback(idx) {
    if (!workoutDetail || idx == null) return;
    if (!await confirmDialog({
      title: $_('coaching.confirm.delete_note_title'),
      message: $_('coaching.confirm.delete_exercise_note_msg'),
      confirmText: $_('common.delete'),
      dangerous: true,
    })) return;
    exerciseNotes[idx] = '';
    await saveExerciseFeedback(idx);
  }

  function feedbackForExerciseIdx(idx) {
    const uuid = (workoutDetail?.exercises || [])[idx]?.uuid;
    return (workoutDetail?.feedback || []).filter(f => (
      f.exercise_uuid ? f.exercise_uuid === uuid : f.exercise_idx === idx
    ));
  }
  function workoutLevelFeedback() {
    return (workoutDetail?.feedback || []).filter(f => f.exercise_idx == null);
  }

  async function unassignProgram(programId, programName) {
    if (!memberId) return;
    if (!await confirmDialog({
      title: $_('coaching.confirm.remove_program_title'),
      message: $_('coaching.confirm.remove_program_msg', { values: { program: programName, name: memberLabel(overview?.user) } }),
      confirmText: $_('coaching.confirm.remove_confirm'),
      dangerous: true,
    })) return;
    try {
      await LtApi.unassignProgram(programId, memberId);
      showSuccess($_('coaching.toast.program_removed'));
      await loadOverview(memberId);
    } catch(e) { showError(e.message); }
  }

  // quiet: as loadMembers. Only the newest read sets the page, and only for
  // the client still shown.
  const newestOverview = newestRead();
  async function loadOverview(id, { quiet = false } = {}) {
    const isNewest = newestOverview();
    quiet = quiet && !loadingOverview; // the first read is still out: this one stands in for it
    if (!quiet) { loadingOverview = true; overview = null; prescriptions = []; }
    try {
      const got = await LtApi.getMemberOverview(id);
      if (isNewest() && id === memberId) overview = got;
      const px = await LtApi.getMemberPrescriptions(id);
      if (isNewest() && id === memberId) prescriptions = px;
    } catch(e) { if (isNewest() && !quiet) showError(e.message); }
    if (isNewest()) loadingOverview = false;
  }

  async function openPrescribe() {
    // Pull the coach's programs + whatever is assigned to the member so they can pick a template
    try {
      const all = await LtApi.getPrograms();
      // Fetch templates for each program lazily. For simplicity here, fetch detail for all.
      const detailed = [];
      for (const p of all) {
        try {
          const full = await LtApi.getProgram(p.id);
          detailed.push({ ...p, templates: full.templates || [] });
        } catch {}
      }
      pxPrograms = detailed.filter(p => (p.templates || []).length > 0);
    } catch(e) { showError(e.message); }
    pxDate = '';
    pxTemplateId = null;
    pxNotes = '';
    showPrescribe = true;
  }

  async function savePrescription() {
    if (!pxTemplateId) { showError($_('coaching.toast.pick_template')); return; }
    pxSaving = true;
    try {
      await LtApi.createPrescription(memberId, {
        template_id: pxTemplateId,
        date: pxDate || null,
        notes: pxNotes || null,
      });
      showSuccess($_('coaching.toast.workout_prescribed'));
      showPrescribe = false;
      newestOverview(); // a read still out from before this change would put the old list back
      prescriptions = await LtApi.getMemberPrescriptions(memberId);
    } catch(e) { showError(e.message); }
    pxSaving = false;
  }

  async function openAssignProgram() {
    try {
      assignablePrograms = await LtApi.getPrograms();
    } catch(e) { showError(e.message); assignablePrograms = []; }
    assignProgramId = null;
    assignStartDate = '';
    assignMakeActive = true;
    showAssignProgram = true;
  }

  async function confirmAssignProgram() {
    if (!assignProgramId || !memberId) { showError($_('coaching.toast.pick_program')); return; }
    assigning = true;
    try {
      await LtApi.assignProgram(assignProgramId, {
        user_id: memberId,
        start_date: assignStartDate || null,
        make_active: assignMakeActive,
      });
      const p = assignablePrograms.find(x => x.id === assignProgramId);
      showSuccess(
        assignMakeActive
          ? $_('coaching.toast.assigned', { values: { program: p?.name || $_('coaching.a_program'), name: memberLabel(overview?.user) } })
          : $_('coaching.toast.added_to_library', { values: { program: p?.name || $_('coaching.program_label'), name: memberLabel(overview?.user) } })
      );
      showAssignProgram = false;
      await loadOverview(memberId);
    } catch(e) { showError(e.message); }
    assigning = false;
  }

  function openEditPrescription(p) {
    editingPxId = p.id;
    editPxDate = p.date || '';
    editPxNotes = p.notes || '';
    showEditPrescription = true;
  }

  async function saveEditPrescription() {
    if (editPxSaving || !editingPxId) return;
    editPxSaving = true;
    try {
      await LtApi.updatePrescription(editingPxId, {
        date: editPxDate || null,
        notes: editPxNotes || null,
      });
      showSuccess($_('coaching.toast.prescription_updated'));
      showEditPrescription = false;
      newestOverview(); // a read still out from before this change would put the old list back
      prescriptions = await LtApi.getMemberPrescriptions(memberId);
    } catch(e) { showError(e.message); }
    editPxSaving = false;
  }

  async function deletePrescription(id) {
    if (!await confirmDialog({ title: $_('coaching.confirm.remove_prescription_title'), message: $_('coaching.confirm.remove_prescription_msg'), confirmText: $_('coaching.confirm.remove_confirm'), dangerous: true })) return;
    try {
      await LtApi.deletePrescription(id);
      newestOverview(); // a read still out from before this change would put the old list back
      prescriptions = prescriptions.filter(p => p.id !== id);
      showSuccess($_('coaching.toast.prescription_removed'));
    } catch(e) { showError(e.message); }
  }

  let _listReady = false;
  onMount(async () => {
    if (needsServer) { loadingList = false; return; }
    // Someone in coaching gets the latest answers to their requests; an
    // admin who coaches nobody makes no extra request.
    if ($inCoaching) refreshCoaching();
    await Promise.all([loadMembers(), loadActivity()]);
    _listReady = true;
  });
  // What a client or the server changed while you were away (a workout
  // logged, a request answered) shows when you come back to the app or the
  // window, read quietly. An open workout and the notes you're typing on it
  // are not read again, nor is a form you're filling in.
  onMount(() => onComeBack(() => {
    if (needsServer) return;
    if ($inCoaching) refreshCoaching();
    if (memberId) loadOverview(memberId, { quiet: true });
    else if (_listReady) { loadMembers({ quiet: true }); loadActivity({ quiet: true }); }
  }));

  $: if (memberId && !needsServer) loadOverview(memberId).then(() => {
    // Activity-feed deep-link: an activity row stashed { memberId, date }
    // in sessionStorage just before navigating here. If it matches the
    // member we just loaded, open the workout detail sheet automatically
    // so the coach lands directly on the reply they were notified about.
    try {
      const raw = sessionStorage.getItem('coaching_open_workout');
      if (!raw) return;
      const { memberId: m, date } = JSON.parse(raw);
      sessionStorage.removeItem('coaching_open_workout');
      if (m === memberId && date) openWorkoutDetail({ date });
    } catch {}
  });

  function fmtDate(d) {
    if (!d) return $_('coaching.no_specific_day');
    return new Date(d + 'T12:00:00').toLocaleDateString(dateLocale($locale), { weekday: 'short', month: 'short', day: 'numeric' });
  }

  function memberLabel(u) {
    return u?.full_name || u?.nickname || u?.username || '?';
  }

  function initials(u) {
    return (memberLabel(u) || '?')[0].toUpperCase();
  }

  function relDate(d) {
    if (!d) return $_('coaching.time.never');
    const date = new Date(d + 'T12:00:00');
    const today = new Date(); today.setHours(0,0,0,0);
    const diff = Math.round((today - date) / (1000*60*60*24));
    if (diff === 0) return $_('coaching.time.today');
    if (diff === 1) return $_('coaching.time.yesterday');
    if (diff < 7) return $_('coaching.time.days', { values: { n: diff } });
    if (diff < 30) return $_('coaching.time.weeks', { values: { n: Math.round(diff/7) } });
    return date.toLocaleDateString(dateLocale($locale));
  }
</script>

{#if !memberId}
  <!-- Your clients -->
  <div class="page">
    <header class="page-header" class:banner-gradient={$bannerStyle === 'gradient'} class:banner-animated={$bannerStyle === 'animated'}>
      <h1>{$_('routes.coaching.title')}</h1>
      {#if !needsServer}
        <div class="header-actions">
          <button class="btn-primary-sm" on:click={() => showAddClient = true} title={$_('coaching.add_client')}>
            <span class="material-symbols-rounded">person_add</span>
            {$_('coaching.add')}
          </button>
        </div>
      {/if}
    </header>

    <CoachTabs />

    <div class="content">
      {#if needsServer}
        <CoachingNeedsServer />
      {:else}
      {#if activity.length > 0}
        <section class="block activity-block">
          <div class="block-head">
            <h3 class="block-title">
              {$_('coaching.recent_activity')}
              {#if unseenActivityIds.length > 0}
                <span class="unread-pill">{unseenActivityIds.length}</span>
              {/if}
            </h3>
            {#if unseenActivityIds.length > 0}
              <button class="btn-link" on:click={markAllActivitySeen}>{$_('coaching.mark_all_seen')}</button>
            {/if}
          </div>
          {#each activity.slice(0, 6) as a (a.id)}
            <button class="list-row activity-row" class:unread={!a.seen_at}
              on:click={() => {
                markActivitySeen(a.id);
                // feedback_reply rows know the workout date: stash it in
                // sessionStorage so the client overview auto-opens the
                // workout detail sheet on mount, saving the coach two
                // taps (find the workout in Recent, then tap it).
                if (a.kind === 'feedback_reply' && a.workout_date) {
                  try { sessionStorage.setItem('coaching_open_workout', JSON.stringify({ memberId: a.member_id, date: a.workout_date })); } catch {}
                }
                push(`/coaching/${a.member_id}`);
              }}>
              <span class="material-symbols-rounded row-icon"
                    style:color={activityColor(a)}>{activityIcon(a)}</span>
              <div class="row-body">
                <span class="row-title">
                  {a.member_full_name || a.member_username || $_('coaching.client_number', { values: { id: a.member_id } })}
                  <span class="row-action">{activityLabel(a)}</span>
                </span>
                <span class="row-sub">{activityRelative(a.occurred_at)}</span>
              </div>
              {#if !a.seen_at}<span class="unread-dot" aria-hidden="true"></span>{/if}
            </button>
          {/each}
        </section>
      {/if}

      {#if requests.length > 0}
        <!-- Requests you sent: waiting for an answer, or answered this week. -->
        <section class="block requests-block">
          <div class="block-head">
            <h3 class="block-title">{$_('coaching.requests.title')}</h3>
          </div>
          {#each requests as r (r.id)}
            <div class="list-row request-row">
              <span class="material-symbols-rounded row-icon"
                    style:color={r.status === 'pending' ? 'var(--accent)' : 'var(--text-3)'}>
                {r.status === 'pending' ? 'schedule' : r.status === 'declined' ? 'block' : 'logout'}
              </span>
              <div class="row-body">
                <span class="row-title">{r.client.name}</span>
                <span class="row-sub">
                  {r.status === 'pending' ? $_('coaching.requests.waiting')
                    : r.status === 'declined' ? $_('coaching.requests.declined')
                    : $_('coaching.requests.left')}
                </span>
              </div>
              {#if r.status === 'pending'}
                <button class="btn btn-secondary sm" disabled={cancelling === r.id} on:click={() => cancelRequest(r)}>
                  {$_('coaching.requests.cancel')}
                </button>
              {/if}
            </div>
          {/each}
        </section>
      {/if}

      {#if loadingList}
        <Spinner block label={$_('coaching.loading_clients')} />
      {:else if members.length === 0}
        <div class="empty">
          <span class="material-symbols-rounded empty-icon">groups</span>
          <p class="empty-title">{$_('coaching.no_clients')}</p>
          <p class="empty-hint">{$coachingSupported ? $_('coaching.no_clients_hint') : $_('coaching.no_clients_hint_old')}</p>
        </div>
      {:else}
        {#each members as m (m.id)}
          <button class="member-card" on:click={() => push(`/coaching/${m.id}`)}>
            <div class="avatar-wrap">
              <div class="avatar">
                {#if m.avatar_url}
                  <img src={resolveAssetUrl(m.avatar_url)} alt="" class="avatar-img" />
                {:else}
                  {initials(m)}
                {/if}
              </div>
              {#if (unreadByMember[m.id] || 0) + (m.unread || 0)}
                <span class="avatar-badge">{(unreadByMember[m.id] || 0) + (m.unread || 0)}</span>
              {/if}
            </div>
            <div class="member-info">
              <span class="member-name">{memberLabel(m)}</span>
              <span class="member-sub">
                {#if m.active_program}<span class="tag">{m.active_program}</span>{/if}
                <span class="muted">{$_('coaching.last_workout', { values: { when: relDate(m.last_workout_date) } })}</span>
                <span class="muted">{$_('coaching.this_week', { values: { n: m.week_count } })}</span>
              </span>
            </div>
            <span class="material-symbols-rounded chev">chevron_right</span>
          </button>
        {/each}
      {/if}
      {/if}
    </div>
  </div>
{:else}
  <!-- One client -->
  <div class="page">
    <header class="page-header">
      <button class="back-btn" on:click={() => push('/coaching')} aria-label={$_('common.back')}>
        <span class="material-symbols-rounded">arrow_back</span>
      </button>
      <h1>{overview ? memberLabel(overview.user) : $_('coaching.client_fallback')}</h1>
      {#if overview}
        <button class="btn-icon danger header-action" on:click={removeCoachee}
                title={$_('coaching.end_coaching')} aria-label={$_('coaching.end_coaching')}>
          <span class="material-symbols-rounded">person_remove</span>
        </button>
      {/if}
    </header>

    <div class="content">
      {#if needsServer}
        <CoachingNeedsServer />
      {:else if loadingOverview}
        <Spinner block label={$_('coaching.loading_overview')} />
      {:else if !overview}
        <div class="empty">{$_('coaching.client_not_loaded')}</div>
      {:else}
        <!-- Summary card -->
        <div class="card summary-card">
          <div class="summary-row">
            <div class="stat">
              <span class="stat-val">{overview.streak}</span>
              <span class="stat-label">{$_('coaching.stat_streak')}</span>
            </div>
            <div class="stat">
              <span class="stat-val">{overview.recent_workouts.filter(w => w.completed).length}</span>
              <span class="stat-label">{$_('coaching.stat_recent')}</span>
            </div>
            <div class="stat">
              <span class="stat-val">{overview.active_program?.name ?? '—'}</span>
              <span class="stat-label">{$_('coaching.stat_active')}</span>
            </div>
          </div>
        </div>

        <!-- The conversation, beside the notes on workouts below. A server
             from before consent has none. -->
        {#if $coachingVersion >= 2 && overview.pairing_id}
          <section class="block conversation-block">
            <div class="block-head">
              <h3 class="block-title">{$_('coaching.chat.title')}</h3>
            </div>
            <Conversation conv={{ pairingId: overview.pairing_id, side: 'coach', clientId: memberId }} otherName={memberLabel(overview.user)} />
          </section>
        {/if}

        <!-- Programs -->
        <section class="block">
          <div class="block-head">
            <h3 class="block-title">{$_('coaching.programs')}</h3>
            <button class="btn btn-primary sm" on:click={openAssignProgram}>
              <span class="material-symbols-rounded" style="font-size:14px">add</span>
              {$_('coaching.assign_program')}
            </button>
          </div>
          {#if overview.assigned_programs.length === 0}
            <div class="empty-inline">{$_('coaching.no_programs')}</div>
          {:else}
            {#each overview.assigned_programs as p (p.id)}
              <div class="list-row">
                <span class="material-symbols-rounded row-icon">calendar_month</span>
                <div class="row-body">
                  <span class="row-title">{p.name}</span>
                  <span class="row-sub">{goalLabel(p.goal || 'general', $_)}{#if p.active && overview.active_program?.id === p.id && overview.active_program.duration_weeks > 1 && overview.active_program.current_week}{' · '}{$_('programs.week_of', { values: { week: overview.active_program.current_week, total: overview.active_program.duration_weeks } })}{/if}</span>
                  <!-- The client's excused days push a calendar program back (#121). -->
                  {#if p.active && overview.active_program?.id === p.id && overview.active_program.paused_days > 0}
                    <span class="row-paused">
                      <span class="material-symbols-rounded" aria-hidden="true">event_busy</span>
                      {$_('programs.paused_days', { values: { count: overview.active_program.paused_days } })}
                    </span>
                  {/if}
                </div>
                {#if p.active}
                  <span class="badge active-badge">{$_('coaching.active')}</span>
                {:else}
                  <button class="btn-icon-sm" on:click={() => setActiveProgramForMember(p.id, p.name)} title={$_('coaching.set_active')} aria-label={$_('coaching.set_active')}>
                    <span class="material-symbols-rounded">play_arrow</span>
                  </button>
                {/if}
                <button class="btn-icon-sm danger" on:click={() => unassignProgram(p.id, p.name)} title={$_('coaching.remove_program')} aria-label={$_('coaching.remove_program')}>
                  <span class="material-symbols-rounded">close</span>
                </button>
              </div>
            {/each}
          {/if}
        </section>

        <!-- Prescribed workouts -->
        <section class="block">
          <div class="block-head">
            <h3 class="block-title">{$_('coaching.prescribed')}</h3>
            <button class="btn btn-primary sm" on:click={openPrescribe}>
              <span class="material-symbols-rounded" style="font-size:14px">add</span>
              {$_('coaching.prescribe')}
            </button>
          </div>
          {#if prescriptions.length === 0}
            <div class="empty-inline">{$_('coaching.none_prescribed')}</div>
          {:else}
            {#each prescriptions as p (p.id)}
              <div class="list-row" class:px-done={p.completed === 1}>
                <span class="material-symbols-rounded row-icon"
                      style:color={p.completed === 1 ? 'var(--success)' : 'var(--accent)'}>
                  {p.completed === 1 ? 'check_circle' : 'assignment'}
                </span>
                <div class="row-body">
                  <span class="row-title">
                    {p.template_name || p.name || $_('coaching.custom_workout')}
                    {#if p.program_name}<span class="muted-sep">· {p.program_name}</span>{/if}
                  </span>
                  <span class="row-sub">
                    {fmtDate(p.date)}
                    <!-- The client's answer (a server from before it sends none). -->
                    {#if p.status === 'pending'} · <span class="px-waiting">{$_('coaching.px_waiting')}</span>{/if}
                    {#if p.status === 'declined'} · <span style="color:var(--danger)">{$_('coaching.px_declined')}</span>{/if}
                    {#if p.status === 'accepted' && p.responded_at && p.completed !== 1} · {$_('coaching.px_accepted')}{/if}
                    {#if p.completed === 1} · <span style="color:var(--success)">{$_('coaching.completed')}</span>{/if}
                    <!-- Excused by the client (issue #121): why, instead of "missed". -->
                    {#if p.completed !== 1 && p.status !== 'declined' && p.excused_reason}{' · '}<span class="px-excused">{$_('excused.banner', { values: { reason: $_(`excused.reason.${p.excused_reason}`) } })}</span>{#if p.excused_note}{' '}({p.excused_note}){/if}
                    {:else if p.completed === 0 && p.status !== 'declined' && p.date && p.date < new Date().toISOString().slice(0,10)} · <span style="color:var(--danger)">{$_('coaching.missed')}</span>{/if}
                    {#if p.notes}{' · '}{p.notes}{/if}
                  </span>
                </div>
                <button class="btn-icon-sm" on:click={() => openEditPrescription(p)} title={$_('common.edit')} aria-label={$_('coaching.edit_prescription')}>
                  <span class="material-symbols-rounded">edit</span>
                </button>
                <button class="btn-icon-sm danger" on:click={() => deletePrescription(p.id)} title={$_('coaching.confirm.remove_confirm')}>
                  <span class="material-symbols-rounded">close</span>
                </button>
              </div>
            {/each}
          {/if}
        </section>

        <!-- Days the client excused (issue #121): the last eight weeks and
             any marked ahead, newest first, with the reason and note. -->
        {#if overview.excused_days?.length}
          <section class="block">
            <div class="block-head">
              <h3 class="block-title">{$_('coaching.excused_days')}</h3>
            </div>
            {#each overview.excused_days as e (e.date)}
              <div class="list-row excused-row">
                <span class="material-symbols-rounded row-icon" style:color="var(--excused)" aria-hidden="true">{excuseIcon(e.reason)}</span>
                <div class="row-body">
                  <span class="row-title">{$_(`excused.reason.${e.reason}`)}</span>
                  <span class="row-sub">
                    {new Date(e.date + 'T12:00:00').toLocaleDateString(dateLocale($locale), { weekday: 'short', month: 'short', day: 'numeric' })}{#if e.note}{' · '}{e.note}{/if}
                  </span>
                </div>
              </div>
            {/each}
          </section>
        {/if}

        <!-- Recent workouts -->
        <section class="block">
          <div class="block-head">
            <h3 class="block-title">{$_('coaching.recent_workouts')}</h3>
          </div>
          {#if overview.recent_workouts.length === 0}
            <div class="empty-inline">{$_('coaching.no_completed')}</div>
          {:else}
            {#each overview.recent_workouts as w (w.id)}
              <button class="list-row workout-row" on:click={() => openWorkoutDetail(w)}>
                <span class="material-symbols-rounded row-icon" style:color="var(--success)">check_circle</span>
                <div class="row-body">
                  <span class="row-title">{w.name || $_('coaching.sheets.workout')}</span>
                  <span class="row-sub">
                    {new Date(w.date + 'T12:00:00').toLocaleDateString(dateLocale($locale), { weekday: 'short', month: 'short', day: 'numeric' })}
                    {#if w.exercise_count} · {$_('coaching.exercise_count', { values: { count: w.exercise_count } })}{/if}
                    {#if w.set_count} · {$_('coaching.set_count', { values: { count: w.set_count } })}{/if}
                    {#if w.duration_min} · {Math.round(w.duration_min)}m{/if}
                  </span>
                </div>
                <!-- Feedback at-a-glance: comment icon when this coach has
                     left a note, with a reply badge if the member responded.
                     A faint icon shows when ANY coach has a note (handoff
                     case) but the current coach hasn't. -->
                {#if w.my_feedback_count > 0}
                  <span class="workout-feedback-marker" class:has-reply={w.my_reply_count > 0}
                        title={w.my_reply_count > 0 ? $_('coaching.note_replied') : $_('coaching.note_left')}>
                    <span class="material-symbols-rounded">{w.my_reply_count > 0 ? 'mark_unread_chat_alt' : 'comment'}</span>
                  </span>
                {:else if w.feedback_count > 0}
                  <span class="workout-feedback-marker faint" title={$_('coaching.note_other_coach')}>
                    <span class="material-symbols-rounded">comment</span>
                  </span>
                {/if}
                {#if w.volume > 0}
                  <span class="workout-volume">{w.volume.toLocaleString()} {overview?.weight_unit || 'lbs'}</span>
                {/if}
                <span class="material-symbols-rounded chev">chevron_right</span>
              </button>
            {/each}
          {/if}
        </section>
      {/if}
    </div>
  </div>
{/if}

<!-- Assign Program Sheet — pre-scoped to the current memberId so the
     assignment lands on the right user without a separate member-picker step. -->
<Sheet open={showAssignProgram} on:close={() => showAssignProgram = false} title={$_('coaching.sheets.assign_program')}>
  <div class="prescribe-sheet">
    <p class="hint">{@html $_('coaching.assign_hint', { values: { name: `<strong>${escapeHtml(memberLabel(overview?.user))}</strong>` } })}</p>

    <div class="field">
      <label>{$_('coaching.program_label')}</label>
      {#if assignablePrograms.length === 0}
        <p class="empty-inline">{$_('coaching.create_program_first')}</p>
      {:else}
        <select class="form-input" bind:value={assignProgramId}>
          <option value={null}>{$_('coaching.choose_program')}</option>
          {#each assignablePrograms as p (p.id)}
            <option value={p.id}>{p.name}</option>
          {/each}
        </select>
      {/if}
    </div>

    <div class="field">
      <label>{$_('coaching.start_date')}</label>
      <DateInput bind:value={assignStartDate} />
    </div>

    <label class="checkbox-row">
      <input type="checkbox" bind:checked={assignMakeActive} />
      <span>
        <span class="cb-label">{$_('coaching.make_active')}</span>
        <span class="cb-hint">{$_('coaching.make_active_hint')}</span>
      </span>
    </label>

    <div class="form-actions">
      <button class="btn btn-secondary" on:click={() => showAssignProgram = false}>{$_('coaching.cancel')}</button>
      <button class="btn btn-primary" on:click={confirmAssignProgram} disabled={assigning || !assignProgramId}>
        {assigning ? $_('coaching.assigning') : $_('coaching.assign')}
      </button>
    </div>
  </div>
</Sheet>

<!-- Add Client: a request the person accepts or declines. -->
<RequestSheet bind:open={showAddClient} on:sent={onRequestSent} />

<!-- Workout Detail Sheet — read-only view of a member's completed workout
     with editable coach feedback (workout-level + per-exercise notes). -->
<Sheet open={showWorkoutDetail} on:close={() => showWorkoutDetail = false}
       title={workoutDetail?.name || $_('coaching.sheets.workout')}>
  <div class="workout-detail">
    {#if workoutDetailLoading}
      <Spinner block label={$_('training.loading_workout')} />
    {:else if !workoutDetail}
      <div class="empty-inline">{$_('coaching.workout_not_loaded')}</div>
    {:else}
      {@const unit = overview?.weight_unit || 'lbs'}
      {@const totalVolume = (workoutDetail.exercises || []).reduce((sum, ex) => {
        const lt = ex.load_type || 'bilateral';
        return sum + (ex.sets || []).filter(s => s.completed && !s.warmup && isRepSet(ex, s)).reduce((a, s) => {
          const w = s.weight || 0;
          if (lt === 'unilateral') {
            if (s.reps_l != null || s.reps_r != null) return a + w * ((s.reps_l || 0) + (s.reps_r || 0));
            return a + w * (s.reps || 0) * 2;
          }
          if (lt === 'paired') return a + w * (s.reps || 0) * 2;
          return a + w * (s.reps || 0);
        }, 0);
      }, 0)}
      <!-- The day was excused too (issue #121): trained anyway, it still says why. -->
      {#if workoutDetail.excused}
        <div class="wd-excused">
          <span class="material-symbols-rounded" aria-hidden="true">{excuseIcon(workoutDetail.excused.reason)}</span>
          <span>{$_('excused.banner', { values: { reason: $_(`excused.reason.${workoutDetail.excused.reason}`) } })}{#if workoutDetail.excused.note}{' · '}{workoutDetail.excused.note}{/if}</span>
        </div>
      {/if}
      <div class="wd-summary">
        <div class="wd-stat"><span class="wd-stat-val">{new Date(workoutDetail.date + 'T12:00:00').toLocaleDateString(dateLocale($locale), { weekday: 'short', month: 'short', day: 'numeric' })}</span><span class="wd-stat-label">{$_('coaching.date')}</span></div>
        <div class="wd-stat"><span class="wd-stat-val">{workoutDetail.duration_min ? Math.round(workoutDetail.duration_min) + 'm' : '—'}</span><span class="wd-stat-label">{$_('coaching.duration')}</span></div>
        <div class="wd-stat">
          <span class="wd-stat-val">{Math.round(totalVolume).toLocaleString()}</span>
          <span class="wd-stat-label">{$_('workout_summary.volume', { values: { unit } })}</span>
        </div>
      </div>

      {#if workoutDetail.notes}
        <div class="wd-notes">
          <span class="material-symbols-rounded" style="font-size:16px;color:var(--text-3)">sticky_note_2</span>
          <span>{workoutDetail.notes}</span>
        </div>
      {/if}

      <!-- Coach's workout-level feedback editor. Collapsed to a single
           CTA when empty; expands inline when the coach taps it or when
           a note already exists. -->
      <div class="wd-feedback">
        {#if !workoutEditorOpen}
          <button class="wd-add-workout-note" on:click={() => workoutEditorOpen = true}>
            <span class="material-symbols-rounded" style="font-size:16px">add_comment</span>
            {$_('coaching.add_workout_note')}
          </button>
        {:else}
          <div class="wd-feedback-head">
            <span class="material-symbols-rounded" style="font-size:16px;color:var(--accent)">comment</span>
            <span>{$_('coaching.note_for', { values: { name: memberLabel(overview?.user) } })}</span>
          </div>
          <textarea class="wd-feedback-input" rows="2"
            use:autofocus
            bind:value={workoutNote}
            placeholder={$_('coaching.feedback_ph')}></textarea>
          <div class="wd-feedback-actions">
            {#if workoutLevelFeedback().some(f => f.trainer_id === $currentUser?.id)}
              <button class="btn btn-secondary wd-feedback-save danger"
                      on:click={deleteWorkoutFeedback}
                      disabled={savingFeedback === 'workout'}>
                {$_('common.delete')}
              </button>
            {/if}
            <button class="btn btn-secondary wd-feedback-save"
                    on:click={() => { workoutEditorOpen = !!workoutNote?.trim(); }}>
              {$_('coaching.cancel')}
            </button>
            <button class="btn btn-primary wd-feedback-save" class:flashed={savedFlash === 'workout'}
                    on:click={saveWorkoutFeedback}
                    disabled={savingFeedback === 'workout' || !workoutNote?.trim()}>
              {#if savedFlash === 'workout'}<span class="material-symbols-rounded" style="font-size:16px">check</span>{:else}{savingFeedback === 'workout' ? $_('common.saving') : $_('coaching.save_note')}{/if}
            </button>
          </div>
        {/if}
        <!-- Read receipt + reply for the current trainer's own
             workout-level note. seen_by_member_at fires when the member
             taps Reply or opens this note in the inbox. -->
        {#each workoutLevelFeedback().filter(f => f.trainer_id === $currentUser?.id) as f}
          {#if f.seen_by_member_at && !f.member_reply}
            <div class="wd-receipt">
              <span class="material-symbols-rounded" style="font-size:13px">done_all</span>
              {$_('coaching.seen_by', { values: { name: memberLabel(overview?.user), when: relTime(f.seen_by_member_at) } })}
            </div>
          {/if}
          {#if f.member_reply}
            <div class="wd-reply">
              <div class="avatar-chip member sm">
                {#if overview?.user?.avatar_url}
                  <img src={resolveAssetUrl(overview.user.avatar_url)} alt="" />
                {:else}
                  {initials(overview?.user)}
                {/if}
              </div>
              <div class="wd-reply-body">
                <span class="wd-reply-label">
                  {f.member_replied_at
                    ? $_('coaching.replied_at', { values: { name: memberLabel(overview?.user), when: relTime(f.member_replied_at) } })
                    : $_('coaching.replied', { values: { name: memberLabel(overview?.user) } })}
                </span>
                <span class="wd-reply-text">{f.member_reply}</span>
              </div>
            </div>
          {/if}
        {/each}
        {#each workoutLevelFeedback().filter(f => f.trainer_id !== $currentUser?.id) as f}
          <div class="wd-feedback-other">
            <span class="wd-feedback-author">{f.trainer_name}:</span>
            <span>{f.note}</span>
          </div>
        {/each}
      </div>

      {#each (workoutDetail.exercises || []) as ex, idx}
        {@const done = (ex.sets || []).filter(s => s.completed)}
        {#if done.length > 0}
          {@const exFb = feedbackForExerciseIdx(idx)}
          {@const myFb = exFb.find(f => f.trainer_id === $currentUser?.id)}
          {@const isEditing = editingExerciseIdx === idx}
          <div class="wd-exercise">
            <div class="wd-ex-head">
              <span class="wd-ex-name">{ex.exercise_name}</span>
              <span class="wd-ex-count">{$_('coaching.set_count', { values: { count: done.length } })}</span>
              {#if (clipsByExercise.get(ex.uuid) || []).length}
              <!-- Only when there is something in it: an empty div here still
                   takes the margin-left:auto below, which pulled the set count
                   off the right edge on every exercise with no clip. -->
              <div class="wd-ex-clips">
              {#each clipsByExercise.get(ex.uuid) as clip (clip.id)}
                {@const setNo = clipSetNumber(ex, clip)}
                <button type="button" class="wd-ex-clip"
                  on:click={() => openClip(clip, idx)}>
                  <span class="material-symbols-rounded">play_circle</span>{
                    (clipsByExercise.get(ex.uuid) || []).length > 1 && setNo
                      ? $_('set_video.watch_set', { values: { n: setNo } })
                      : $_('set_video.watch')}
                </button>
              {/each}
              </div>
              {/if}
            </div>
            <div class="wd-sets">
              {#each done as s, i}
                <div class="wd-set" class:warmup={s.warmup}>
                  <span class="wd-set-n">{i + 1}{s.warmup ? ` ${$_('coaching.warmup_mark')}` : ''}</span>
                  {#if !isRepSet(ex, s)}
                    <span class="wd-set-detail">{s.weight ? `${s.weight} ${unit} × ` : ''}{fmtSetAmount(setKind(ex, s), s, distanceUnitOf(ex, unit === 'lbs'))}</span>
                  {:else}
                    <span class="wd-set-detail">{s.weight || 0} {unit} × {repsLabel(s)}</span>
                  {/if}
                  {#if s.rpe != null}<span class="wd-set-rpe">@ {s.rpe}</span>{/if}
                </div>
              {/each}
            </div>
            {#if ex.notes}
              <div class="wd-ex-notes">{ex.notes}</div>
            {/if}
            {#if isEditing}
              <div class="wd-ex-feedback-edit">
                <textarea class="wd-feedback-input" rows="2"
                  use:autofocus
                  bind:value={exerciseNotes[idx]}
                  placeholder={$_('coaching.note_on_ph', { values: { exercise: ex.exercise_name } })}></textarea>
                <div class="wd-feedback-actions">
                  {#if myFb}
                    <button class="btn btn-secondary danger" on:click={() => deleteExerciseFeedback(idx)}
                            disabled={savingFeedback === idx}>
                      {$_('common.delete')}
                    </button>
                  {/if}
                  <button class="btn btn-secondary" on:click={() => editingExerciseIdx = null}>{$_('coaching_dialogs.cancel')}</button>
                  <button class="btn btn-primary" class:flashed={savedFlash === idx}
                          on:click={() => saveExerciseFeedback(idx)}
                          disabled={savingFeedback === idx || !(exerciseNotes[idx] || '').trim()}>
                    {#if savedFlash === idx}<span class="material-symbols-rounded" style="font-size:16px">check</span>{:else}{savingFeedback === idx ? $_('common.saving') : $_('common.save')}{/if}
                  </button>
                </div>
              </div>
            {:else if myFb}
              <button class="wd-ex-feedback-mine" on:click={() => editingExerciseIdx = idx}>
                <span class="material-symbols-rounded" style="font-size:14px;color:var(--accent)">comment</span>
                <span class="wd-ex-feedback-text">{myFb.note}</span>
                <span class="material-symbols-rounded wd-edit-icon">edit</span>
              </button>
            {:else}
              <button class="wd-ex-feedback-add" on:click={() => editingExerciseIdx = idx}>
                <span class="material-symbols-rounded" style="font-size:14px">add_comment</span>
                {$_('coaching.add_exercise_note')}
              </button>
            {/if}
            {#if myFb?.seen_by_member_at && !myFb?.member_reply}
              <div class="wd-receipt">
                <span class="material-symbols-rounded" style="font-size:13px">done_all</span>
                {$_('coaching.seen_by', { values: { name: memberLabel(overview?.user), when: relTime(myFb.seen_by_member_at) } })}
              </div>
            {/if}
            {#if myFb?.member_reply}
              <div class="wd-reply">
                <div class="avatar-chip member sm">
                  {#if overview?.user?.avatar_url}
                    <img src={resolveAssetUrl(overview.user.avatar_url)} alt="" />
                  {:else}
                    {initials(overview?.user)}
                  {/if}
                </div>
                <div class="wd-reply-body">
                  <span class="wd-reply-label">
                    {myFb.member_replied_at
                      ? $_('coaching.replied_at', { values: { name: memberLabel(overview?.user), when: relTime(myFb.member_replied_at) } })
                      : $_('coaching.replied', { values: { name: memberLabel(overview?.user) } })}
                  </span>
                  <span class="wd-reply-text">{myFb.member_reply}</span>
                </div>
              </div>
            {/if}
            {#each exFb.filter(f => f.trainer_id !== $currentUser?.id) as f}
              <div class="wd-feedback-other">
                <span class="wd-feedback-author">{f.trainer_name}:</span>
                <span>{f.note}</span>
              </div>
            {/each}
          </div>
        {/if}
      {/each}
    {/if}
  </div>
</Sheet>

<!-- Edit Prescription Sheet — change date or notes after creating. -->
<Sheet open={showEditPrescription} on:close={() => showEditPrescription = false} title={$_('coaching.sheets.edit_prescription')}>
  <div class="prescribe-sheet">
    <p class="hint">{$_('coaching.edit_prescription_hint')}</p>

    <div class="field">
      <label>{$_('coaching.date')}</label>
      <DateInput bind:value={editPxDate} />
    </div>

    <div class="field">
      <label>{$_('coaching.notes')}</label>
      <textarea class="form-input" rows="3" bind:value={editPxNotes} placeholder={$_('coaching.notes_ph')}></textarea>
    </div>

    <div class="form-actions">
      <button class="btn btn-secondary" on:click={() => showEditPrescription = false}>{$_('coaching_dialogs.cancel')}</button>
      <button class="btn btn-primary" on:click={saveEditPrescription} disabled={editPxSaving}>
        {editPxSaving ? $_('common.saving') : $_('common.save')}
      </button>
    </div>
  </div>
</Sheet>

<!-- Prescribe Workout Sheet -->
<Sheet open={showPrescribe} on:close={() => showPrescribe = false} title={$_('coaching.sheets.prescribe')}>
  <div class="prescribe-sheet">
    <p class="hint">{$_('coaching.prescribe_hint')}</p>

    <div class="field">
      <label>{$_('coaching.date_optional')}</label>
      <DateInput bind:value={pxDate} />
    </div>

    <div class="field">
      <label>{$_('coaching.template')}</label>
      {#if pxPrograms.length === 0}
        <p class="empty-inline">{$_('coaching.create_workouts_first')}</p>
      {:else}
        <select class="form-input" bind:value={pxTemplateId}>
          <option value={null}>{$_('coaching.choose_workout')}</option>
          {#each pxPrograms as prog}
            <optgroup label={prog.name}>
              {#each prog.templates as t}
                <option value={t.id}>{t.name}</option>
              {/each}
            </optgroup>
          {/each}
        </select>
      {/if}
    </div>

    <div class="field">
      <label>{$_('coaching.notes_optional')}</label>
      <textarea class="form-input" rows="3" bind:value={pxNotes} placeholder={$_('coaching.notes_ph')}></textarea>
    </div>

    <div class="form-actions">
      <button class="btn btn-secondary" on:click={() => showPrescribe = false}>{$_('coaching_dialogs.cancel')}</button>
      <button class="btn btn-primary" on:click={savePrescription} disabled={pxSaving || !pxTemplateId}>
        {pxSaving ? $_('common.saving') : $_('coaching.prescribe')}
      </button>
    </div>
  </div>
</Sheet>

<SetVideoPlayer
  bind:open={clipOpen}
  media={clipMedia}
  coach={true}
  canDelete={false}
  workoutId={workoutDetail?.id ?? null}
  exerciseIdx={clipIdx}
  exerciseUuid={clipMedia?.exercise_uuid ?? null}
  subtitle={(workoutDetail?.exercises || [])[clipIdx]?.exercise_name || ''}
  on:noted={onClipNoted} />

<style>
  .page { padding-bottom: calc(var(--nav-h) + var(--safe-bottom) + var(--mini-player-h, 0px) + 16px); }
  .content { padding: 16px var(--page-px); display: flex; flex-direction: column; gap: 12px; }
  .back-btn { background: none; border: none; cursor: pointer; color: var(--text-2); padding: 6px; display: flex; border-radius: var(--radius-sm); }
  .back-btn:hover { background: var(--surface-2); }

  .empty { text-align: center; padding: 48px 24px; color: var(--text-3); }
  .empty-icon { font-size: 48px; margin-bottom: 12px; }
  .empty-title { font-size: 15px; font-weight: 600; color: var(--text-2); margin: 6px 0 2px; }
  .empty-hint { font-size: 13px; color: var(--text-3); margin: 0; }
  .empty-inline { padding: 10px 0; color: var(--text-3); font-size: 13px; text-align: center; }

  .member-card {
    display: flex; align-items: center; gap: 12px;
    padding: 14px; background: var(--surface-1); border: 1px solid var(--border);
    border-radius: var(--radius-lg); cursor: pointer; text-align: left;
    transition: background var(--dur-fast);
  }
  .member-card:hover { background: var(--surface-2); }
  .avatar {
    width: 44px; height: 44px; border-radius: 50%;
    background: var(--accent-dim); color: var(--accent);
    font-size: 17px; font-weight: 700;
    display: flex; align-items: center; justify-content: center;
    flex-shrink: 0;
    overflow: hidden;
  }
  .avatar-img { width: 100%; height: 100%; object-fit: cover; border-radius: 50%; }
  .member-info { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 3px; }
  .member-name { font-size: 15px; font-weight: 600; color: var(--text-1); }
  .member-sub { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; font-size: 12px; color: var(--text-3); }
  .tag { background: var(--accent-dim); color: var(--accent); padding: 2px 8px; border-radius: var(--radius-sm); font-weight: 600; }
  .muted { color: var(--text-3); }
  .chev { color: var(--text-3); }

  .card { background: var(--surface-1); border: 1px solid var(--border); border-radius: var(--radius-lg); padding: 16px; }
  .summary-card { }
  .summary-row { display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 12px; }
  .stat { display: flex; flex-direction: column; align-items: center; gap: 4px; min-width: 0; }
  .stat-val { font-size: 20px; font-weight: 700; color: var(--text-1); text-align: center; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 100%; }
  .stat-label { font-size: 11px; color: var(--text-3); text-transform: uppercase; letter-spacing: 0.05em; text-align: center; }

  .block { background: var(--surface-1); border: 1px solid var(--border); border-radius: var(--radius-lg); overflow: hidden; }
  .block-head { display: flex; align-items: center; justify-content: space-between; padding: 14px 16px; border-bottom: 1px solid var(--border); }
  .block-title { font-size: 14px; font-weight: 700; color: var(--text-1); margin: 0; }
  .btn.sm { padding: 6px 10px; font-size: 12px; height: auto; }

  .list-row {
    display: flex; align-items: center; gap: 12px;
    padding: 12px 16px; border-bottom: 1px solid var(--border);
  }
  .list-row:last-child { border-bottom: none; }
  .row-icon { color: var(--text-3); font-size: 20px; flex-shrink: 0; }
  .row-icon.done { color: var(--success); }
  .row-body { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
  .row-title { font-size: 13px; font-weight: 600; color: var(--text-1); }
  .row-sub { font-size: 11px; color: var(--text-3); }
  .row-paused { display: flex; align-items: center; gap: 4px; font-size: 11px; color: var(--text-3); }
  .row-paused .material-symbols-rounded { font-size: 14px; color: var(--excused); }

  .badge { font-size: 10px; font-weight: 700; padding: 2px 8px; border-radius: var(--radius-sm); text-transform: uppercase; letter-spacing: 0.05em; }
  .active-badge { background: var(--accent-dim); color: var(--accent); }

  .btn-icon-sm {
    background: none; border: none; cursor: pointer; color: var(--text-3);
    padding: 4px; display: flex; border-radius: var(--radius-xs); flex-shrink: 0;
  }
  .btn-icon-sm:hover { color: var(--text-1); background: var(--surface-2); }
  .btn-icon-sm.danger:hover { color: var(--danger); background: rgba(255,92,92,0.1); }
  .muted-sep { color: var(--text-3); margin-left: 4px; }

  /* Prescribe sheet */
  .prescribe-sheet { display: flex; flex-direction: column; gap: 14px; padding: 4px 0 8px; }
  .prescribe-sheet .hint { font-size: 13px; color: var(--text-3); margin: 0; line-height: 1.4; }
  .prescribe-sheet .field { display: flex; flex-direction: column; gap: 6px; }
  .prescribe-sheet .field label { font-size: 12px; font-weight: 600; color: var(--text-2); text-transform: uppercase; letter-spacing: 0.04em; }
  .prescribe-sheet .form-input {
    width: 100%;
    background: var(--surface-2); border: 1px solid var(--border);
    border-radius: var(--radius-sm); padding: 10px 12px;
    color: var(--text-1); font-size: 14px; font-family: inherit;
    outline: none;
  }
  .prescribe-sheet .form-input:focus { border-color: var(--accent); }
  .prescribe-sheet textarea.form-input { resize: vertical; min-height: 60px; }
  .prescribe-sheet .form-actions { display: flex; gap: 8px; justify-content: flex-end; margin-top: 4px; }
  .prescribe-sheet .form-actions .btn { flex: 1; height: 42px; }

  /* Workout-detail sheet */
  .workout-row {
    width: 100%;
    background: none; border: none; cursor: pointer; text-align: left;
  }
  .workout-row:hover { background: var(--surface-2); }
  .workout-volume {
    padding: 3px 10px; border-radius: var(--radius-full);
    background: var(--accent-dim); color: var(--accent);
    font-size: 11px; font-weight: 700; font-variant-numeric: tabular-nums;
    flex-shrink: 0;
  }
  .workout-feedback-marker {
    display: inline-flex; align-items: center; justify-content: center;
    color: var(--accent); flex-shrink: 0;
  }
  .workout-feedback-marker .material-symbols-rounded { font-size: 18px; }
  .workout-feedback-marker.faint { color: var(--text-3); }
  .workout-feedback-marker.has-reply {
    color: var(--accent);
    /* Subtle pulse so a fresh reply pulls the eye without being noisy. */
    animation: marker-pulse 2.5s ease-in-out infinite;
  }
  @keyframes marker-pulse {
    0%, 100% { opacity: 1; }
    50% { opacity: 0.55; }
  }
  .workout-detail { padding: 4px 0 12px; display: flex; flex-direction: column; gap: 14px; }
  .wd-summary {
    display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 8px;
    padding: 12px; background: var(--surface-2); border-radius: var(--radius-md);
  }
  .wd-stat { display: flex; flex-direction: column; align-items: center; gap: 2px; min-width: 0; }
  .wd-stat-val { font-size: 16px; font-weight: 700; color: var(--text-1); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 100%; font-variant-numeric: tabular-nums; }
  .wd-stat-label { font-size: 10px; font-weight: 700; letter-spacing: 0.06em; text-transform: uppercase; color: var(--text-3); }
  .wd-notes {
    display: flex; gap: 8px; align-items: flex-start;
    padding: 10px 12px; background: var(--surface-2); border-radius: var(--radius-md);
    font-size: 13px; color: var(--text-2); line-height: 1.4;
  }
  .wd-exercise {
    padding: 12px;
    background: var(--surface-2); border: 1px solid var(--border);
    border-radius: var(--radius-md);
  }
  /* Watch affordance on an exercise the member filmed. */
  .wd-ex-clip {
    display: inline-flex; align-items: center; gap: 4px;
    padding: 3px 10px 3px 6px; border-radius: 999px;
    background: var(--accent-dim); color: var(--accent);
    font-size: 12px; font-weight: 700;
  }
  .wd-ex-clip .material-symbols-rounded { font-size: 16px; }
  .wd-ex-clip:active { transform: scale(0.95); }

  .wd-ex-head {
    display: flex; align-items: center; justify-content: space-between;
    gap: 8px; flex-wrap: wrap;
    margin-bottom: 8px;
  }
  /* One chip per filmed set, kept together on the right and wrapping under
     the name rather than squeezing it. */
  .wd-ex-clips { margin-left: auto; display: flex; flex-wrap: wrap; gap: 6px; }
  .wd-ex-name { font-size: 14px; font-weight: 700; color: var(--text-1); }
  .wd-ex-count { font-size: 11px; color: var(--text-3); }
  .wd-sets { display: flex; flex-direction: column; gap: 4px; }
  .wd-set {
    display: flex; align-items: center; gap: 10px;
    font-size: 13px; font-variant-numeric: tabular-nums;
  }
  .wd-set.warmup { color: var(--text-3); font-style: italic; }
  .wd-set-n { color: var(--text-3); min-width: 32px; }
  .wd-set-detail { color: var(--text-1); font-weight: 600; }
  .wd-set-rpe { color: var(--accent); font-weight: 600; font-size: 12px; }
  .wd-ex-notes {
    margin-top: 8px; padding-top: 8px;
    border-top: 1px solid var(--border);
    font-size: 12px; color: var(--text-3); font-style: italic;
  }

  /* Coach feedback editor + display inside the detail sheet */
  .wd-feedback {
    background: color-mix(in srgb, var(--accent) 6%, transparent);
    border: 1px solid color-mix(in srgb, var(--accent) 22%, transparent);
    border-radius: var(--radius-md);
    padding: 12px;
    display: flex; flex-direction: column; gap: 8px;
  }
  .wd-feedback-head {
    display: flex; align-items: center; gap: 6px;
    font-size: 12px; font-weight: 700; letter-spacing: 0.04em;
    text-transform: uppercase; color: var(--text-3);
  }
  .wd-feedback-input {
    width: 100%;
    background: var(--surface-1); border: 1px solid var(--border);
    border-radius: var(--radius-md);
    padding: 10px 12px;
    color: var(--text-1); font-size: 14px; font-family: inherit;
    outline: none; resize: vertical; min-height: 56px;
  }
  .wd-feedback-input:focus { border-color: var(--accent); }
  .wd-feedback-actions {
    display: flex; justify-content: flex-end; gap: 8px;
  }
  .wd-feedback-save { height: 32px; padding: 0 14px; font-size: 12px; }
  .wd-add-workout-note {
    display: inline-flex; align-items: center; gap: 6px;
    background: none; border: 1px dashed var(--border);
    color: var(--text-2); font-size: 13px; font-weight: 600;
    padding: 8px 12px; border-radius: var(--radius-md); cursor: pointer;
    align-self: flex-start; font-family: inherit;
  }
  .wd-add-workout-note:hover { color: var(--accent); border-color: var(--accent); }
  .wd-feedback-other {
    margin-top: 6px; padding: 8px 10px;
    background: var(--surface-1); border-radius: var(--radius-sm);
    font-size: 12px; color: var(--text-2); line-height: 1.4;
  }
  .wd-feedback-author { font-weight: 700; color: var(--text-1); margin-right: 4px; }

  /* Member's reply — right-aligned + indented so the coach note + reply
     read as a back-and-forth conversation rather than two records. */
  .wd-reply {
    margin: 8px 0 4px 32px;  /* indent from the left so reply sits opposite the note */
    padding: 8px 10px;
    background: var(--surface-2); border: 1px solid var(--border);
    border-radius: var(--radius-md);
    border-bottom-right-radius: 4px;  /* bubble tail effect */
    display: flex; align-items: flex-start; gap: 6px;
  }
  .wd-reply-body { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
  .wd-reply-label { font-size: 11px; font-weight: 700; color: var(--text-3); text-transform: uppercase; letter-spacing: 0.04em; }
  .wd-reply-text { font-size: 13px; color: var(--text-1); line-height: 1.4; white-space: pre-wrap; }

  /* Read receipt — small, subtle, sits below the coach's note when the
     member has acknowledged it but hasn't replied yet. */
  .wd-receipt {
    margin-top: 4px;
    display: flex; align-items: center; gap: 4px;
    font-size: 11px; color: var(--text-3);
    padding-left: 2px;
  }
  .wd-receipt .material-symbols-rounded { color: var(--accent); }

  /* Danger variant for the secondary delete button in feedback editors */
  .btn-secondary.danger { color: var(--danger); border-color: color-mix(in srgb, var(--danger) 40%, var(--border)); }
  .btn-secondary.danger:hover { background: color-mix(in srgb, var(--danger) 12%, transparent); }

  .wd-ex-feedback-edit {
    margin-top: 8px; padding-top: 8px;
    border-top: 1px solid var(--border);
    display: flex; flex-direction: column; gap: 8px;
  }
  .wd-ex-feedback-mine, .wd-ex-feedback-add {
    margin-top: 8px;
    width: 100%;
    display: flex; align-items: center; gap: 8px;
    padding: 8px 10px;
    background: var(--surface-1); border: 1px dashed var(--border);
    border-radius: var(--radius-sm);
    color: var(--text-2); font-size: 12px; cursor: pointer;
    text-align: left; font-family: inherit;
  }
  .wd-ex-feedback-mine {
    background: color-mix(in srgb, var(--accent) 8%, transparent);
    border: 1px solid color-mix(in srgb, var(--accent) 30%, transparent);
    color: var(--text-1);
  }
  .wd-ex-feedback-text { flex: 1; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .wd-edit-icon { font-size: 14px; color: var(--text-3); flex-shrink: 0; }
  .wd-ex-feedback-mine:hover, .wd-ex-feedback-add:hover { background: var(--accent-dim); }

  /* Assign-program "make active" checkbox row */
  .checkbox-row {
    display: flex; align-items: flex-start; gap: 10px;
    padding: 8px 0; cursor: pointer;
  }
  .checkbox-row input[type="checkbox"] {
    margin-top: 3px; flex-shrink: 0;
    accent-color: var(--accent);
  }
  .cb-label { display: block; font-size: 14px; font-weight: 600; color: var(--text-1); }
  .cb-hint  { display: block; font-size: 12px; color: var(--text-3); margin-top: 2px; }

  /* Header Add button */
  .header-actions { display: flex; gap: 8px; align-items: center; }
  .btn-primary-sm {
    display: flex; align-items: center; gap: 4px;
    padding: 8px 14px; font-size: 13px; font-weight: 600;
    background: var(--accent); color: var(--accent-text);
    border: none; border-radius: var(--radius-md); cursor: pointer;
  }
  .btn-primary-sm .material-symbols-rounded { font-size: 18px; }

  /* Activity feed */
  .activity-block { padding: 0; }
  .activity-row {
    width: 100%;
    background: none; border: none; cursor: pointer;
    text-align: left;
    border-bottom: 1px solid var(--border);
    padding: 12px 16px;
  }
  .activity-row:last-child { border-bottom: none; }
  .activity-row:hover { background: var(--surface-2); }
  .activity-row.unread { background: color-mix(in srgb, var(--accent) 6%, transparent); }
  .activity-row .row-action { color: var(--text-3); font-weight: 500; }
  .unread-pill {
    display: inline-block; margin-left: 6px;
    background: var(--accent); color: white;
    font-size: 11px; font-weight: 700;
    padding: 1px 7px; border-radius: var(--radius-full);
    line-height: 1.4;
  }
  .unread-dot {
    width: 8px; height: 8px; border-radius: 50%;
    background: var(--accent); flex-shrink: 0;
  }
  .px-waiting { color: var(--accent); }
  .px-excused { color: var(--excused); font-weight: 600; }
  .wd-excused {
    display: flex; align-items: flex-start; gap: 8px; margin: 0 0 12px;
    padding: 10px 12px; border-radius: var(--radius-md);
    background: color-mix(in srgb, var(--excused) 10%, var(--surface-1));
    border-left: 3px solid var(--excused);
    font-size: 13px; color: var(--text-2); line-height: 1.4; overflow-wrap: anywhere;
  }
  .wd-excused .material-symbols-rounded { font-size: 18px; color: var(--excused); }
  .excused-row .row-sub { white-space: normal; overflow-wrap: anywhere; }
  .btn-link {
    background: none; border: none; cursor: pointer;
    color: var(--accent); font-size: 12px; font-weight: 600;
    padding: 4px 6px; border-radius: var(--radius-sm);
  }
  .btn-link:hover { background: var(--accent-dim); }

  .header-action {
    margin-left: auto;
    background: none; border: none; cursor: pointer;
    color: var(--text-3); padding: 6px; border-radius: var(--radius-sm);
    display: flex;
  }
  .header-action:hover { color: var(--text-1); background: var(--surface-2); }
  .header-action.danger:hover { color: var(--danger); background: rgba(255,92,92,0.1); }

  /* Avatar unread badge */
  .avatar-wrap { position: relative; flex-shrink: 0; }
  .avatar-badge {
    position: absolute; top: -4px; right: -4px;
    background: var(--accent); color: white;
    font-size: 10px; font-weight: 700;
    min-width: 18px; height: 18px;
    border-radius: 50%;
    display: flex; align-items: center; justify-content: center;
    border: 2px solid var(--surface-1);
    padding: 0 4px;
  }
</style>

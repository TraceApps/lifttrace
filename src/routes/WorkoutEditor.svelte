<script>
  import { closeOnBack } from '../lib/back-stack.js';
  import { onMount } from 'svelte';
  import { push } from 'svelte-spa-router';
  import { _ } from 'svelte-i18n';
  import { escapeHtml } from '../lib/escape-html.js';
  import { LtApi } from '../lib/api.js';
  import { onSyncChanges, newestRead } from '../lib/sync-refresh.js';
  import { mergeTemplate } from '../lib/editor-merge.js';
  import { currentUser, userMgmtActive } from '../stores/auth.js';
  import { diffTombstones } from '../lib/workout-uuid.js';
  import { showSuccess, showError } from '../stores/toast.js';
  import { exerciseLoadTypes, exerciseSetTypes, exerciseDistanceUnits, trackRpe, weightUnit } from '../stores/settings.js';
  import { resolveLoadType, resolveSetType, parseDuration, startSetType, distanceUnitOf, toMeters, maskDurationInput, fmtSetDuration, lastCompletedSession } from '../lib/workout.js';
  import TemplateSpecRow from '../components/programs/TemplateSpecRow.svelte';
  import ExercisePicker from '../components/exercises/ExercisePicker.svelte';
  import ExerciseInfoSheet from '../components/exercises/ExerciseInfoSheet.svelte';
  import Sheet from '../components/ui/Sheet.svelte';
  import Spinner from '../components/ui/Spinner.svelte';
  import ActionSheet from '../components/ui/ActionSheet.svelte';
  import LoadTypeMenu from '../components/ui/LoadTypeMenu.svelte';

  export let params = {};

  let template = null;
  let loading = true;
  let showPicker = false;
  let saving = false;

  $: exercises = template?.exercises || [];

  // ── Superset grouping ──────────────────────────────────────────────
  $: groups = (() => {
    const out = [];
    let i = 0;
    while (i < exercises.length) {
      const ex = exercises[i];
      const ssId = ex.superset_id;
      if (ssId != null && ex.superset_size > 1) {
        const members = [];
        const startI = i;
        while (i < exercises.length && exercises[i].superset_id === ssId) {
          members.push({ ...exercises[i], _globalIdx: i });
          i++;
        }
        out.push({ type: 'superset', id: ssId, targetSets: members[0]?.target_sets || 1, exercises: members });
      } else {
        out.push({ type: 'single', id: `s${i}`, exercises: [{ ...ex, _globalIdx: i }] });
        i++;
      }
    }
    return out;
  })();

  // Existing superset list for "add to" picker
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

  // ── ActionSheet state ──────────────────────────────────────────────
  let asOpen = false;
  let asTitle = '';
  let asActions = [];
  let asTargetIdx = -1;

  // Superset picker
  let ssPickerOpen = false;
  let ssPickerMode = ''; // 'join' | 'new'
  let newSsPicks = [];

  // (set count is per-exercise now, no shared editor needed)

  // Superset-level action sheet
  let ssAsOpen = false;
  let ssAsActions = [];
  let ssAsTargetId = null;

  // ── Lifecycle ──────────────────────────────────────────────────────
  // Snapshot of exercises exactly as loaded, so save() can diff against
  // it to find explicit deletions (issue #85). This file previously
  // never tracked deletions at all: removing an exercise just edited
  // the local array, and Option C's merge treats anything the client's
  // resent list doesn't mention -- without an explicit tombstone -- as
  // a concurrent addition from another device and keeps it, so the
  // "deleted" exercise silently reappeared after every save. Matches
  // stores/workout.js's _snapshotByDate: no deep clone needed since
  // every mutation in this file replaces exercise/set objects and
  // arrays immutably rather than editing them in place.
  let _originalExercises = [];

  // A workout in someone else's program (a coach's, assigned to you) opens
  // read-only, as the server only lets the program's maker change it. Only
  // when the maker is known to be another account.
  let programMaker = null;
  $: othersProgram = !!($userMgmtActive && $currentUser && programMaker != null && programMaker !== $currentUser.id);

  // The copy the editor opened with, or last took in from a sync: what you
  // changed is what differs from it (lib/editor-merge.js).
  let _base = null;
  const _copy = v => JSON.parse(JSON.stringify(v ?? null));
  const newest = newestRead();

  onMount(async () => {
    const isNewest = newest();
    try {
      const got = await LtApi.getTemplate(params.templateId);
      if (isNewest()) { template = got; _originalExercises = template?.exercises || []; _base = _copy(template); }
    }
    catch(e) { showError(e.message); }
    loading = false;
    try { programMaker = (await LtApi.getProgram(params.programId))?.created_by ?? null; } catch {}
  });

  // A sync that changed this workout (on the web, or by its coach) shows here
  // at once: each field you haven't changed in the editor takes the new
  // value, and the ones you have keep yours. One deleted elsewhere says so,
  // and can't be saved. While a sheet or menu is open, a save is out, or you
  // are in one of the exercises' fields (a list taken in would move it under
  // you), the read waits until you're done.
  let gone = false;
  let syncWaiting = false;
  let inField = false;
  const isField = el => !!el?.matches?.('input, textarea, select');
  function onFocusOut(e) { inField = isField(e.relatedTarget) && e.currentTarget.contains(e.relatedTarget); }
  $: syncBusy = loading || saving || inField || showPicker || asOpen || ssPickerOpen || ssAsOpen || ssMergePickerOpen || infoSheetOpen || loadMenuIdx != null;
  async function refreshFromSync() {
    if (!template || gone) return;
    const isNewest = newest();
    let fresh;
    try { fresh = await LtApi.getTemplate(params.templateId); }
    catch { return; } // what is shown stays
    if (!isNewest() || !template) return;
    if (syncBusy) { syncWaiting = true; return; } // something opened while it was read
    if (!fresh) { gone = true; return; }
    const { template: merged, listFrom } = mergeTemplate(_base, template, fresh);
    template = merged;
    if (listFrom === 'fresh') _originalExercises = fresh.exercises || [];
    _base = _copy(fresh);
  }
  onMount(() => onSyncChanges(() => { if (syncBusy) syncWaiting = true; else refreshFromSync(); }, ['templates', 'programs']));
  $: if (!syncBusy && syncWaiting) { syncWaiting = false; refreshFromSync(); }

  // ── Helpers ────────────────────────────────────────────────────────
  function newSsId() {
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  }

  function commit(arr) {
    template.exercises = [...arr];
  }

  function recalcSuperset(arr, ssId) {
    const members = arr.filter(e => e.superset_id === ssId);
    if (members.length < 2) {
      // Dissolve — not enough members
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

  // ── Core mutations ─────────────────────────────────────────────────
  function moveUp(idx) {
    if (idx <= 0) return;
    const arr = [...exercises];
    [arr[idx - 1], arr[idx]] = [arr[idx], arr[idx - 1]];
    commit(arr);
  }

  function moveDown(idx) {
    if (idx >= exercises.length - 1) return;
    const arr = [...exercises];
    [arr[idx], arr[idx + 1]] = [arr[idx + 1], arr[idx]];
    commit(arr);
  }

  function removeExercise(idx) {
    const arr = [...exercises];
    const removed = arr.splice(idx, 1)[0];
    if (removed.superset_id) recalcSuperset(arr, removed.superset_id);
    commit(arr);
  }

  function removeFromSuperset(idx) {
    const arr = [...exercises];
    const ssId = arr[idx].superset_id;
    const leaving = { ...arr[idx], superset_id: undefined, superset_size: undefined, superset_position: undefined };
    arr.splice(idx, 1);
    // Same rule as the Diary: the superset block is a run of consecutive
    // members, so an exercise leaving from the middle moves below the block
    // instead of splitting it. Only moves when it would actually split the
    // group; addToSuperset does the mirror of this on the way in.
    const remaining = [];
    if (ssId) arr.forEach((e, i) => { if (e.superset_id === ssId) remaining.push(i); });
    const splitsGroup = remaining.some(i => i < idx) && remaining.some(i => i >= idx);
    arr.splice(splitsGroup ? remaining[remaining.length - 1] + 1 : idx, 0, leaving);
    if (ssId) recalcSuperset(arr, ssId);
    commit(arr);
    showSuccess($_('workout_editor.toast.removed_from_ss'));
  }

  function addToSuperset(idx, targetSsId) {
    const arr = [...exercises];
    const ex = arr.splice(idx, 1)[0];
    // Find last member of target superset and insert after
    let insertAt = -1;
    for (let i = arr.length - 1; i >= 0; i--) {
      if (arr[i].superset_id === targetSsId) { insertAt = i + 1; break; }
    }
    if (insertAt < 0) insertAt = arr.length;
    ex.superset_id = targetSsId;
    arr.splice(insertAt, 0, ex);
    recalcSuperset(arr, targetSsId);
    // Copy target_sets from the group
    const groupSets = arr.find(e => e.superset_id === targetSsId)?.target_sets;
    if (groupSets) ex.target_sets = groupSets;
    commit(arr);
    showSuccess($_('workout_editor.toast.added_to_ss'));
  }

  function createSuperset(indices) {
    // indices = array of globalIdx values to group
    if (indices.length < 2) return;
    const ssId = newSsId();
    const arr = [...exercises];
    // Extract exercises, assign superset metadata
    const extracted = indices.sort((a, b) => b - a).map(i => arr.splice(i, 1)[0]);
    extracted.reverse();
    for (let i = 0; i < extracted.length; i++) {
      extracted[i].superset_id = ssId;
      extracted[i].superset_size = extracted.length;
      extracted[i].superset_position = i;
      extracted[i].target_sets = extracted[0].target_sets || 3;
    }
    // Insert group where the first exercise was
    const insertAt = Math.min(...indices.map(i => Math.min(i, arr.length)));
    arr.splice(insertAt, 0, ...extracted);
    commit(arr);
    showSuccess($_('workout_editor.toast.ss_created'));
  }

  function dissolveSuperset(ssId) {
    const arr = [...exercises];
    for (const ex of arr) {
      if (ex.superset_id === ssId) {
        ex.superset_id = undefined;
        ex.superset_size = undefined;
        ex.superset_position = undefined;
      }
    }
    commit(arr);
    showSuccess($_('workout_editor.toast.ss_dissolved'));
  }


  // ── ActionSheet handlers ───────────────────────────────────────────
  // Load-type chip state — which exercise (by idx) has its load-type
  // menu open, and whether the "Remember for this exercise" checkbox
  // is ticked. Same UX as ExerciseCard in the Diary so the template
  // editor and live logging feel consistent.
  let loadMenuIdx = null;
  let rememberLoadType = false;
  // The chip's own rect, taken at the click. One menu serves every row, so
  // the trigger cannot be held in a single `bind:this` the way a one-card
  // component does it: the rect is what tells the menu which chip it
  // belongs to (issue #116).
  let loadMenuAnchor = null;
  function toggleLoadMenu(e, idx) {
    if (loadMenuIdx === idx) { loadMenuIdx = null; return; }
    loadMenuAnchor = e.currentTarget.getBoundingClientRect();
    loadMenuIdx = idx;
  }
  function exLoadType(ex) {
    // Full four-tier resolution: per-instance → library default →
    // client-side per-user pref → 'bilateral'. See src/lib/workout.js
    // resolveLoadType. The library value lands on the exercise object
    // via the picker's include-library-fields fetch (Diary + editor
    // both populate `_library_load_type` when available).
    return resolveLoadType(
      ex,
      ex._library_load_type != null ? ex._library_load_type : (ex.exercise_load_type || null),
      $exerciseLoadTypes,
    );
  }
  // Reps, time (issue #89), distance or calories (issue #119). A template
  // has no logged sets, so its own prescription stands in as the data: a
  // template that already says "Plank, 60 reps" keeps showing reps, exactly
  // as starting it would, and is never flipped by a default added later.
  function exSetType(ex) {
    const amounts = (src) => ({
      duration_sec: parseDuration(src.duration) || 0,
      distance_m: toMeters(src.distance) || 0,
      calories: parseInt(src.calories) || 0,
    });
    const prescribed = ex.set_specs?.length
      ? ex.set_specs.map(s => ({ reps: parseInt(s.reps) || 0, ...amounts(s) }))
      : [{ reps: parseInt(ex.target_reps) || 0, ...amounts({ duration: ex.target_duration, distance: ex.target_distance, calories: ex.target_calories }) }];
    return resolveSetType(
      { ...ex, sets: prescribed },
      ex._library_set_type != null ? ex._library_set_type : (ex.exercise_set_type || null),
      $exerciseSetTypes,
    );
  }
  const SET_TYPE_ICON = { time: 'timer', distance: 'route', calories: 'local_fire_department' };
  // The unit a distance exercise's targets are typed in (issue #119).
  function exDistanceUnit(ex) {
    return distanceUnitOf(ex, $weightUnit === 'lbs', $exerciseDistanceUnits);
  }
  function pickSetType(idx, next) {
    const ex = exercises[idx];
    const updated = [...exercises];
    // A distance exercise keeps the unit its targets are typed in.
    updated[idx] = { ...ex, set_type: next, ...(next === 'distance' && !ex.distance_unit ? { distance_unit: exDistanceUnit(ex) } : {}) };
    // commit(), not `exercises = updated`: `exercises` is derived from
    // template.exercises, and save() sends template.exercises. Assigning the
    // derived value showed the new chip and sent the old data, so the choice
    // came back undone on the next visit. Every other edit here already went
    // through commit(); these two did not.
    commit(updated);
    loadMenuIdx = null;
    if (rememberLoadType && ex.exercise_id != null) {
      exerciseSetTypes.update(curr => ({ ...(curr || {}), [ex.exercise_id]: next }));
    }
  }
  // Targets already typed stay as typed: they now read in the new unit.
  function pickDistanceUnit(idx, next) {
    const ex = exercises[idx];
    const updated = [...exercises];
    updated[idx] = { ...ex, distance_unit: next };
    commit(updated);
    if (rememberLoadType && ex.exercise_id != null) {
      exerciseDistanceUnits.update(curr => ({ ...(curr || {}), [ex.exercise_id]: next }));
    }
  }
  function pickLoadType(idx, next) {
    const ex = exercises[idx];
    const updated = [...exercises];
    updated[idx] = { ...ex, load_type: next };
    commit(updated);          // see pickSetType: the derived array is not what saves
    loadMenuIdx = null;
    if (rememberLoadType && ex.exercise_id != null) {
      exerciseLoadTypes.update(curr => ({ ...(curr || {}), [ex.exercise_id]: next }));
    }
  }

  function openExActions(idx) {
    const ex = exercises[idx];
    const inSs = ex.superset_id != null && ex.superset_size > 1;
    asTargetIdx = idx;
    asTitle = ex.exercise_name;

    const actions = [];
    if (idx > 0) actions.push({ label: $_('workout_editor.move_up'), icon: 'keyboard_double_arrow_up', value: 'move_up' });
    if (idx < exercises.length - 1) actions.push({ label: $_('workout_editor.move_down'), icon: 'keyboard_double_arrow_down', value: 'move_down' });

    actions.push({ label: $_('training.replace_exercise'), icon: 'swap_horiz', value: 'replace' });

    if (inSs) {
      actions.push({ label: $_('training.remove_from_superset'), icon: 'link_off', value: 'leave_ss' });
    } else {
      if (existingSupersets.length > 0) {
        actions.push({ label: $_('training.join_superset'), icon: 'link', value: 'join_ss' });
      }
      actions.push({ label: $_('training.new_superset'), icon: 'add_link', value: 'new_ss' });
    }

    actions.push({ label: $_('training.delete_exercise'), icon: 'delete', value: 'delete', danger: true });
    asActions = actions;
    asOpen = true;
  }

  function handleExAction(e) {
    const val = e.detail.value;
    const idx = asTargetIdx;
    asOpen = false;
    switch (val) {
      case 'move_up':  moveUp(idx); break;
      case 'move_down': moveDown(idx); break;
      case 'leave_ss': removeFromSuperset(idx); break;
      case 'join_ss':
        ssPickerMode = 'join';
        ssPickerOpen = true;
        break;
      case 'new_ss':
        ssPickerMode = 'new';
        newSsPicks = [];
        ssPickerOpen = true;
        break;
      case 'replace':
        replacingIdx = idx;
        showPicker = true;
        break;
      case 'delete': removeExercise(idx); break;
    }
  }

  function replaceExercise(idx, newEx) {
    const arr = [...exercises];
    // Preserve everything except exercise identity — sets, reps, weight,
    // target_sets/reps/weight, notes, superset membership all stay
    arr[idx] = {
      ...arr[idx],
      exercise_id: newEx.id,
      exercise_name: newEx.name,
    };
    commit(arr);
    showSuccess($_('workout_editor.toast.replaced_with', { values: { name: newEx.name } }));
  }

  function handleJoinSuperset(ssId) {
    ssPickerOpen = false;
    addToSuperset(asTargetIdx, ssId);
  }

  function handleCreateSuperset() {
    ssPickerOpen = false;
    if (newSsPicks.length === 0) return;
    createSuperset([asTargetIdx, ...newSsPicks]);
    newSsPicks = [];
  }

  function mergeSupersets(sourceSsId, targetSsId) {
    const arr = [...exercises];
    // Move all source exercises into target superset
    for (const ex of arr) {
      if (ex.superset_id === sourceSsId) {
        ex.superset_id = targetSsId;
      }
    }
    // Gather all target members, move them to be consecutive
    const members = arr.filter(e => e.superset_id === targetSsId);
    const nonMembers = arr.filter(e => e.superset_id !== targetSsId);
    // Find first member's original position
    const firstIdx = arr.findIndex(e => e.superset_id === targetSsId);
    // Rebuild array: everything before first member, then all members, then rest
    const before = [];
    const after = [];
    let placed = false;
    for (const ex of nonMembers) {
      const origIdx = arr.indexOf(ex);
      if (!placed && origIdx >= firstIdx) { placed = true; }
      if (placed) after.push(ex);
      else before.push(ex);
    }
    const result = [...before, ...members, ...after];
    recalcSuperset(result, targetSsId);
    commit(result);
    showSuccess($_('workout_editor.toast.ss_merged'));
  }

  // Superset-level actions
  function openSsActions(ssId) {
    ssAsTargetId = ssId;
    const members = exercises.filter(e => e.superset_id === ssId);
    const otherSupersets = existingSupersets.filter(ss => ss.id !== ssId);
    const actions = [
      { label: $_('training.add_to_superset'), icon: 'add', value: 'add_ex' },
    ];
    if (otherSupersets.length > 0) {
      actions.push({ label: $_('training.merge_superset'), icon: 'merge', value: 'merge_ss' });
    }
    actions.push({ label: $_('training.dissolve_superset'), icon: 'link_off', value: 'dissolve', danger: true });
    ssAsActions = actions;
    ssAsOpen = true;
  }

  // Merge picker
  let ssMergePickerOpen = false;

  function handleSsAction(e) {
    const val = e.detail.value;
    ssAsOpen = false;
    switch (val) {
      case 'add_ex':
        addingToSsId = ssAsTargetId;
        showPicker = true;
        break;
      case 'merge_ss':
        ssMergePickerOpen = true;
        break;
      case 'dissolve':
        dissolveSuperset(ssAsTargetId);
        break;
    }
  }

  function handleMerge(targetSsId) {
    ssMergePickerOpen = false;
    mergeSupersets(ssAsTargetId, targetSsId);
  }

  let addingToSsId = null; // when adding exercise directly into a superset
  let replacingIdx = null; // when using the picker to swap an existing exercise

  // Exercise info sheet
  let infoSheetOpen = false;
  let infoSheetExerciseId = null;
  let infoSheetExerciseName = null;
  let infoSheetIdx = -1;
  function openExInfo(idx) {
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

  // ── Add exercise ───────────────────────────────────────────────────
  async function addExercise(ex) {
    showPicker = false;

    // Replace mode: swap identity of the targeted exercise, keep everything else
    if (replacingIdx != null) {
      replaceExercise(replacingIdx, ex);
      replacingIdx = null;
      return;
    }

    // Pre-fill load_type from the user's per-exercise preference so a
    // template that uses DB Curl picks up "Per side" automatically when
    // the user has chosen Remember once. The template stores it so that
    // when loaded into a diary, the convention travels with the workout.
    const savedLoadType = ex.id != null && $exerciseLoadTypes
      ? $exerciseLoadTypes[ex.id] : null;
    // Same default chain as the Diary (issues #89, #119): what you last
    // logged of it, then the library, then remembered choice, then the name
    // list. A timed, distance or calorie exercise starts with an amount to
    // fill in, not a "10 reps" it would have to clear. One you have logged
    // with reps stays reps, whatever its name.
    const remembered = ex.id != null ? $exerciseSetTypes?.[ex.id] : null;
    // undefined when the history can't be read: no guess from the name then.
    let last = null;
    if (ex.id != null) {
      try { last = lastCompletedSession(await LtApi.getWorkoutHistory(ex.id)) || null; } catch { last = undefined; }
    }
    const startType = startSetType(last === undefined ? undefined : (last?.completed || null),
      ex.set_type, remembered, ex.name, last?.set_type);
    const startTimed = startType !== 'reps';
    const amountTarget = { time: 'target_duration', distance: 'target_distance', calories: 'target_calories' }[startType];
    const newEx = {
      exercise_id: ex.id,
      exercise_name: ex.name,
      target_sets: 3,
      target_reps: startTimed ? '' : '10',
      target_weight: '',
      notes: '',
      sets: [],
      ...(savedLoadType && savedLoadType !== 'bilateral' ? { load_type: savedLoadType } : {}),
      ...(startTimed ? { set_type: startType, [amountTarget]: '' } : {}),
      ...(startType === 'distance' ? { distance_unit: exDistanceUnit({ exercise_id: ex.id, exercise_name: ex.name }) } : {}),
    };

    if (addingToSsId) {
      // Add directly into a superset
      const arr = [...exercises, newEx];
      const idx = arr.length - 1;
      addToSuperset.call ? null : null; // can't call directly, need to inline
      // Find last member and insert after
      let insertAt = arr.length - 1;
      for (let i = arr.length - 2; i >= 0; i--) {
        if (arr[i].superset_id === addingToSsId) { insertAt = i + 1; break; }
      }
      // Move the new exercise to the right spot
      const moved = arr.splice(arr.length - 1, 1)[0];
      moved.superset_id = addingToSsId;
      arr.splice(insertAt, 0, moved);
      recalcSuperset(arr, addingToSsId);
      const groupSets = arr.find(e => e.superset_id === addingToSsId)?.target_sets;
      if (groupSets) moved.target_sets = groupSets;
      commit(arr);
      addingToSsId = null;
      showSuccess($_('workout_editor.toast.added_to_ss'));
    } else {
      template.exercises = [...exercises, newEx];
    }
  }

  function updateExercise(idx, field, value) {
    const updated = [...exercises];
    updated[idx] = { ...updated[idx], [field]: value };
    template.exercises = updated;
  }

  // ── Multi-week progression matrix (issue #13) ───────────────────────
  // A program's duration_weeks (joined onto the template) drives a Week tab
  // strip. Week 1 keeps mirroring the flat target_* / exercise-level defaults
  // (full back-compat); weeks 2..N live in the exercise's optional weeks[]
  // array. Field name mapping between the strip's fields and the flat keys:
  const FLAT_FIELD = { sets: 'target_sets', reps: 'target_reps', weight: 'target_weight', duration: 'target_duration', distance: 'target_distance', calories: 'target_calories', tempo: 'tempo', rest_sec: 'rest_sec' };
  $: durationWeeks = template?.duration_weeks || 1;
  let activeWeek = 1;
  $: if (activeWeek > durationWeeks) activeWeek = durationWeeks;

  // Read a field's value for a specific plan week (1-based). Week 1 (or a
  // non-progressed program) reads the flat keys; later weeks read weeks[wk-1].
  function fieldFor(ex, field, wk) {
    if (durationWeeks <= 1 || wk === 1) {
      const v = ex?.[FLAT_FIELD[field]];
      return v == null ? '' : v;
    }
    const v = ex?.weeks?.[wk - 1]?.[field];
    return v == null ? '' : v;
  }
  // `wk` is passed explicitly (always `activeWeek`) at every call site so the
  // template expression names activeWeek and Svelte re-reads the field when
  // you switch weeks. Reading activeWeek only inside the body wouldn't create
  // that dependency, so the inputs would stay stuck on week 1.
  function weekVal(ex, field, wk) { return fieldFor(ex, field, wk); }

  // Write a field for the active week. Empty clears the key so sparse week
  // rows inherit the exercise-level default (matches the diary's resolveWeek).
  function setWeekVal(idx, field, value) {
    const empty = value === '' || value == null || (typeof value === 'number' && Number.isNaN(value));
    if (durationWeeks <= 1 || activeWeek === 1) {
      const fallback = (field === 'sets' || field === 'rest_sec') ? 0 : '';
      updateExercise(idx, FLAT_FIELD[field], empty ? fallback : value);
      return;
    }
    const updated = [...exercises];
    const ex = { ...updated[idx] };
    const weeks = [...(ex.weeks || [])];
    while (weeks.length < activeWeek) weeks.push(null);
    const entry = { ...(weeks[activeWeek - 1] || {}) };
    if (empty) delete entry[field];
    else entry[field] = value;
    weeks[activeWeek - 1] = entry;
    ex.weeks = weeks;
    updated[idx] = ex;
    template.exercises = updated;
  }

  const WEEK_FIELDS = ['sets', 'reps', 'weight', 'duration', 'distance', 'calories', 'tempo', 'rest_sec'];

  // Return a copy of `ex` with week `src`'s effective values written into
  // week `dst`'s entry (creating the sparse array slot as needed).
  function withWeekCopied(ex, src, dst) {
    const nx = { ...ex };
    const weeks = [...(nx.weeks || [])];
    while (weeks.length < dst) weeks.push(null);
    const entry = {};
    for (const f of WEEK_FIELDS) {
      const v = fieldFor(ex, f, src);
      if (v !== '' && v != null) entry[f] = v;
    }
    weeks[dst - 1] = entry;
    nx.weeks = weeks;
    return nx;
  }

  // Does exercise `ex`'s week `wk` prescription differ from week `wk+1`'s?
  // Drives the "dirty" state of the copy controls — copying is only offered
  // when it would actually change the next week. `wk`/`dw` are passed
  // explicitly so the template expressions depend on activeWeek/durationWeeks
  // and re-evaluate when you switch weeks.
  function weekDiffersFromNext(ex, wk, dw) {
    if (wk >= dw) return false;
    return WEEK_FIELDS.some(f =>
      String(fieldFor(ex, f, wk) ?? '') !== String(fieldFor(ex, f, wk + 1) ?? '')
    );
  }

  // Strip-level: is there any exercise whose current week differs from next?
  $: canCopyWeek = activeWeek < durationWeeks
    && exercises.some(ex => weekDiffersFromNext(ex, activeWeek, durationWeeks));

  // Duplicate the active week's uniform prescription into the next week for
  // every exercise — coaches typically fill Week 1 then tweak later weeks.
  // Advances to the copied week so the result is visible for tweaking.
  function copyWeekToNext() {
    if (activeWeek >= durationWeeks) return;
    const src = activeWeek, dst = activeWeek + 1;
    template.exercises = exercises.map(ex => withWeekCopied(ex, src, dst));
    activeWeek = dst;
  }

  // Per-exercise: copy just this exercise's active-week values into next week.
  // Stays on the current week so the coach can keep copying/tweaking others.
  function copyExerciseWeekToNext(idx) {
    if (activeWeek >= durationWeeks) return;
    const updated = [...exercises];
    updated[idx] = withWeekCopied(updated[idx], activeWeek, activeWeek + 1);
    template.exercises = updated;
  }

  // ── Per-set targets (e.g. pyramid sets) ─────────────────────────────
  // When ex.set_specs is an array, each set has its own {weight, reps}.
  // When absent, the uniform target_sets × target_reps @ target_weight is used.

  function enablePerSet(idx) {
    const ex = exercises[idx];
    const count = ex.target_sets || 3;
    // Seed specs from current uniform targets
    const specs = Array.from({ length: count }, () => ({
      weight: ex.target_weight || '',
      reps: ex.target_reps || '',
      ...(ex.target_duration ? { duration: ex.target_duration } : {}),
      ...(ex.target_distance ? { distance: ex.target_distance } : {}),
      ...(ex.target_calories ? { calories: ex.target_calories } : {}),
    }));
    const updated = [...exercises];
    updated[idx] = { ...ex, set_specs: specs };
    template.exercises = updated;
  }

  function disablePerSet(idx) {
    const ex = exercises[idx];
    const updated = [...exercises];
    const { set_specs, ...rest } = ex;
    updated[idx] = rest;
    template.exercises = updated;
  }

  function updateSpec(idx, setIdx, field, value) {
    const updated = [...exercises];
    const ex = { ...updated[idx] };
    const specs = [...(ex.set_specs || [])];
    specs[setIdx] = { ...specs[setIdx], [field]: value };
    ex.set_specs = specs;
    ex.target_sets = specs.length;
    updated[idx] = ex;
    template.exercises = updated;
  }

  /** Set or clear the round-number override on a spec.
   *  Asymmetric supersets (addons, drop sets, partial pairings) work by
   *  pinning a spec to a specific round so the diary's round-gate fires
   *  correctly. A null/undefined value falls back to position+1.
   *
   *  When the user types a number on one row, the same delta cascades
   *  forward to every subsequent spec in this exercise (matching the
   *  behavior in Diary's ExerciseCard.updateSet). Saves the lifter from
   *  re-typing every following round number when they shift the start. */
  function updateSpecNumber(idx, setIdx, raw) {
    const updated = [...exercises];
    const ex = { ...updated[idx] };
    const specs = [...(ex.set_specs || [])];
    const n = parseInt(raw, 10);

    if (!Number.isFinite(n) || n === setIdx + 1) {
      // Cleared on this row — also clear every later override since the
      // shift is no longer well-defined.
      const { number, ...rest } = specs[setIdx] || {};
      specs[setIdx] = rest;
      for (let i = setIdx + 1; i < specs.length; i++) {
        if (specs[i]?.number != null) {
          const { number: _drop, ...rest2 } = specs[i];
          specs[i] = rest2;
        }
      }
    } else {
      specs[setIdx] = { ...specs[setIdx], number: n };
      const delta = n - (setIdx + 1);
      if (delta !== 0) {
        for (let i = setIdx + 1; i < specs.length; i++) {
          const auto = i + 1;
          const newNum = auto + delta;
          if (newNum >= 1 && newNum <= 99) {
            specs[i] = { ...specs[i], number: newNum };
          }
        }
      }
    }

    ex.set_specs = specs;
    ex.target_sets = specs.length;
    updated[idx] = ex;
    template.exercises = updated;
  }

  function addSpecSet(idx) {
    const updated = [...exercises];
    const ex = { ...updated[idx] };
    const specs = [...(ex.set_specs || [])];
    const last = specs[specs.length - 1] || { weight: '', reps: '' };
    specs.push({
      weight: last.weight, reps: last.reps,
      ...(last.duration ? { duration: last.duration } : {}),
      ...(last.distance ? { distance: last.distance } : {}),
      ...(last.calories ? { calories: last.calories } : {}),
    });
    ex.set_specs = specs;
    ex.target_sets = specs.length;
    updated[idx] = ex;
    template.exercises = updated;
  }

  function removeSpecSet(idx, setIdx) {
    const updated = [...exercises];
    const ex = { ...updated[idx] };
    const specs = (ex.set_specs || []).filter((_, i) => i !== setIdx);
    if (specs.length === 0) {
      const { set_specs, ...rest } = ex;
      updated[idx] = rest;
    } else {
      ex.set_specs = specs;
      ex.target_sets = specs.length;
      updated[idx] = ex;
    }
    template.exercises = updated;
  }

  async function save() {
    if (gone) return;
    saving = true;
    try {
      const deleted_uuids = diffTombstones(_originalExercises, template.exercises);
      await LtApi.updateTemplate(params.templateId, { name: template.name, exercises: template.exercises, deleted_uuids });
      showSuccess($_('workout_editor.toast.saved'));
      push(`/programs/${params.programId}`);
    } catch(e) { showError(e.message); }
    saving = false;
  }

</script>

<div class="page">
  <header class="page-header">
    <button class="back-btn" on:click={() => push(`/programs/${params.programId}`)}>
      <span class="material-symbols-rounded">arrow_back</span>
    </button>
    {#if template}
      <input class="title-input" type="text" bind:value={template.name} placeholder={$_('workout_editor.name_ph')} readonly={othersProgram} />
      {#if !othersProgram}
      <button class="btn btn-primary save-btn" on:click={save} disabled={saving || gone}>
        {saving ? $_('common.saving') : $_('common.save')}
      </button>
      {/if}
    {:else}
      <span class="title-input" style="flex:1"></span>
    {/if}
  </header>

  {#if loading}
    <Spinner block label={$_('training.loading_workout')} />
  {:else if template}
    <div class="content" on:focusin={e => inField = isField(e.target)} on:focusout={onFocusOut}>
      {#if gone}
        <div class="gone-banner" role="status">
          <span class="material-symbols-rounded" style="font-size:16px">delete</span>
          {$_('workout_editor.gone')}
        </div>
      {/if}
      {#if durationWeeks > 1}
        <!-- Week tab strip — switches which plan week's targets are edited.
             The copy arrow sits between the active week and the next, and is
             only enabled when the current week actually differs from next. -->
        <div class="week-strip">
          {#each Array(durationWeeks) as _w, i}
            <button class="week-tab" class:active={activeWeek === i + 1} on:click={() => activeWeek = i + 1}>
              {$_('workout_editor.week', { values: { n: i + 1 } })}
            </button>
            {#if activeWeek === i + 1 && i + 1 < durationWeeks}
              <button class="week-copy-arrow" disabled={!canCopyWeek}
                on:click={copyWeekToNext}
                title={canCopyWeek
                  ? $_('workout_editor.copy_week', { values: { from: activeWeek, to: activeWeek + 1 } })
                  : $_('workout_editor.week_matches', { values: { from: activeWeek, to: activeWeek + 1 } })}
                aria-label={$_('workout_editor.copy_week_aria')}>
                <span class="material-symbols-rounded">arrow_forward</span>
              </button>
            {/if}
          {/each}
        </div>
      {/if}
      {#if exercises.length === 0}
        <div class="empty">
          <span class="material-symbols-rounded">playlist_add</span>
          <p>{$_('workout_editor.empty_hint')}</p>
        </div>
      {:else}
        {#each groups as group (group.id)}
          {#if group.type === 'superset'}
            <!-- Superset block -->
            <div class="superset-block">
              <div class="ss-header">
                <span class="material-symbols-rounded ss-icon">link</span>
                <span class="ss-label">{$_('workout_editor.superset')}</span>
                <span class="ss-count">{$_('workout_editor.ex_count', { values: { count: group.exercises.length } })}</span>
                <button class="btn-icon-xs ss-menu" on:click={() => openSsActions(group.id)} title={$_('workout_editor.ss_options')}>
                  <span class="material-symbols-rounded">more_horiz</span>
                </button>
              </div>

              <div class="ss-body">
                {#each group.exercises as ex, i}
                  {@const idx = ex._globalIdx}
                  <!-- svelte-ignore a11y-no-static-element-interactions -->
                  <div class="exercise-item ss-item"
                    on:contextmenu|preventDefault={() => openExActions(idx)}
                  >
                    <div class="ss-connector-wrap">
                      <div class="ss-dot"></div>
                      {#if i < group.exercises.length - 1}
                        <div class="ss-line"></div>
                      {/if}
                    </div>
                    <div class="ex-content">
                      <div class="ex-header">
                        <div class="reorder-btns">
                          {#if idx > 0}
                            <button class="btn-icon-xs" on:click|stopPropagation={() => moveUp(idx)} title={$_('workout_editor.move_up')}>
                              <span class="material-symbols-rounded">keyboard_double_arrow_up</span>
                            </button>
                          {/if}
                          {#if idx < exercises.length - 1}
                            <button class="btn-icon-xs" on:click|stopPropagation={() => moveDown(idx)} title={$_('workout_editor.move_down')}>
                              <span class="material-symbols-rounded">keyboard_double_arrow_down</span>
                            </button>
                          {/if}
                        </div>
                        <span class="ex-name">{ex.exercise_name}</span>
                        {#each [exLoadType(ex)] as lt}
                          <button type="button" class="load-chip" class:non-default={lt !== 'bilateral' || exSetType(ex) !== 'reps'}
                                  on:click|stopPropagation={(e) => toggleLoadMenu(e, idx)}
                                  title={$_('workout_editor.load_type')}>
                            {#if lt === 'paired'}<span class="material-symbols-rounded">compare_arrows</span>{$_('workout_editor.load_paired')}
                            {:else if lt === 'unilateral'}<span class="material-symbols-rounded">swap_horiz</span>{$_('workout_editor.load_unilateral')}
                            {:else if exSetType(ex) === 'reps'}<span class="material-symbols-rounded">straighten</span>{/if}{#if exSetType(ex) !== 'reps'}<span class="material-symbols-rounded">{SET_TYPE_ICON[exSetType(ex)]}</span>{$_(`exercise_card.set_type_${exSetType(ex)}`)}{/if}
                          </button>
                        {/each}
                        <button type="button" class="btn-icon-sm" on:click|stopPropagation={() => openExInfo(idx)} title={$_('workout_editor.view_details')} aria-label={$_('workout_editor.view_details')}>
                          <span class="material-symbols-rounded">info</span>
                        </button>
                        {#if durationWeeks > 1 && activeWeek < durationWeeks}
                          <button type="button" class="ex-week-copy" disabled={!weekDiffersFromNext(ex, activeWeek, durationWeeks)}
                            on:click|stopPropagation={() => copyExerciseWeekToNext(idx)}
                            title={weekDiffersFromNext(ex, activeWeek, durationWeeks)
                              ? $_('workout_editor.copy_ex_week', { values: { from: activeWeek, to: activeWeek + 1 } })
                              : $_('workout_editor.week_matches', { values: { from: activeWeek, to: activeWeek + 1 } })}
                            aria-label={$_('workout_editor.copy_ex_week_aria', { values: { to: activeWeek + 1 } })}>
                            <span class="material-symbols-rounded">arrow_forward</span>{activeWeek + 1}
                          </button>
                        {/if}
                        <button type="button" class="btn-icon-sm" on:click|stopPropagation={() => openExActions(idx)} title={$_('workout_editor.options')}>
                          <span class="material-symbols-rounded">more_vert</span>
                        </button>
                      </div>
                      {#if ex.set_specs && ex.set_specs.length > 0}
                        <div class="per-set-rows">
                          {#each ex.set_specs as spec, setIdx}
                            <TemplateSpecRow
                              {spec}
                              {setIdx}
                              loadType={exLoadType(ex)}
                      setType={exSetType(ex)}
                      distanceUnit={exDistanceUnit(ex)}
                              trackRpe={$trackRpe}
                              showNumberPicker={true}
                              onUpdate={(field, value) => updateSpec(idx, setIdx, field, value)}
                              onUpdateNumber={(raw) => updateSpecNumber(idx, setIdx, raw)}
                              onRemove={() => removeSpecSet(idx, setIdx)}
                            />
                          {/each}
                          <div class="per-set-actions">
                            <button class="per-set-add" on:click={() => addSpecSet(idx)}>
                              <span class="material-symbols-rounded">add</span> {$_('workout_editor.add_set')}
                            </button>
                            <button class="per-set-link" on:click={() => disablePerSet(idx)}>{$_('workout_editor.use_uniform')}</button>
                          </div>
                        </div>
                      {:else}
                        <div class="ex-fields three-col">
                          <div class="field">
                            <label>{$_('workout_editor.sets')}</label>
                            <input type="number" value={weekVal(ex, 'sets', activeWeek)} on:input={e => setWeekVal(idx, 'sets', parseInt(e.target.value))} placeholder="—" />
                          </div>
                          {#if exSetType(ex) === 'time'}
                            <div class="field">
                              <label>{$_('workout_editor.duration')}</label>
                              <input type="text" inputmode="numeric" value={weekVal(ex, 'duration', activeWeek)} on:input={e => { const v = maskDurationInput(e.target.value); e.target.value = v; setWeekVal(idx, 'duration', v); }} on:blur={e => { const v = fmtSetDuration(parseDuration(e.target.value)); e.target.value = v; setWeekVal(idx, 'duration', v); }} placeholder="0:00" />
                            </div>
                          {:else if exSetType(ex) === 'distance'}
                            <div class="field">
                              <label>{$_('exercise_card.distance')} <span class="unit">({exDistanceUnit(ex)})</span></label>
                              <input type="text" inputmode="decimal" value={weekVal(ex, 'distance', activeWeek)} on:input={e => setWeekVal(idx, 'distance', e.target.value)} placeholder="0" />
                            </div>
                          {:else if exSetType(ex) === 'calories'}
                            <div class="field">
                              <label>{$_('exercise_card.calories')}</label>
                              <input type="number" inputmode="numeric" value={weekVal(ex, 'calories', activeWeek)} on:input={e => setWeekVal(idx, 'calories', e.target.value)} placeholder="0" />
                            </div>
                          {:else}
                            <div class="field">
                              <label>{$_('workout_editor.reps')}</label>
                              <input type="text" value={weekVal(ex, 'reps', activeWeek)} on:input={e => setWeekVal(idx, 'reps', e.target.value)} placeholder={$_('workout_editor.reps_ph')} />
                            </div>
                          {/if}
                          <div class="field">
                            <label>{$_('workout_editor.weight')}</label>
                            <input type="text" value={weekVal(ex, 'weight', activeWeek)} on:input={e => setWeekVal(idx, 'weight', e.target.value)} placeholder={$weightUnit === 'kg' ? $_('workout_editor.weight_ph_kg') : $_('workout_editor.weight_ph_lb')} />
                          </div>
                        </div>
                        <div class="ex-fields two-col">
                          <div class="field">
                            <label>{$_('workout_editor.tempo')}</label>
                            <input type="text" value={weekVal(ex, 'tempo', activeWeek)} on:input={e => setWeekVal(idx, 'tempo', e.target.value)} placeholder={$_('workout_editor.tempo_ph')} />
                          </div>
                          <div class="field">
                            <label>{$_('workout_editor.rest')} <span class="unit">(s)</span></label>
                            <input type="number" value={weekVal(ex, 'rest_sec', activeWeek)} on:input={e => setWeekVal(idx, 'rest_sec', parseInt(e.target.value))} placeholder={$_('workout_editor.rest_ph')} />
                          </div>
                        </div>
                        <button class="per-set-link" on:click={() => enablePerSet(idx)}>
                          <span class="material-symbols-rounded" style="font-size:14px">tune</span>
                          {$_('workout_editor.per_set_link')}
                        </button>
                      {/if}
                      <input class="notes-input" type="text" value={ex.notes || ''} on:input={e => updateExercise(idx, 'notes', e.target.value)} placeholder={$_('workout_editor.notes_ph')} />
                    </div>
                  </div>
                {/each}
              </div>
            </div>

          {:else}
            <!-- Single exercise -->
            {@const ex = group.exercises[0]}
            {@const idx = ex._globalIdx}
            <!-- svelte-ignore a11y-no-static-element-interactions -->
            <div class="exercise-item single-item"
              on:contextmenu|preventDefault={() => openExActions(idx)}
            >
              <div class="ex-header">
                <div class="reorder-btns">
                  {#if idx > 0}
                    <button class="btn-icon-xs" on:click|stopPropagation={() => moveUp(idx)} title={$_('workout_editor.move_up')}>
                      <span class="material-symbols-rounded">keyboard_double_arrow_up</span>
                    </button>
                  {/if}
                  {#if idx < exercises.length - 1}
                    <button class="btn-icon-xs" on:click|stopPropagation={() => moveDown(idx)} title={$_('workout_editor.move_down')}>
                      <span class="material-symbols-rounded">keyboard_double_arrow_down</span>
                    </button>
                  {/if}
                </div>
                <span class="ex-sets-badge">{ex.target_sets || 1}×</span>
                <span class="ex-name">{ex.exercise_name}</span>
                {#each [exLoadType(ex)] as lt}
                  <button type="button" class="load-chip" class:non-default={lt !== 'bilateral' || exSetType(ex) !== 'reps'}
                          on:click|stopPropagation={(e) => toggleLoadMenu(e, idx)}
                          title={$_('workout_editor.load_type')}>
                    {#if lt === 'paired'}<span class="material-symbols-rounded">compare_arrows</span>{$_('workout_editor.load_paired')}
                    {:else if lt === 'unilateral'}<span class="material-symbols-rounded">swap_horiz</span>{$_('workout_editor.load_unilateral')}
                    {:else if exSetType(ex) === 'reps'}<span class="material-symbols-rounded">straighten</span>{/if}{#if exSetType(ex) !== 'reps'}<span class="material-symbols-rounded">{SET_TYPE_ICON[exSetType(ex)]}</span>{$_(`exercise_card.set_type_${exSetType(ex)}`)}{/if}
                  </button>
                {/each}
                <button type="button" class="btn-icon-sm" on:click|stopPropagation={() => openExInfo(idx)} title={$_('workout_editor.view_details')} aria-label={$_('workout_editor.view_details')}>
                  <span class="material-symbols-rounded">info</span>
                </button>
                {#if durationWeeks > 1 && activeWeek < durationWeeks}
                  <button type="button" class="ex-week-copy" disabled={!weekDiffersFromNext(ex, activeWeek, durationWeeks)}
                    on:click|stopPropagation={() => copyExerciseWeekToNext(idx)}
                    title={weekDiffersFromNext(ex, activeWeek, durationWeeks)
                      ? $_('workout_editor.copy_ex_week', { values: { from: activeWeek, to: activeWeek + 1 } })
                      : $_('workout_editor.week_matches', { values: { from: activeWeek, to: activeWeek + 1 } })}
                    aria-label={$_('workout_editor.copy_ex_week_aria', { values: { to: activeWeek + 1 } })}>
                    <span class="material-symbols-rounded">arrow_forward</span>{activeWeek + 1}
                  </button>
                {/if}
                <button type="button" class="btn-icon-sm" on:click|stopPropagation={() => openExActions(idx)} title={$_('workout_editor.options')}>
                  <span class="material-symbols-rounded">more_vert</span>
                </button>
              </div>
              {#if ex.set_specs && ex.set_specs.length > 0}
                <div class="per-set-rows">
                  {#each ex.set_specs as spec, setIdx}
                    <TemplateSpecRow
                      {spec}
                      {setIdx}
                      loadType={exLoadType(ex)}
                      setType={exSetType(ex)}
                      distanceUnit={exDistanceUnit(ex)}
                      trackRpe={$trackRpe}
                      showNumberPicker={false}
                      onUpdate={(field, value) => updateSpec(idx, setIdx, field, value)}
                      onUpdateNumber={(raw) => updateSpecNumber(idx, setIdx, raw)}
                      onRemove={() => removeSpecSet(idx, setIdx)}
                    />
                  {/each}
                  <div class="per-set-actions">
                    <button class="per-set-add" on:click={() => addSpecSet(idx)}>
                      <span class="material-symbols-rounded">add</span> {$_('workout_editor.add_set')}
                    </button>
                    <button class="per-set-link" on:click={() => disablePerSet(idx)}>{$_('workout_editor.use_uniform')}</button>
                  </div>
                </div>
              {:else}
                <div class="ex-fields three-col">
                  <div class="field">
                    <label>{$_('workout_editor.sets')}</label>
                    <input type="number" value={weekVal(ex, 'sets', activeWeek)} on:input={e => setWeekVal(idx, 'sets', parseInt(e.target.value))} placeholder="—" />
                  </div>
                  {#if exSetType(ex) === 'time'}
                    <div class="field">
                      <label>{$_('workout_editor.duration')}</label>
                      <input type="text" inputmode="numeric" value={weekVal(ex, 'duration', activeWeek)} on:input={e => { const v = maskDurationInput(e.target.value); e.target.value = v; setWeekVal(idx, 'duration', v); }} on:blur={e => { const v = fmtSetDuration(parseDuration(e.target.value)); e.target.value = v; setWeekVal(idx, 'duration', v); }} placeholder="0:00" />
                    </div>
                  {:else if exSetType(ex) === 'distance'}
                    <div class="field">
                      <label>{$_('exercise_card.distance')} <span class="unit">({exDistanceUnit(ex)})</span></label>
                      <input type="text" inputmode="decimal" value={weekVal(ex, 'distance', activeWeek)} on:input={e => setWeekVal(idx, 'distance', e.target.value)} placeholder="0" />
                    </div>
                  {:else if exSetType(ex) === 'calories'}
                    <div class="field">
                      <label>{$_('exercise_card.calories')}</label>
                      <input type="number" inputmode="numeric" value={weekVal(ex, 'calories', activeWeek)} on:input={e => setWeekVal(idx, 'calories', e.target.value)} placeholder="0" />
                    </div>
                  {:else}
                    <div class="field">
                      <label>{$_('workout_editor.reps')}</label>
                      <input type="text" value={weekVal(ex, 'reps', activeWeek)} on:input={e => setWeekVal(idx, 'reps', e.target.value)} placeholder={$_('workout_editor.reps_ph')} />
                    </div>
                  {/if}
                  <div class="field">
                    <label>{$_('workout_editor.weight')}</label>
                    <input type="text" value={weekVal(ex, 'weight', activeWeek)} on:input={e => setWeekVal(idx, 'weight', e.target.value)} placeholder={$weightUnit === 'kg' ? $_('workout_editor.weight_ph_kg') : $_('workout_editor.weight_ph_lb')} />
                  </div>
                </div>
                <div class="ex-fields two-col">
                  <div class="field">
                    <label>{$_('workout_editor.tempo')}</label>
                    <input type="text" value={weekVal(ex, 'tempo', activeWeek)} on:input={e => setWeekVal(idx, 'tempo', e.target.value)} placeholder={$_('workout_editor.tempo_ph')} />
                  </div>
                  <div class="field">
                    <label>{$_('workout_editor.rest')} <span class="unit">(s)</span></label>
                    <input type="number" value={weekVal(ex, 'rest_sec', activeWeek)} on:input={e => setWeekVal(idx, 'rest_sec', parseInt(e.target.value))} placeholder={$_('workout_editor.rest_ph')} />
                  </div>
                </div>
                <button class="per-set-link" on:click={() => enablePerSet(idx)}>
                  <span class="material-symbols-rounded" style="font-size:14px">tune</span>
                  {$_('workout_editor.per_set_link')}
                </button>
              {/if}
              <input class="notes-input" type="text" value={ex.notes || ''} on:input={e => updateExercise(idx, 'notes', e.target.value)} placeholder={$_('workout_editor.notes_ph')} />
            </div>
          {/if}
        {/each}
      {/if}

      <button class="add-btn" on:click={() => { addingToSsId = null; showPicker = true; }}>
        <span class="material-symbols-rounded">add</span>
        {$_('workout_editor.add_exercise')}
      </button>
    </div>
  {/if}
</div>

<!-- Exercise picker -->
<Sheet open={showPicker} wide on:close={() => { showPicker = false; addingToSsId = null; replacingIdx = null; }} height="full">
  <ExercisePicker on:select={e => addExercise(e.detail)} />
</Sheet>

<!-- One Load Type chooser for every row: it is portaled to <body> and
     positioned from the clicked chip's rect, so it cannot be clipped by a
     superset's overflow or drift away from the exercise (issue #116). -->
{#if loadMenuIdx != null && exercises[loadMenuIdx]}
  <LoadTypeMenu
    anchor={loadMenuAnchor}
    loadType={exLoadType(exercises[loadMenuIdx])}
    setType={exSetType(exercises[loadMenuIdx])}
    distanceUnit={exDistanceUnit(exercises[loadMenuIdx])}
    bind:remember={rememberLoadType}
    on:pickLoad={(e) => pickLoadType(loadMenuIdx, e.detail)}
    on:pickSetType={(e) => pickSetType(loadMenuIdx, e.detail)}
    on:pickDistanceUnit={(e) => pickDistanceUnit(loadMenuIdx, e.detail)}
    on:close={() => loadMenuIdx = null} />
{/if}

<!-- Exercise info sheet -->
<ExerciseInfoSheet bind:open={infoSheetOpen} exerciseId={infoSheetExerciseId} exerciseName={infoSheetExerciseName} on:replace={handleInfoReplace} />

<!-- Exercise action sheet -->
<ActionSheet
  bind:open={asOpen}
  title={asTitle}
  actions={asActions}
  on:select={handleExAction}
  on:cancel={() => asOpen = false}
/>

<!-- Superset action sheet -->
<ActionSheet
  bind:open={ssAsOpen}
  title={$_('workout_editor.ss_options')}
  actions={ssAsActions}
  on:select={handleSsAction}
  on:cancel={() => ssAsOpen = false}
/>

<!-- Superset picker: join existing or create new -->
<Sheet open={ssPickerOpen} on:close={() => ssPickerOpen = false}>
  <div class="ss-picker">
    {#if ssPickerMode === 'join'}
      <h3 class="picker-title">{$_('workout_editor_ss.add_to_superset')}</h3>
      <p class="picker-hint">{$_('workout_editor_ss.join_hint')}</p>
      {#each existingSupersets as ss}
        <button class="ss-option" on:click={() => handleJoinSuperset(ss.id)}>
          <span class="material-symbols-rounded" style="color:var(--accent)">link</span>
          <div class="ss-option-info">
            {#each ss.names as name, i}
              <span class="ss-option-name">{name}{i < ss.names.length - 1 ? ' + ' : ''}</span>
            {/each}
          </div>
          <span class="material-symbols-rounded" style="color:var(--text-3)">chevron_right</span>
        </button>
      {/each}
    {:else if ssPickerMode === 'new'}
      <h3 class="picker-title">{$_('workout_editor_ss.create_superset')}</h3>
      <p class="picker-hint">{@html $_('workout_editor_ss.create_hint', { values: { name: `<strong>${escapeHtml(exercises[asTargetIdx]?.exercise_name)}</strong>` } })}</p>
      <div class="pick-list">
        {#each exercises as ex, i}
          {#if i !== asTargetIdx && !(ex.superset_id != null && ex.superset_size > 1)}
            <label class="pick-row">
              <input type="checkbox" bind:group={newSsPicks} value={i} />
              <span class="pick-name">{ex.exercise_name}</span>
            </label>
          {/if}
        {/each}
      </div>
      <button class="btn btn-primary pick-confirm" disabled={newSsPicks.length === 0} on:click={handleCreateSuperset}>
        {$_('workout_editor_ss.create_confirm', { values: { count: newSsPicks.length + 1 } })}
      </button>
    {/if}
  </div>
</Sheet>

<!-- Merge superset picker -->
<Sheet open={ssMergePickerOpen} on:close={() => ssMergePickerOpen = false}>
  <div class="ss-picker">
    <h3 class="picker-title">{$_('workout_editor_ss.merge_into_superset')}</h3>
    <p class="picker-hint">{$_('workout_editor_ss.merge_hint')}</p>
    {#each existingSupersets.filter(s => String(s.id) !== String(ssAsTargetId)) as ss}
      <button class="ss-option" on:click={() => handleMerge(ss.id)}>
        <span class="material-symbols-rounded" style="color:var(--accent)">merge</span>
        <div class="ss-option-info">
          {#each ss.names as name, i}
            <span class="ss-option-name">{name}{i < ss.names.length - 1 ? ' + ' : ''}</span>
          {/each}
        </div>
        <span class="material-symbols-rounded" style="color:var(--text-3)">chevron_right</span>
      </button>
    {/each}
  </div>
</Sheet>

<style>
  .gone-banner {
    display: flex; align-items: center; gap: 8px;
    padding: 10px 14px; margin-bottom: 8px;
    background: color-mix(in srgb, var(--warning) 10%, transparent);
    border: 1px solid color-mix(in srgb, var(--warning) 25%, transparent);
    border-radius: var(--radius-md);
    font-size: 13px; color: var(--warning);
  }
  .page { min-height: 100dvh; background: var(--bg); padding-bottom: calc(var(--nav-h) + var(--safe-bottom) + var(--mini-player-h, 0px) + 16px); }

  /* page-header styled globally in base.css */
  .back-btn { background: none; border: none; cursor: pointer; color: var(--text-2); padding: 6px; display: flex; border-radius: var(--radius-sm); flex-shrink: 0; }
  .back-btn:hover { background: var(--surface-2); }
  /* min-width: 0, or the box keeps a text field's own width and pushes Save off a narrow screen (#172). */
  .title-input { flex: 1; min-width: 0; background: none; border: none; outline: none; font-size: 18px; font-weight: 700; color: var(--text-1); font-family: inherit; }
  .save-btn { flex-shrink: 0; padding: 8px 16px; font-size: 13px; border-radius: var(--radius-md); }

  .content { padding: 16px var(--page-px); display: flex; flex-direction: column; gap: 12px; }

  /* ── Superset ─────────────────────────────────────────────────── */
  .superset-block { border: 2px solid var(--accent); border-radius: var(--radius-xl); overflow: hidden; background: var(--bg); }
  .ss-header {
    display: flex; align-items: center; gap: 8px;
    padding: 10px 14px;
    background: linear-gradient(135deg, var(--accent-dim), transparent);
    border-bottom: 1px solid var(--border);
  }
  .ss-icon { font-size: 16px; color: var(--accent); }
  .ss-label { font-size: 12px; font-weight: 700; color: var(--accent); text-transform: uppercase; letter-spacing: 0.06em; }
  .ss-count { font-size: 11px; color: var(--text-3); flex: 1; }
  .ss-menu { margin-left: auto; }

  .ss-body { padding: 4px 0 8px; }
  .ss-item { display: flex; gap: 0; padding: 0 !important; border: none !important; border-radius: 0 !important; background: none !important; }
  .ss-connector-wrap { display: flex; flex-direction: column; align-items: center; width: 32px; flex-shrink: 0; padding-top: 18px; position: relative; }
  .ss-dot { width: 10px; height: 10px; border-radius: 50%; background: var(--accent); z-index: 1; flex-shrink: 0; box-shadow: 0 0 8px var(--accent-dim); }
  .ss-line { width: 2px; flex: 1; background: var(--accent-dim); margin-top: -1px; }
  .ex-content { flex: 1; min-width: 0; padding: 8px 14px 8px 4px; }

  /* ── Exercise items ───────────────────────────────────────────── */
  .exercise-item { background: var(--surface-1); border: 1px solid var(--border); border-radius: var(--radius-lg); padding: 14px; }

  .ex-header { display: flex; align-items: center; gap: 6px; margin-bottom: 8px; position: relative; }

  /* Load-type chip + menu — same affordance as the Diary's ExerciseCard
     so the template author can pin the convention (Per side / Alternating)
     and it travels into the diary when the template is loaded. */
  .load-chip {
    display: inline-flex; align-items: center; gap: 3px;
    background: none; border: 1px dashed var(--border);
    color: var(--text-3); cursor: pointer; font-family: inherit;
    font-size: 10px; font-weight: 700; letter-spacing: 0.04em;
    text-transform: uppercase;
    padding: 2px 7px; border-radius: var(--radius-full);
    flex-shrink: 0;
  }
  .load-chip:hover { color: var(--text-1); border-color: var(--text-2); }
  .load-chip .material-symbols-rounded { font-size: 12px; }
  .load-chip.non-default {
    background: var(--accent-dim); border: 1px solid var(--accent); color: var(--accent);
    border-style: solid;
  }
  .reorder-btns { display: flex; flex-direction: column; gap: 0; flex-shrink: 0; }
  .btn-icon-xs {
    width: 26px; height: 20px;
    background: none; border: none; cursor: pointer; color: var(--text-3);
    display: flex; align-items: center; justify-content: center;
    border-radius: var(--radius-xs); padding: 0;
    transition: color var(--dur-fast);
  }
  .btn-icon-xs:hover { color: var(--accent); }
  .btn-icon-xs .material-symbols-rounded { font-size: 20px; }

  .ex-sets-badge {
    font-size: 13px; font-weight: 800; color: var(--accent);
    background: var(--accent-dim); padding: 2px 8px; border-radius: var(--radius-sm);
    font-variant-numeric: tabular-nums; flex-shrink: 0;
  }
  .ex-name { flex: 1; font-size: 14px; font-weight: 600; color: var(--text-1); min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .btn-icon-sm { background: none; border: none; cursor: pointer; color: var(--text-3); padding: 4px; display: flex; border-radius: var(--radius-xs); flex-shrink: 0; }
  .btn-icon-sm:hover:not(:disabled) { color: var(--text-1); background: var(--surface-2); }
  .btn-icon-sm:disabled { opacity: 0.35; cursor: default; }

  /* Per-exercise "copy into next week" pill — shows an arrow to the target
     week number (e.g. "→2" on Week 1). Disabled when nothing to copy. */
  .ex-week-copy {
    display: inline-flex; align-items: center; gap: 1px;
    flex-shrink: 0; padding: 3px 9px 3px 4px;
    background: var(--accent-dim); border: none;
    border-radius: var(--radius-full); color: var(--accent);
    font-size: 12px; font-weight: 800; font-family: inherit;
    font-variant-numeric: tabular-nums; cursor: pointer;
    transition: background var(--dur-fast), color var(--dur-fast), opacity var(--dur-fast);
  }
  .ex-week-copy:hover:not(:disabled) { background: var(--accent); color: var(--accent-text); }
  .ex-week-copy:disabled { opacity: 0.35; cursor: default; }
  .ex-week-copy .material-symbols-rounded { font-size: 16px; }

  .ex-fields { display: grid; gap: 8px; margin-bottom: 4px; }
  .two-col { grid-template-columns: 1fr 1fr; }
  .three-col { grid-template-columns: 1fr 1fr 1fr; }

  /* ── Week tab strip (multi-week progression, issue #13) ─────────── */
  .week-strip {
    display: flex; align-items: center; gap: 6px;
    overflow-x: auto; -webkit-overflow-scrolling: touch;
    padding-bottom: 4px; margin-bottom: 12px;
  }
  .week-strip::-webkit-scrollbar { display: none; }
  .week-tab {
    flex-shrink: 0; padding: 7px 14px;
    background: var(--surface-1); border: 1px solid var(--border);
    border-radius: var(--radius-full); color: var(--text-2);
    font-size: 13px; font-weight: 700; font-family: inherit; cursor: pointer;
    white-space: nowrap;
    transition: background var(--dur-fast), border-color var(--dur-fast), color var(--dur-fast);
  }
  .week-tab:hover { color: var(--text-1); }
  .week-tab.active { background: var(--accent-dim); border-color: var(--accent); color: var(--accent); }
  /* Copy arrow sits inline between the active week chip and the next one. */
  .week-copy-arrow {
    flex-shrink: 0; width: 28px; height: 28px; padding: 0;
    display: flex; align-items: center; justify-content: center;
    background: none; border: none; cursor: pointer;
    color: var(--accent);
    transition: color var(--dur-fast), opacity var(--dur-fast), transform var(--dur-fast);
  }
  .week-copy-arrow:hover:not(:disabled) { transform: translateX(1px); }
  .week-copy-arrow:disabled { color: var(--text-3); opacity: 0.4; cursor: default; }
  .week-copy-arrow .material-symbols-rounded { font-size: 20px; }
  .field label { display: block; font-size: 11px; color: var(--text-3); margin-bottom: 3px; font-weight: 600; text-transform: uppercase; }
  /* Unit symbols must not be uppercased: "s" is seconds, "S" is siemens. */
  .field label .unit { text-transform: none; }
  .field input {
    width: 100%; background: var(--surface-2); border: 1px solid var(--border);
    border-radius: var(--radius-sm); padding: 7px 8px; color: var(--text-1);
    font-size: 13px; font-family: inherit; outline: none;
  }
  .field input:focus { border-color: var(--accent); }

  .notes-input {
    width: 100%; margin-top: 6px; padding: 7px 8px;
    background: var(--surface-2); border: 1px solid var(--border);
    border-radius: var(--radius-sm); color: var(--text-2);
    font-size: 12px; font-family: inherit; outline: none; font-style: italic;
  }
  .notes-input:focus { border-color: var(--accent); color: var(--text-1); font-style: normal; }
  .notes-input::placeholder { color: var(--text-3); font-style: italic; }

  .add-btn {
    display: flex; align-items: center; justify-content: center; gap: 6px;
    padding: 14px; background: var(--surface-1); border: 2px dashed var(--border);
    border-radius: var(--radius-lg); color: var(--text-2); font-size: 14px; font-weight: 600;
    cursor: pointer; transition: all var(--dur-fast);
  }
  .add-btn:hover { border-color: var(--accent); color: var(--accent); background: var(--accent-dim); }

  .empty { text-align: center; padding: 40px 24px; color: var(--text-3); }
  .empty .material-symbols-rounded { font-size: 48px; display: block; margin-bottom: 12px; }
  .loading { text-align: center; padding: 48px; color: var(--text-3); }

  /* ── Superset picker ──────────────────────────────────────────── */
  .ss-picker { padding: 4px 0 8px; }
  .picker-title { font-size: 20px; font-weight: 700; color: var(--text-1); margin: 0 0 8px; }
  .picker-hint { font-size: 14px; color: var(--text-2); margin: 0 0 16px; line-height: 1.5; }

  .ss-option {
    display: flex; align-items: center; gap: 12px;
    width: 100%; padding: 14px;
    background: var(--surface-2); border: 1px solid var(--border);
    border-radius: var(--radius-md); cursor: pointer; text-align: left;
    margin-bottom: 8px; transition: background var(--dur-fast);
  }
  .ss-option:hover { background: var(--surface-3); }
  .ss-option-info { flex: 1; }
  .ss-option-name { font-size: 14px; color: var(--text-1); }

  .pick-list { max-height: 40dvh; overflow-y: auto; margin-bottom: 16px; }
  .pick-row {
    display: flex; align-items: center; gap: 12px;
    padding: 12px; border-bottom: 1px solid var(--border); cursor: pointer;
  }
  .pick-row input[type="checkbox"] {
    width: 20px; height: 20px; accent-color: var(--accent); cursor: pointer;
  }
  .pick-name { font-size: 14px; color: var(--text-1); }
  .pick-confirm { width: 100%; padding: 14px; font-size: 15px; border-radius: var(--radius-md); }

  /* Per-set spec editor */
  .per-set-link {
    display: inline-flex; align-items: center; gap: 4px;
    background: none; border: none; cursor: pointer;
    color: var(--accent); font-size: 12px; font-weight: 600;
    padding: 4px 0; margin-top: 6px;
    text-decoration: none;
  }
  .per-set-link:hover { text-decoration: underline; }

  .per-set-rows {
    display: flex; flex-direction: column; gap: 6px;
    padding: 6px 0;
  }
  .per-set-row {
    display: grid;
    grid-template-columns: 28px 1fr 12px 1fr 28px;
    gap: 6px;
    align-items: center;
  }
  .per-set-num {
    font-size: 11px; font-weight: 700; color: var(--text-3);
    text-align: center;
  }
  .per-set-num-input {
    width: 36px; padding: 4px 0; text-align: center;
    background: var(--surface-2); border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    color: var(--text-3); font-size: 11px; font-weight: 700;
    font-family: inherit; outline: none;
    -moz-appearance: textfield;
  }
  .per-set-num-input::-webkit-outer-spin-button,
  .per-set-num-input::-webkit-inner-spin-button { -webkit-appearance: none; margin: 0; }
  .per-set-num-input.custom { color: var(--accent); border-color: var(--accent); }
  .ps-input {
    background: var(--surface-2); border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    padding: 8px 10px;
    color: var(--text-1); font-size: 13px; font-family: inherit;
    outline: none; width: 100%;
  }
  .ps-input:focus { border-color: var(--accent); }
  .ps-x { color: var(--text-3); text-align: center; font-size: 12px; }
  .per-set-actions {
    display: flex; justify-content: space-between; align-items: center;
    padding: 6px 0 0; margin-top: 4px;
    border-top: 1px dashed var(--border);
  }
  .per-set-add {
    display: inline-flex; align-items: center; gap: 4px;
    background: var(--surface-2); border: 1px dashed var(--border);
    border-radius: var(--radius-md);
    padding: 6px 12px;
    color: var(--text-2); font-size: 12px; font-weight: 600;
    cursor: pointer; transition: all var(--dur-fast);
  }
  .per-set-add:hover { background: var(--accent-dim); color: var(--accent); border-color: var(--accent); }
  .per-set-add .material-symbols-rounded { font-size: 14px; }
</style>

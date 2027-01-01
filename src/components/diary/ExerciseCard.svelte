<script>
  import { createEventDispatcher, onMount, afterUpdate } from 'svelte';
  import { _ } from 'svelte-i18n';
  import { relDay } from '../../lib/rel-time.js';
  import SetRow from './SetRow.svelte';
  import { LtApi } from '../../lib/api.js';
  import { onSyncChanges, newestRead } from '../../lib/sync-refresh.js';
  import { getCollapseState, setCollapsed } from '../../lib/cardCollapse.js';
  import { generateWarmupSets, volumeDelta, resolveLoadType, resolveSetType, setKind, fmtSetLabel, rowShape, distanceUnitOf, fmtSetDuration, holdSides, parseDuration, lastCompletedSession, setReps } from '../../lib/workout.js';
  import { exerciseLoadTypes, exerciseSetTypes, exerciseDistanceUnits, trackRpe } from '../../stores/settings.js';
  import { holdTimer, holdResult, startHold, stopHold, consumeHoldResult, holdMatches } from '../../stores/holdTimer.js';
  import { applyHold } from '../../lib/holdPhase.js';
  import LoadTypeMenu from '../ui/LoadTypeMenu.svelte';

  export let exercise;
  export let idx;
  export let unit = 'lbs';
  export let canMoveUp = false;
  export let canMoveDown = false;
  export let autoCollapse = false;
  export let date = '';
  // Set indices flagged as PRs for this exercise's current logging.
  // Diary computes this once per save based on cached previous bests.
  export let prSetIndices = null;
  /** set uuid to clip row, for the play chip on a filmed set (issue #57). */
  export let mediaBySet = null;
  // A collapsed card would otherwise hide the fact that a set was filmed, so
  // the header carries the same play affordance the set row does.
  $: exerciseMedia = mediaBySet
    ? (exercise?.sets || []).map(st => mediaBySet.get(st.uuid)).filter(Boolean)
    : [];

  // Per-card collapse key: stable per workout-day + position. Reorders will
  // shift collapse state with the position rather than with the exercise
  // itself, which is acceptable for the cases we've seen.
  $: rowKey = `ex:${idx}:${exercise?.exercise_id ?? exercise?.exercise_name ?? ''}`;

  const dispatch = createEventDispatcher();

  $: sets = exercise.sets || [];
  // Warm-up sets don't count toward the "N/M sets" header, volume,
  // PRs, or the "all done" auto-collapse signal.
  $: workingSets = sets.filter(s => !s.warmup);
  $: completedCount = workingSets.filter(s => s.completed).length;
  $: inSuperset = exercise.superset_id != null && exercise.superset_size > 1;

  // "Last time" ghost row — previous completed session for this exercise.
  // Looked up again when the day changes too: a card stays mounted across
  // days and sessions when the same exercise sits in the same place.
  let lastSession = null;
  let _lastSessionFetched = null;
  $: if (exercise.exercise_id && `${exercise.exercise_id}|${date}` !== _lastSessionFetched) {
    _lastSessionFetched = `${exercise.exercise_id}|${date}`;
    loadLastSession(exercise.exercise_id, date);
  }
  // quiet: read again after a sync, keeping the row shown until the answer
  // is in; a quiet read that fails keeps it. Only the newest read sets it.
  const newestLast = newestRead();
  let _lastLoading = false;
  async function loadLastSession(exerciseId, day, { quiet = false } = {}) {
    const key = `${exerciseId}|${day}`;
    const isNewest = newestLast();
    quiet = quiet && !_lastLoading; // the first read is still out: this one stands in for it
    if (!quiet) { lastSession = null; _lastLoading = true; }
    try {
      // Same pick as auto-fill (lastCompletedSession, issue #103), so the row
      // and the pre-filled sets always come from the same session. Days
      // before this one only: today's own sets are not "last time".
      const recent = lastCompletedSession(await LtApi.getWorkoutHistory(exerciseId), { before: day });
      if (key !== _lastSessionFetched || !isNewest()) return;
      lastSession = recent ? { date: recent.date, sets: recent.completed, set_type: recent.set_type } : null;
    } catch {}
    finally { if (isNewest()) _lastLoading = false; }
  }
  // A sync that brought workouts (an earlier session logged or deleted on the
  // web) shows in this row at once. Only the row is read again: the sets
  // you're typing are the Diary's, and stay as they are.
  onMount(() => onSyncChanges(() => {
    if (exercise.exercise_id) loadLastSession(exercise.exercise_id, date, { quiet: true });
  }, ['workouts']));

  // Optional library-level default (issue #24). Diary enriches each
  // workout exercise with `_library_load_type` from the exercises table
  // before passing them here so the resolver's library tier fires
  // without an extra fetch per card.
  export let libraryLoadType = null;
  // Library set type (issue #89), same enrichment path as load type.
  export let librarySetType = null;

  // Full four-tier resolution: per-instance override → library default
  // → client-side per-user preference → 'bilateral'. See src/lib/workout.js
  // for the resolver's precedence rationale.
  $: loadType = resolveLoadType(
    exercise,
    exercise._library_load_type != null ? exercise._library_load_type : libraryLoadType,
    $exerciseLoadTypes,
  );
  // Reps, time (issue #89), distance or calories (issue #119). Recorded
  // data, this entry's then the last session's, outranks every default, so
  // an exercise that already has reps logged never flips shape on its own.
  $: setType = resolveSetType(
    exercise,
    exercise._library_set_type != null ? exercise._library_set_type : librarySetType,
    $exerciseSetTypes,
    lastSession?.sets || null,
    lastSession?.set_type || null,
  );
  $: timed = setType === 'time';
  // The rows' grid (SetRow.svelte), so the heading row can share it.
  $: shape = rowShape(setType, loadType);
  // Anything but weight x reps: no warm-up ramp, no weight nudges.
  $: notReps = setType !== 'reps';
  $: distanceUnit = distanceUnitOf(exercise, unit === 'lbs', $exerciseDistanceUnits);
  const SET_TYPE_ICON = { time: 'timer', distance: 'route', calories: 'local_fire_department' };
  // The chip's own label, from the same keys the chooser uses.
  $: loadTypeLabel = loadType === 'paired' ? $_('workout_editor.load_paired')
                   : loadType === 'unilateral' ? $_('workout_editor.load_unilateral')
                   : $_('workout_editor.load_bilateral');

  let loadMenuOpen = false;
  let loadMenuAnchor = null;
  let rememberLoad = false;

  // The chooser itself lives in LoadTypeMenu, shared with the workout
  // editor. All this side owns is the chip's rect: the menu is portaled to
  // <body> and positioned from it, which is what keeps it clear of
  // .ex-card { overflow: hidden } on a collapsed card.
  function toggleLoadMenu(e) {
    if (loadMenuOpen) { loadMenuOpen = false; return; }
    loadMenuAnchor = e.currentTarget.getBoundingClientRect();
    loadMenuOpen = true;
  }

  function pickLoadType(nextType) {
    loadMenuOpen = false;
    // Always store the chosen type on the exercise instance so it survives
    // route remounts. If "Remember" is ticked, also update the user's
    // per-exercise default so the next time they add this lift it
    // pre-fills with the same mode.
    dispatch('update', { ...exercise, load_type: nextType });
    if (rememberLoad && exercise.exercise_id != null) {
      exerciseLoadTypes.update(curr => ({ ...(curr || {}), [exercise.exercise_id]: nextType }));
    }
  }

  // Switching to Time or back never touches the sets: reps typed before
  // stay on them (ignored while timed) and reappear if you switch back.
  function pickSetType(nextType) {
    loadMenuOpen = false;
    // A distance entry keeps the unit it is shown in, so it reads the same
    // on every device whatever their defaults.
    const unitStamp = nextType === 'distance' && !exercise.distance_unit ? { distance_unit: distanceUnit } : {};
    dispatch('update', { ...exercise, set_type: nextType, ...unitStamp });
    if (rememberLoad && exercise.exercise_id != null) {
      exerciseSetTypes.update(curr => ({ ...(curr || {}), [exercise.exercise_id]: nextType }));
    }
  }

  // The unit a distance exercise is typed in. Stays open: the unit row sits
  // under Distance in the same menu.
  function pickDistanceUnit(nextUnit) {
    dispatch('update', { ...exercise, distance_unit: nextUnit });
    if (rememberLoad && exercise.exercise_id != null) {
      exerciseDistanceUnits.update(curr => ({ ...(curr || {}), [exercise.exercise_id]: nextUnit }));
    }
  }

  // Volume of this exercise's completed sets against last session's, set for
  // set while the exercise is part done (volumeDelta in lib/workout.js), with
  // the load-type-aware multiplier (×2, or sum of L+R when split).
  export let workoutDone = false;
  $: volumeCmp = lastSession ? volumeDelta({ ...exercise, load_type: loadType }, lastSession.sets, { done: workoutDone }) : null;
  $: volumeDeltaPct = volumeCmp ? volumeCmp.pct : null;

  // Progression nudge: if last session hit target reps across the board at a given weight,
  // suggest +5 (or +2.5 for kg) on today's target weight.
  $: progressionSuggestion = (() => {
    // Weight nudges are a reps idea; a hold is progressed by time.
    if (notReps || !lastSession || !exercise.target_reps) return null;
    const tgtReps = parseInt(String(exercise.target_reps).split(/[-\u2013]/)[0]);
    if (!Number.isFinite(tgtReps)) return null;
    const hitAll = lastSession.sets.length > 0 && lastSession.sets.every(s => (parseInt(setReps(s)) || 0) >= tgtReps);
    if (!hitAll) return null;
    const lastWeight = Math.max(...lastSession.sets.map(s => parseFloat(s.weight) || 0));
    if (!lastWeight) return null;
    const step = unit === 'kg' ? 2.5 : 5;
    return { weight: lastWeight + step, step };
  })();

  // Auto-collapse when all sets complete. Signature-gated within a session,
  // AND respects an explicit "expanded" state the user set earlier so it
  // won't re-close a card the user deliberately re-opened.
  let _autoCollapsedSignature = '';
  $: {
    if (autoCollapse && workingSets.length > 0 && completedCount === workingSets.length) {
      const sig = `${exercise.exercise_id}|${workingSets.length}`;
      if (_autoCollapsedSignature !== sig) {
        _autoCollapsedSignature = sig;
        // Don't auto-collapse if the user has explicitly expanded this card.
        if (getCollapseState(date, rowKey) !== 'expanded') {
          _setExpanded(false);
        }
      }
    }
  }

  // Persist collapse state across navigation. Initial read on mount — then
  // whenever the user toggles, write through. Three-state model:
  //   'collapsed' → apply closed
  //   'expanded'  → apply open (explicit user intent — no auto-collapse)
  //   null        → keep default (open)
  let _initialExpandedApplied = false;
  $: if (date && rowKey && !_initialExpandedApplied) {
    _initialExpandedApplied = true;
    const state = getCollapseState(date, rowKey);
    if (state === 'collapsed') expanded = false;
    else if (state === 'expanded') expanded = true;
  }
  function _setExpanded(next) {
    expanded = next;
    setCollapsed(date, rowKey, !next);
  }

  // Reactive, so the words follow a language that loads after the screen.
  $: fmtRelDate = (d) => relDay(d, $_);
  // Progress state for left-edge strip: 'none' | 'partial' | 'done'
  $: progress = workingSets.length === 0
    ? 'none'
    : completedCount === 0
      ? 'none'
      : completedCount === workingSets.length
        ? 'done'
        : 'partial';
  let expanded = true;

  // Whether the rows' weight fields have dropped their ± buttons, which a
  // narrow field does on its own (SetRow.svelte, a container query): the
  // heading then moves to the input's new left edge. Read from the rows
  // themselves, since the heading's cell can be wider than their field (no
  // RPE chip in it, and an L/R split or hold timer changes the rows' grid).
  let setsWrapEl;
  let weightCompact = false;
  function _checkWeightSteps() {
    const btn = setsWrapEl?.querySelector('.set-row:not(.warmup) .weight-field .step-btn')
      || setsWrapEl?.querySelector('.weight-field .step-btn');
    const next = !!btn && getComputedStyle(btn).display === 'none';
    if (next !== weightCompact) weightCompact = next;
  }
  afterUpdate(_checkWeightSteps);
  // A width change (rotating, a fold opening, RPE turned on) re-checks; the
  // list is only in the page while the card is open, hence the reactive watch.
  let _weightRo = null;
  onMount(() => {
    if (typeof ResizeObserver !== 'undefined') _weightRo = new ResizeObserver(() => _checkWeightSteps());
    return () => { _weightRo?.disconnect(); _weightRo = null; };
  });
  $: if (_weightRo) { _weightRo.disconnect(); if (setsWrapEl) _weightRo.observe(setsWrapEl); }

  function addSet() {
    const lastSet = sets[sets.length - 1] || { reps: 0, weight: 0 };
    const next = { reps: setReps(lastSet), weight: lastSet.weight, completed: false, notes: '' };
    if (lastSet.duration_sec) next.duration_sec = lastSet.duration_sec;
    if (lastSet.distance_m) next.distance_m = lastSet.distance_m;
    if (lastSet.calories) next.calories = lastSet.calories;
    const updated = { ...exercise, sets: [...sets, next] };
    dispatch('update', updated);
  }

  // Index of the first uncompleted WORKING set — the one the lifter should
  // do next. Used by SetRow to render a subtle highlight. -1 when the
  // exercise has no incomplete working sets (all done, or warm-ups only).
  $: nextSetIdx = (() => {
    for (let i = 0; i < sets.length; i++) {
      const s = sets[i];
      if (!s.warmup && !s.completed) return i;
    }
    return -1;
  })();

  // Warm-up handling
  $: hasWarmups    = sets.some(s => s.warmup);
  $: firstWorking  = sets.find(s => !s.warmup);
  $: workingWeight = parseFloat(firstWorking?.weight ?? exercise.target_weight ?? 0) || 0;
  // Empty at or below the empty bar: no ramp to add, so no button either.
  $: warmupSets    = notReps || hasWarmups ? [] : generateWarmupSets(workingWeight, unit);
  // Working-set numbering skips warm-ups: W / W / W / 1 / 2 / 3
  function _workingSetNum(i) {
    let n = 0;
    for (let k = 0; k <= i; k++) if (!sets[k]?.warmup) n++;
    return n;
  }
  function addWarmups() {
    if (warmupSets.length === 0) return;
    dispatch('update', { ...exercise, sets: [...warmupSets, ...sets] });
  }

  function updateSet(setIdx, set) {
    const updatedSets = [...sets];
    const old = sets[setIdx];
    updatedSets[setIdx] = set;

    // When the user explicitly picks a round number on this set, propagate
    // the same delta to every subsequent working set in this exercise.
    // The lifter is saying "I'm actually on round N, not the auto-computed
    // M" — the sets after this should follow the same shift so they don't
    // have to be retyped one-by-one.
    const numberChanged = old?.number !== set.number && !old?.warmup;
    if (numberChanged && set.number != null) {
      // Compute the working-set position of set[setIdx] (skipping warmups).
      let pos = 0;
      for (let i = 0; i < setIdx; i++) {
        if (!sets[i].warmup) pos++;
      }
      const delta = set.number - (pos + 1);
      if (delta !== 0) {
        let workPos = pos;
        for (let i = setIdx + 1; i < updatedSets.length; i++) {
          if (updatedSets[i].warmup) continue;
          workPos++;
          const newNum = workPos + 1 + delta;
          if (newNum >= 1 && newNum <= 8) {
            updatedSets[i] = { ...updatedSets[i], number: newNum };
          }
        }
      }
    } else if (numberChanged && set.number == null) {
      // Cleared the override on this set — also clear every subsequent
      // working set's override, since we no longer have a basis for the
      // shift and the user almost certainly wants the chain reset.
      for (let i = setIdx + 1; i < updatedSets.length; i++) {
        if (updatedSets[i].warmup) continue;
        if (updatedSets[i].number != null) {
          const { number, ...rest } = updatedSets[i];
          updatedSets[i] = rest;
        }
      }
    }

    dispatch('update', { ...exercise, sets: updatedSets });
  }

  // ── Hold timer (issue #89) ────────────────────────────────────────────
  function startHoldFor(setIdx) {
    const set = sets[setIdx];
    if (!set) return;
    // An Alternating exercise is timed per side (issue #143), each side
    // aiming at its own time when the set already has them.
    const perSide = loadType === 'unilateral';
    const split = perSide ? holdSides(set) : null;
    startHold({
      date,
      exIdx: idx,
      setIdx,
      exerciseId: exercise.exercise_id ?? null,
      exerciseUuid: exercise.uuid || null,
      setUuid: set.uuid || null,
      exerciseName: exercise.exercise_name,
      // The duration already on the set (prescribed, or carried from last
      // session) is the target the timer cues at.
      targetSec: Number(set.duration_sec) || 0,
      ...(perSide ? {
        sides: true,
        targetL: split ? split.l : (Number(set.duration_sec) || 0),
        targetR: split ? split.r : (Number(set.duration_sec) || 0),
      } : {}),
    });
  }

  // A finished hold is applied by the card that owns the set, through the
  // same updateSet path a tapped tick takes, so rest timer, PR detection and
  // superset rounds behave identically. Locating by uuid first means a
  // reorder mid-hold still lands on the right set.
  $: if ($holdResult && holdMatches($holdResult, { date, exIdx: idx, exercise })) {
    const r = $holdResult;
    let target = r.setUuid ? sets.findIndex(s => s.uuid === r.setUuid) : -1;
    if (target < 0 && sets[r.setIdx]) target = r.setIdx;
    if (target >= 0) {
      consumeHoldResult();
      updateSet(target, applyHold(sets[target], r));
    }
  }

  function removeSet(setIdx) {
    dispatch('update', { ...exercise, sets: sets.filter((_, i) => i !== setIdx) });
  }

  function remove() { dispatch('remove'); }
</script>

<div class="ex-card" class:all-done={completedCount === workingSets.length && workingSets.length > 0} class:standalone={!inSuperset} data-progress={progress}>
  {#if loadMenuOpen}
    <LoadTypeMenu
      anchor={loadMenuAnchor}
      {loadType}
      {setType}
      {distanceUnit}
      bind:remember={rememberLoad}
      on:pickLoad={(e) => pickLoadType(e.detail)}
      on:pickSetType={(e) => pickSetType(e.detail)}
      on:pickDistanceUnit={(e) => pickDistanceUnit(e.detail)}
      on:close={() => loadMenuOpen = false} />
  {/if}
  <div class="ex-header"
    on:click={() => _setExpanded(!expanded)}
    on:contextmenu|preventDefault={() => dispatch('menu')}>
    <div class="ex-info">
      <div class="ex-name-row">
        <span class="ex-name">{exercise.exercise_name}</span>
        <button class="load-chip tap" class:non-default={loadType !== 'bilateral' || notReps}
                on:click|stopPropagation={toggleLoadMenu}
                title={$_('exercise_card.load_type')}>
          {#if loadType === 'paired'}<span class="material-symbols-rounded">compare_arrows</span>{loadTypeLabel}
          {:else if loadType === 'unilateral'}<span class="material-symbols-rounded">swap_horiz</span>{loadTypeLabel}
          {:else if !notReps}<span class="material-symbols-rounded">straighten</span>{/if}
          {#if notReps}<span class="material-symbols-rounded">{SET_TYPE_ICON[setType]}</span>{$_(`exercise_card.set_type_${setType}`)}{/if}
        </button>
      </div>
      <div class="ex-meta-row">
        <span class="ex-meta">{$_('training.sets_done', { values: { done: completedCount, total: workingSets.length } })}</span>
        {#if exerciseMedia.length}
          <button type="button" class="ex-clip" on:click|stopPropagation={() => dispatch('openMedia', exerciseMedia[0])}
            title={$_('training.watch_set')} aria-label={$_('training.watch_set')}>
            <span class="material-symbols-rounded">play_circle</span>
            {#if exerciseMedia.length > 1}<span class="ex-clip-n">{exerciseMedia.length}</span>{/if}
          </button>
        {/if}
      </div>
    </div>
    <div class="ex-actions">
      {#if canMoveUp}
        <button class="btn-icon-sm tap" on:click|stopPropagation={() => dispatch('moveUp')} title={$_('workout_editor.move_up')}>
          <span class="material-symbols-rounded">keyboard_double_arrow_up</span>
        </button>
      {/if}
      {#if canMoveDown}
        <button class="btn-icon-sm tap" on:click|stopPropagation={() => dispatch('moveDown')} title={$_('workout_editor.move_down')}>
          <span class="material-symbols-rounded">keyboard_double_arrow_down</span>
        </button>
      {/if}
      <button class="btn-icon-sm tap" on:click|stopPropagation={() => dispatch('info')} title={$_('workout_editor.view_details')} aria-label={$_('workout_editor.view_details')}>
        <span class="material-symbols-rounded">info</span>
      </button>
      <button class="btn-icon-sm tap" on:click|stopPropagation={() => dispatch('menu')} title={$_('workout_editor.options')}>
        <span class="material-symbols-rounded">more_vert</span>
      </button>
      <button class="btn-icon tap" on:click|stopPropagation={remove} title={$_('training.remove_exercise')}>
        <span class="material-symbols-rounded">close</span>
      </button>
      <span class="material-symbols-rounded expand-icon" class:rotated={!expanded}>expand_more</span>
    </div>
  </div>

  {#if expanded}
    {#if lastSession}
      <div class="last-row" title={$_('exercise_card.last_session')}>
        <span class="last-label">{$_('exercise_card.last', { values: { when: fmtRelDate(lastSession.date) } })}</span>
        <span class="last-sets">
          {#each lastSession.sets as s, i}
            <span class="last-set">{fmtSetLabel({ set_type: lastSession.set_type }, s, distanceUnit)}</span>{#if i < lastSession.sets.length - 1}<span class="last-sep">·</span>{/if}
          {/each}
        </span>
        {#if volumeDeltaPct !== null && volumeDeltaPct !== 0}
          <span class="vol-delta" class:up={volumeDeltaPct > 0} class:down={volumeDeltaPct < 0}
                title={volumeCmp?.partial ? $_('exercise_card.volume_partial') : $_('exercise_card.volume')}>
            {volumeDeltaPct > 0 ? '+' : ''}{volumeDeltaPct}%
          </span>
        {/if}
      </div>
    {/if}
    <div class="sets-wrap" bind:this={setsWrapEl}>
      <div class="sets-header" class:rpe={$trackRpe} class:wide={shape.wide} class:hold={shape.hold} class:uni={shape.uni} class:sides={shape.sides}>
        <span class="sh-set">{$_('training.set')}</span>
        <span class="sh-weight"><span class="sh-weight-label" class:compact={weightCompact}>{$_('exercise_card.weight')}</span></span>
        <!-- The distance unit sits in each row's field, as "kg" does in the
             weight field: "Distance (km)" wrapped onto two lines on a phone. -->
        <span class="sh-reps">{#if setType === 'distance'}<span class="sh-dist-word">{$_('exercise_card.distance')}</span><span class="sh-dist-unit">{distanceUnit}</span>{:else}{notReps ? $_(`exercise_card.${setType}`) : $_('exercise_card.reps')}{/if}</span>
        <span class="sh-done"></span>
        {#if $trackRpe}<span class="sh-rpe"></span>{/if}
        <!-- placeholder over the remove-set column so the right edge of the
             header lines up with the right edge of every SetRow -->
        <span class="sh-spacer"></span>
      </div>

      {#each sets as set, setIdx (setIdx)}
        <SetRow
          {set}
          media={mediaBySet?.get(set.uuid) || null}
          on:openMedia
          setNum={_workingSetNum(setIdx)}
          showAsWarmup={!!set.warmup}
          isNext={setIdx === nextSetIdx}
          isPR={prSetIndices?.has(setIdx)}
          {unit}
          {loadType}
          {setType}
          {distanceUnit}
          holdRunning={holdMatches($holdTimer, { date, exIdx: idx, exercise, setIdx })}
          on:startHold={() => startHoldFor(setIdx)}
          on:stopHold={() => stopHold()}
          on:update={e => updateSet(setIdx, e.detail)}
          on:remove={() => removeSet(setIdx)}
        />
      {/each}

      <div class="add-set-actions">
        <button class="add-set-btn tap" on:click={addSet}>
          <span class="material-symbols-rounded">add</span>
          {$_('training.add_set')}
        </button>
        {#if warmupSets.length > 0}
          <button class="add-warmup-btn tap" on:click={addWarmups} title={$_('exercise_card.warmups_title')}>
            <span class="material-symbols-rounded">bolt</span>
            {$_('exercise_card.warmups')}
          </button>
        {/if}
      </div>
    </div>

    {#if exercise.target_weight || (!notReps && exercise.target_reps) || (timed && exercise.target_duration) || (setType === 'distance' && exercise.target_distance) || (setType === 'calories' && exercise.target_calories) || exercise.notes || progressionSuggestion}
      <div class="target-info">
        {#if exercise.target_weight}<span class="target-chip">{$_('exercise_card.target', { values: { weight: exercise.target_weight } })}</span>{/if}
        {#if !notReps && exercise.target_reps}<span class="target-chip">{$_('rest_bar.reps', { values: { n: exercise.target_reps } })}</span>{/if}
        {#if timed && exercise.target_duration}<span class="target-chip">{fmtSetDuration(parseDuration(exercise.target_duration)) || exercise.target_duration}</span>{/if}
        {#if setType === 'distance' && exercise.target_distance}<span class="target-chip">{exercise.target_distance} {distanceUnit}</span>{/if}
        {#if setType === 'calories' && exercise.target_calories}<span class="target-chip">{$_('exercise_card.n_cal', { values: { n: exercise.target_calories } })}</span>{/if}
        {#if progressionSuggestion}
          <span class="progression-chip" title={$_('exercise_card.try_title')}>
            <span class="material-symbols-rounded">trending_up</span>
            {$_('exercise_card.try_weight', { values: { weight: progressionSuggestion.weight, step: unit === 'kg' ? '+2.5' : '+5' } })}
          </span>
        {/if}
        {#if exercise.notes}<span class="target-note">{exercise.notes}</span>{/if}
      </div>
    {/if}
  {/if}
</div>

<style>
  .ex-card {
    background: var(--surface-1);
    border: 1px solid var(--border);
    border-radius: var(--radius-lg);
    overflow: hidden;
    position: relative;
    transition: border-color var(--dur-fast);
  }
  .ex-card.all-done { border-color: var(--success); }

  /* Left-edge progress strip for standalone (non-superset) cards */
  .ex-card.standalone::before {
    content: '';
    position: absolute;
    left: 0; top: 0; bottom: 0;
    width: 4px;
    background: var(--border);
    transition: background var(--dur-fast);
  }
  .ex-card.standalone[data-progress='partial']::before {
    background: linear-gradient(180deg, var(--accent), var(--accent-2));
    box-shadow: 0 0 8px var(--accent-dim);
  }
  .ex-card.standalone[data-progress='done']::before {
    background: var(--success);
    box-shadow: 0 0 8px color-mix(in srgb, var(--success) 40%, transparent);
  }

  .ex-header {
    display: flex; align-items: center; justify-content: space-between;
    padding: 14px 14px 10px;
    cursor: pointer;
  }
  .ex-info { display: flex; flex-direction: column; gap: 2px; flex: 1; min-width: 0; }
  .ex-name-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; min-width: 0; }
  .ex-name {
    font-size: 15px; font-weight: 700; color: var(--text-1);
    line-height: 1.3;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
    overflow-wrap: anywhere;
  }
  .ex-meta { font-size: 12px; color: var(--text-3); }

  /* Load-type chip — tiny pill next to the exercise name. Quiet (dashed
     border, muted color) when bilateral (the default); accent-styled
     when on a non-default mode so the override is visible at a glance. */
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

  /* Filmed-set marker on the card header, so a collapsed card still shows
     there is footage under it. */
  /* The chip sits beside the set count. On its own it was a direct child of
     the column flex .ex-info, where align-items: stretch pulled a pill with
     one icon in it across the whole card (found by @backmind). */
  .ex-meta-row { display: flex; align-items: center; gap: 6px; min-width: 0; }
  .ex-clip {
    flex: 0 0 auto;
    display: inline-flex; align-items: center; gap: 2px;
    padding: 2px 6px;
    border-radius: 999px; background: var(--accent-dim); color: var(--accent);
    font-size: 11px; font-weight: 700;
  }
  .ex-clip .material-symbols-rounded { font-size: 15px; }
  .ex-clip:active { transform: scale(0.94); }

  .ex-actions { display: flex; align-items: center; gap: 4px; }
  .btn-icon {
    background: none; border: none; cursor: pointer; color: var(--text-3);
    padding: 4px; border-radius: var(--radius-sm);
    display: flex; align-items: center;
  }
  .btn-icon:hover { color: var(--danger); }

  .expand-icon { color: var(--text-3); transition: transform var(--dur-fast); }
  .expand-icon.rotated { transform: rotate(-90deg); }

  /* Last-time ghost row */
  .last-row {
    display: flex; align-items: center; gap: 8px; flex-wrap: wrap;
    padding: 6px 14px 8px;
    font-size: 11px;
    color: var(--text-3);
    border-top: 1px dashed var(--border);
    background: linear-gradient(90deg, color-mix(in srgb, var(--accent-dim) 50%, transparent), transparent);
  }
  .last-label { font-weight: 600; color: var(--text-2); text-transform: uppercase; letter-spacing: 0.04em; font-size: 10px; flex-shrink: 0; }
  .last-sets { display: inline-flex; gap: 4px; flex-wrap: wrap; color: var(--text-2); font-variant-numeric: tabular-nums; }
  .last-set { font-weight: 600; }
  .last-sep { color: var(--text-3); opacity: 0.5; }
  .vol-delta {
    margin-left: auto;
    font-size: 10px; font-weight: 700;
    padding: 2px 7px; border-radius: var(--radius-full);
    background: var(--surface-2);
    font-variant-numeric: tabular-nums;
  }
  .vol-delta.up { background: color-mix(in srgb, var(--success) 16%, transparent); color: var(--success); }
  .vol-delta.down { background: color-mix(in srgb, var(--danger) 14%, transparent); color: var(--danger); }

  .progression-chip {
    display: inline-flex; align-items: center; gap: 4px;
    font-size: 11px; font-weight: 700; color: var(--accent);
    background: var(--accent-dim);
    padding: 3px 9px; border-radius: var(--radius-full);
    border: 1px solid color-mix(in srgb, var(--accent) 35%, transparent);
  }
  .progression-chip .material-symbols-rounded { font-size: 12px; }

  /* `sets` is the container SetRow's phone layout asks about, and so does
     the heading row below. */
  .sets-wrap { padding: 0 14px 12px; container: sets / inline-size; }
  /* The SetRow grid, from the same variables and classes (rowShape), so
     the "Set / Weight / Reps / ✓" labels line up over their inputs, with
     RPE on too (its column here is empty). */
  .sets-header {
    --c-num: 28px; --c-w: 1.4fr; --c-s: 0.7fr; --c-check: 36px; --c-rpe: 40px; --c-rm: 32px; --row-gap: 6px;
    display: grid;
    grid-template-columns: var(--c-num) minmax(0, var(--c-w)) minmax(0, var(--c-s)) var(--c-check) var(--c-rm);
    gap: var(--row-gap);
    padding: 0 0 6px;
    border-bottom: 1px solid var(--border);
    margin-bottom: 4px;
  }
  .sets-header.rpe {
    grid-template-columns: var(--c-num) minmax(0, var(--c-w)) minmax(0, var(--c-s)) var(--c-check) var(--c-rpe) var(--c-rm);
  }
  .sets-header.wide { --c-w: 1fr; --c-s: 1fr; }
  @container sets (max-width: 340px) {
    .sets-header { --c-num: 24px; --c-check: 30px; --c-rpe: 34px; --c-rm: 26px; --row-gap: 4px; }
    .sets-header.hold, .sets-header.uni { --c-w: 0.8fr; --c-s: 1.2fr; }
    .sets-header.sides { --c-w: 0.65fr; --c-s: 1.35fr; }
    .sets-header .sh-reps { padding-left: 4px; }
  }
  @container sets (max-width: 280px) {
    .sets-header { --c-check: 28px; --c-rpe: 30px; --c-rm: 24px; --row-gap: 3px; }
    .sets-header.hold { --c-w: 0.9fr; --c-s: 1.1fr; }
    .sets-header.sides { --c-w: 0.65fr; --c-s: 1.35fr; }
  }
  .sets-header span { font-size: 11px; font-weight: 600; color: var(--text-3); text-transform: uppercase; }
  .sh-set { text-align: center; }
  .sh-done { text-align: center; }
  /* Indent each label so it sits over the LEFT edge of its input box,
     not the column boundary. The set-field has `padding: 0 8px` and the
     weight-field overrides to `padding: 0 4px` with a 22px step button +
     2px gap before the input — so the input's left edge is at:
        weight: 4px + 22px + 2px = 28px
        reps:   8px (no step button on this field)
     Matches the user's mental model of "the label lines up with where
     the number begins". */
  .sh-weight-label { padding-left: 28px; }
  /* A narrow weight field drops its ± buttons (SetRow.svelte), so its input
     starts at the field's own 4px; the heading follows (weightCompact). */
  .sh-weight-label.compact { padding-left: 4px; }
  .sh-reps   { padding-left: 8px; }
  /* With RPE on, a 360px row has no room for the unit inside the distance
     field (SetRow.svelte hides it there), so the header says the unit. */
  .sh-dist-unit { display: none; }
  .sets-header.rpe .sh-dist-word { display: none; }
  .sets-header.rpe .sh-dist-unit { display: inline; }
  /* Inside a superset the ± step buttons are hidden (SupersetCard.svelte,
     issue #75 — they were the one lever with room to give at phone
     widths), so the weight input's left edge sits right after
     weight-field's own 4px padding instead of 4px + 22px + 2px = 28px.
     Re-derive the same "label over the input's left edge" alignment for
     that context; standalone exercises keep the 28px above unchanged. */
  :global(.superset-card) .sh-weight-label { padding-left: 4px; }

  .add-set-actions { display: flex; gap: 6px; margin-top: 6px; }
  .add-set-btn {
    display: flex; align-items: center; justify-content: center; gap: 4px;
    flex: 1; padding: 10px;
    background: var(--surface-2); border: 1px dashed var(--border);
    border-radius: var(--radius-md);
    color: var(--text-2); font-size: 13px; font-weight: 600;
    cursor: pointer; font-family: inherit;
    transition: all var(--dur-fast);
  }
  .add-set-btn:hover { background: var(--accent-dim); color: var(--accent); border-color: var(--accent); }
  .add-warmup-btn {
    display: flex; align-items: center; justify-content: center; gap: 4px;
    padding: 10px 14px;
    background: var(--surface-2); border: 1px dashed var(--border);
    border-radius: var(--radius-md);
    color: var(--accent); font-size: 12px; font-weight: 700;
    cursor: pointer; font-family: inherit; flex-shrink: 0;
    transition: all var(--dur-fast);
  }
  .add-warmup-btn:hover { background: var(--accent-dim); border-color: var(--accent); }
  .add-warmup-btn .material-symbols-rounded { font-size: 16px; }
  .add-set-btn .material-symbols-rounded { font-size: 18px; }

  .target-info {
    display: flex; flex-wrap: wrap; gap: 6px;
    padding: 8px 14px 12px;
    border-top: 1px solid var(--border);
  }
  .target-chip {
    font-size: 11px; padding: 3px 8px;
    background: var(--surface-2); border-radius: var(--radius-full);
    color: var(--text-2);
  }
  .target-note { font-size: 12px; color: var(--text-3); font-style: italic; }
  .btn-icon-sm {
    width: 28px; height: 28px; padding: 0;
    background: none; border: none; cursor: pointer;
    color: var(--text-3); display: flex; align-items: center; justify-content: center;
    border-radius: var(--radius-sm);
  }
  /* Touch tap areas (.tap, styles/buttons.css): 44px tall; across, the
     header's icons sit 4px apart and each takes half of it on both sides. */
  .btn-icon-sm, .ex-actions .btn-icon { --tap-w: calc(100% + 4px); }
  /* The load chip sits 3px above the clip chip's row: with a clip there,
     its area reaches up into the card's top padding instead of down. */
  .ex-info:has(.ex-clip) .load-chip { --tap-h: 34px; --tap-dy: -8px; }
  .btn-icon-sm:hover { color: var(--accent); background: var(--surface-2); }
  .btn-icon-sm .material-symbols-rounded { font-size: 20px; }
</style>

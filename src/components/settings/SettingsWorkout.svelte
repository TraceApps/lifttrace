<script>
  import { slide } from 'svelte/transition';
  import { _ } from 'svelte-i18n';
  import Toggle from './Toggle.svelte';
  import {
    weeklyWorkoutGoal, cardioEnabled, weeklyCardioMinutesGoal, screenKeepAwake, autoFillLastWeights,
    showCompletionSummary, autoFinishWorkout, autoCollapseCompleted, autoNameWorkouts,
    exerciseReorderMethod, confirmExerciseRemoval, restTimerEnabled,
    restDuration, restAutoStart, restAlert, restAlertVibrate, restAlertTone,
    bodyStatsVisible, autoGenerateWarmups, trackRpe, restAlertToneId,
    caloriesBurnedEnabled, restAlertOutput,
  } from '../../stores/settings.js';
  import { REST_LENGTHS, restLengthLabel } from '../../lib/rest-length.js';
  import { isNative } from '../../lib/platform.js';
  import { REST_TONES } from '../../lib/restTones.js';
  import { LtApi } from '../../lib/api.js';
  import { showError, showSuccess } from '../../stores/toast.js';
  import { confirmDialog } from '../../stores/confirmDialog.js';
  import { previewRestTone } from '../../stores/restTimer.js';

  // Set videos (issue #57): nothing expires on its own, so the only honest
  // thing to do is show what they cost and make the clear-out one action.
  let clipUsage = null;
  let clearing = false;
  $: if (expanded && visible && clipUsage === null) loadClipUsage();

  async function loadClipUsage() {
    clipUsage = undefined;                       // in flight
    try { clipUsage = await LtApi.getSetMediaUsage(); }
    catch { clipUsage = { clips: 0, bytes: 0, oldest: null }; }
  }

  const fmtSize = (b) => {
    if (b >= 1024 * 1024 * 1024) return `${(b / 1024 / 1024 / 1024).toFixed(1)} GB`;
    if (b >= 1024 * 1024) return `${Math.round(b / 1024 / 1024)} MB`;
    // Anything under a megabyte still deserves a real number rather than "0 MB".
    return `${Math.max(1, Math.round(b / 1024))} KB`;
  };

  async function clearOldClips(months) {
    const cutoff = new Date();
    cutoff.setMonth(cutoff.getMonth() - months);
    const before = cutoff.toISOString().slice(0, 10);
    if (!await confirmDialog({
      title: $_('settings_workout.clips.confirm_title'),
      message: $_('settings_workout.clips.confirm_msg', { values: { date: before } }),
      confirmText: $_('common.delete'),
      dangerous: true,
    })) return;
    clearing = true;
    try {
      const r = await LtApi.cleanupSetMedia(before);
      showSuccess($_('settings_workout.clips.cleared', { values: { count: r.deleted } }));
      await loadClipUsage();
    } catch (e) {
      showError(e?.message || $_('settings_workout.clips.clear_failed'));
    } finally {
      clearing = false;
    }
  }

  export let expanded = false;
  export let visible = true;
  export let onToggle = () => {};

  // Preset names + descriptions live as data in restTones.js; translate at
  // the render site, keyed by tone id, falling back to the raw strings for
  // any preset without a key. Mirrors the BODY_STATS pattern below.
  $: TONE_LABELS = {
    classic: { name: $_('settings_workout.rest.tones.classic'), desc: $_('settings_workout.rest.tones.classic_desc') },
    bells:   { name: $_('settings_workout.rest.tones.bells'),   desc: $_('settings_workout.rest.tones.bells_desc') },
    beeper:  { name: $_('settings_workout.rest.tones.beeper'),  desc: $_('settings_workout.rest.tones.beeper_desc') },
    gym:     { name: $_('settings_workout.rest.tones.gym'),     desc: $_('settings_workout.rest.tones.gym_desc') },
    minimal: { name: $_('settings_workout.rest.tones.minimal'), desc: $_('settings_workout.rest.tones.minimal_desc') },
  };

  $: BODY_STATS = [
    { id: 'weight',  label: $_('settings_workout.body_stats.weight') },
    { id: 'bodyFat', label: $_('settings_workout.body_stats.body_fat') },
    { id: 'neck',    label: $_('settings_workout.body_stats.neck') },
    { id: 'chest',   label: $_('settings_workout.body_stats.chest') },
    { id: 'waist',   label: $_('settings_workout.body_stats.waist') },
    { id: 'hips',    label: $_('settings_workout.body_stats.hips') },
    { id: 'biceps',  label: $_('settings_workout.body_stats.biceps') },
    { id: 'thighs',  label: $_('settings_workout.body_stats.thighs') },
    { id: 'calves',  label: $_('settings_workout.body_stats.calves') },
  ];
</script>

{#if visible}
  <button class="section-toggle" on:click={onToggle}>
    <span class="si"><span class="material-symbols-rounded">fitness_center</span></span>
    <span class="section-name">{$_('settings.workout.section')}</span>
    <span class="material-symbols-rounded chevron" class:rotated={expanded}>expand_more</span>
  </button>
  {#if expanded}
    <div class="section-body" transition:slide={{ duration: 180 }}>
      <p class="sub-label">{$_('settings_workout.sections.goals')}</p>
      <div class="card">
        <div class="setting-row">
          <div class="setting-label-group">
            <span class="setting-label">{$_('settings_workout.goals.weekly')}</span>
            <span class="setting-hint">{$_('settings_workout.goals.weekly_desc')}</span>
          </div>
          <select class="form-select-sm" bind:value={$weeklyWorkoutGoal}>
            {#each [2,3,4,5,6,7] as n}
              <option value={n}>{$_('settings_workout.goals.weekly_option', { values: { n } })}</option>
            {/each}
          </select>
        </div>
        <div class="setting-row">
          <div class="setting-label-group">
            <span class="setting-label">{$_('settings_workout.goals.track_cardio')}</span>
            <span class="setting-hint">{$_('settings_workout.goals.track_cardio_desc')}</span>
          </div>
          <Toggle bind:checked={$cardioEnabled} />
        </div>
        {#if $cardioEnabled}
          <div class="setting-row">
            <div class="setting-label-group">
              <span class="setting-label">{$_('settings_workout.goals.weekly_cardio')}</span>
              <span class="setting-hint">{$_('settings_workout.goals.weekly_cardio_desc')}</span>
            </div>
            <input class="form-input-sm" type="number" min="0" step="15" style="width:90px"
              bind:value={$weeklyCardioMinutesGoal} />
          </div>
        {/if}
        <div class="setting-row">
          <div class="setting-label-group">
            <span class="setting-label">{$_('settings_workout.goals.keep_awake')}</span>
            <span class="setting-hint">{$_('settings_workout.goals.keep_awake_desc')}</span>
          </div>
          <Toggle bind:checked={$screenKeepAwake} />
        </div>
        <div class="setting-row">
          <div class="setting-label-group">
            <span class="setting-label">{$_('settings_workout.goals.calorie_est')}</span>
            <span class="setting-hint">{$_('settings_workout.goals.calorie_est_desc')}</span>
          </div>
          <Toggle bind:checked={$caloriesBurnedEnabled} />
        </div>
      </div>

      <p class="sub-label">{$_('settings_workout.sections.logging')}</p>
      <div class="card">
        <div class="setting-row">
          <div class="setting-label-group">
            <span class="setting-label">{$_('settings_workout.logging.autofill')}</span>
            <span class="setting-hint">{$_('settings_workout.logging.autofill_desc')}</span>
          </div>
          <Toggle bind:checked={$autoFillLastWeights} />
        </div>
        <div class="setting-row">
          <div class="setting-label-group">
            <span class="setting-label">{$_('settings_workout.logging.auto_finish')}</span>
            <span class="setting-hint">{$_('settings_workout.logging.auto_finish_desc')}</span>
          </div>
          <Toggle bind:checked={$autoFinishWorkout} />
        </div>
        <div class="setting-row">
          <div class="setting-label-group">
            <span class="setting-label">{$_('settings_workout.logging.summary')}</span>
            <span class="setting-hint">{$_('settings_workout.logging.summary_desc')}</span>
          </div>
          <Toggle bind:checked={$showCompletionSummary} />
        </div>
        <div class="setting-row">
          <div class="setting-label-group">
            <span class="setting-label">{$_('settings_workout.logging.auto_collapse')}</span>
            <span class="setting-hint">{$_('settings_workout.logging.auto_collapse_desc')}</span>
          </div>
          <Toggle bind:checked={$autoCollapseCompleted} />
        </div>
        <div class="setting-row">
          <div class="setting-label-group">
            <span class="setting-label">{$_('settings_workout.logging.auto_name')}</span>
            <span class="setting-hint">{$_('settings_workout.logging.auto_name_desc')}</span>
          </div>
          <Toggle bind:checked={$autoNameWorkouts} />
        </div>
        <div class="setting-row">
          <div class="setting-label-group">
            <span class="setting-label">{$_('settings_workout.logging.reorder')}</span>
            <span class="setting-hint">{$_('settings_workout.logging.reorder_desc')}</span>
          </div>
          <select class="form-select-sm" bind:value={$exerciseReorderMethod}>
            <option value="both">{$_('settings_workout.logging.reorder_both')}</option>
            <option value="drag">{$_('settings_workout.logging.reorder_drag')}</option>
            <option value="buttons">{$_('settings_workout.logging.reorder_buttons')}</option>
          </select>
        </div>
        <div class="setting-row">
          <div class="setting-label-group">
            <span class="setting-label">{$_('settings_workout.logging.confirm_remove')}</span>
            <span class="setting-hint">{$_('settings_workout.logging.confirm_remove_desc')}</span>
          </div>
          <Toggle bind:checked={$confirmExerciseRemoval} />
        </div>
        <div class="setting-row">
          <div class="setting-label-group">
            <span class="setting-label">{$_('settings_workout.logging.warmups')}</span>
            <span class="setting-hint">{$_('settings_workout.logging.warmups_desc')}</span>
          </div>
          <Toggle bind:checked={$autoGenerateWarmups} />
        </div>
        <div class="setting-row">
          <div class="setting-label-group">
            <span class="setting-label">{$_('settings_workout.logging.rpe')}</span>
            <span class="setting-hint">{$_('settings_workout.logging.rpe_desc')}</span>
          </div>
          <Toggle bind:checked={$trackRpe} />
        </div>
      </div>

      <p class="sub-label">{$_('settings_workout.sections.rest_timer')}</p>
      <div class="card">
        <div class="setting-row">
          <div class="setting-label-group">
            <span class="setting-label">{$_('settings_workout.rest.enabled')}</span>
            <span class="setting-hint">{$_('settings_workout.rest.enabled_desc')}</span>
          </div>
          <Toggle bind:checked={$restTimerEnabled} />
        </div>
        {#if $restTimerEnabled}
          <div class="setting-row">
            <div class="setting-label-group">
              <span class="setting-label">{$_('settings_workout.rest.duration')}</span>
              <span class="setting-hint">{$_('settings_workout.rest.duration_hint')}</span>
            </div>
            <select class="form-select-sm" bind:value={$restDuration}>
              {#each REST_LENGTHS as s}
                <option value={s}>{restLengthLabel(s, (n) => $_('settings_workout.rest.duration_seconds', { values: { s: n } }))}</option>
              {/each}
            </select>
          </div>
          <div class="setting-row">
            <div class="setting-label-group">
              <span class="setting-label">{$_('settings_workout.rest.auto_start')}</span>
              <span class="setting-hint">{$_('settings_workout.rest.auto_start_desc')}</span>
            </div>
            <Toggle bind:checked={$restAutoStart} />
          </div>
          <div class="setting-row">
            <div class="setting-label-group">
              <span class="setting-label">{$_('settings_workout.rest.alert')}</span>
              <span class="setting-hint">{$_('settings_workout.rest.alert_desc')}</span>
            </div>
            <Toggle bind:checked={$restAlert} />
          </div>
          {#if $restAlert}
            <div class="setting-row" style="padding-left:28px">
              <div class="setting-label-group">
                <span class="setting-label">{$_('settings_workout.rest.vibrate')}</span>
                <span class="setting-hint">{$_('settings_workout.rest.vibrate_desc')}</span>
              </div>
              <Toggle bind:checked={$restAlertVibrate} />
            </div>
            <div class="setting-row" style="padding-left:28px">
              <div class="setting-label-group">
                <span class="setting-label">{$_('settings_workout.rest.tone')}</span>
                <span class="setting-hint">{$_('settings_workout.rest.tone_desc')}</span>
              </div>
              <Toggle bind:checked={$restAlertTone} />
            </div>
            {#if isNative && ($restAlertTone || $restAlertVibrate)}
              <!-- Android only: the app plays the cue itself, so it can play it
                   as an alarm, which Do Not Disturb lets through. -->
              <div class="setting-row" style="padding-left:28px">
                <div class="setting-label-group">
                  <span class="setting-label">{$_('settings_workout.rest.dnd')}</span>
                  <span class="setting-hint">{$_('settings_workout.rest.dnd_desc')}</span>
                </div>
                <Toggle checked={$restAlertOutput === 'alarm'}
                  on:change={e => $restAlertOutput = e.detail ? 'alarm' : 'notification'} />
              </div>
            {/if}
            {#if $restAlertTone}
              <div class="setting-row" style="padding-left:28px;flex-direction:column;align-items:stretch;gap:6px">
                <div class="setting-label-group">
                  <span class="setting-label">{$_('settings_workout.rest.tone_style')}</span>
                  <span class="setting-hint">{$_('settings_workout.rest.tone_style_desc')}</span>
                </div>
                <div class="tone-list">
                  {#each REST_TONES as tone}
                    <div class="tone-row" class:active={$restAlertToneId === tone.id}>
                      <button class="tone-main" on:click={() => $restAlertToneId = tone.id}>
                        <div class="tone-info">
                          <span class="tone-name">{(TONE_LABELS[tone.id] || tone).name}</span>
                          <span class="tone-desc">{(TONE_LABELS[tone.id] || tone).desc}</span>
                        </div>
                        {#if $restAlertToneId === tone.id}
                          <span class="material-symbols-rounded tone-selected">check_circle</span>
                        {/if}
                      </button>
                      <button class="tone-preview" on:click={() => previewRestTone(tone.id)} title={$_('settings_workout.rest.preview')}>
                        <span class="material-symbols-rounded">play_arrow</span>
                      </button>
                    </div>
                  {/each}
                </div>
              </div>
            {/if}
          {/if}
        {/if}
      </div>

      <p class="sub-label">{$_('settings_workout.sections.body_measurements')}</p>
      <div class="card">
        <div class="setting-row">
          <div class="setting-label-group">
            <span class="setting-label" style="font-size:12px;color:var(--text-3)">{$_('settings_workout.body_stats.toggle_desc')}</span>
          </div>
        </div>
        {#each BODY_STATS as stat}
          <div class="setting-row">
            <span class="setting-label">{stat.label}</span>
            <Toggle
              checked={($bodyStatsVisible || []).includes(stat.id)}
              on:change={e => {
                const cur = $bodyStatsVisible || [];
                if (e.detail) $bodyStatsVisible = [...cur, stat.id];
                else $bodyStatsVisible = cur.filter(s => s !== stat.id);
              }}
            />
          </div>
        {/each}
      </div>

      <p class="sub-label">{$_('settings_workout.sections.clips')}</p>
      <div class="card">
        <div class="setting-row">
          <div class="setting-label-group">
            <span class="setting-label">{$_('settings_workout.clips.label')}</span>
            <span class="setting-hint">
              {#if clipUsage === undefined}
                {$_('common.loading')}
              {:else if clipUsage?.clips}
                {$_('settings_workout.clips.usage', { values: { count: clipUsage.clips, size: fmtSize(clipUsage.bytes) } })}
                {#if clipUsage.oldest} · {$_('settings_workout.clips.oldest', { values: { date: clipUsage.oldest } })}{/if}
              {:else}
                {$_('settings_workout.clips.none')}
              {/if}
            </span>
          </div>
        </div>
        {#if clipUsage?.clips}
          <div class="setting-row clip-actions">
            <button class="btn btn-secondary" disabled={clearing} on:click={() => clearOldClips(6)}>
              {$_('settings_workout.clips.clear_6m')}
            </button>
            <button class="btn btn-secondary" disabled={clearing} on:click={() => clearOldClips(1)}>
              {$_('settings_workout.clips.clear_1m')}
            </button>
          </div>
        {/if}
      </div>
    </div>
  {/if}
{/if}

<style>
  /* Clear-out buttons sit side by side and wrap on a narrow phone. */
  .clip-actions { display: flex; gap: 8px; flex-wrap: wrap; justify-content: flex-end; }
  .tone-list { display: flex; flex-direction: column; gap: 4px; }
  .tone-row {
    display: flex; align-items: stretch;
    background: var(--surface-2);
    border: 1px solid var(--border);
    border-radius: var(--radius-md);
    overflow: hidden;
    transition: border-color var(--dur-fast), background var(--dur-fast);
  }
  .tone-row.active { border-color: var(--accent); background: var(--accent-dim); }
  .tone-main {
    flex: 1; display: flex; align-items: center; gap: 8px;
    padding: 10px 12px;
    background: none; border: none; cursor: pointer;
    font-family: inherit; text-align: left;
    color: var(--text-1);
  }
  .tone-info { flex: 1; display: flex; flex-direction: column; gap: 2px; min-width: 0; }
  .tone-name { font-size: 13px; font-weight: 700; color: var(--text-1); }
  .tone-row.active .tone-name { color: var(--accent); }
  .tone-desc { font-size: 11px; color: var(--text-3); line-height: 1.35; }
  .tone-selected { font-size: 18px; color: var(--accent); flex-shrink: 0; }
  .tone-preview {
    width: 42px; border: none; border-left: 1px solid var(--border);
    background: none; color: var(--text-2);
    cursor: pointer;
    display: flex; align-items: center; justify-content: center;
    transition: background var(--dur-fast), color var(--dur-fast);
  }
  .tone-preview:hover { background: var(--surface-3); color: var(--accent); }
  .tone-preview .material-symbols-rounded { font-size: 18px; }
</style>

<script>
  import { resolveAssetUrl } from '../../lib/platform.js';
  import { failedMedia, mediaFailed } from '../../lib/media-fallback.js';
  import { _ } from 'svelte-i18n';
  import { categoryLabel, equipmentLabel, muscleLabel } from '../../lib/training-labels.js';
  import { setKind, fmtSetLabel, distanceUnitOf } from '../../lib/workout.js';
  import { weightUnit, exerciseDistanceUnits } from '../../stores/settings.js';
  /**
   * Shared exercise detail content — reused by the full ExerciseDetail
   * page and the ExerciseInfoSheet bottom-sheet preview. Takes an
   * exercise object and optionally a personal-record/history block.
   */
  export let exercise = null;
  export let pr = null;          // { weight, date, unit } or null
  export let history = null;     // [{ date, sets: [...] }] or null

  // Load-type-aware set formatter (issue #24). Alternating exercises
  // logged with per-side reps show `w × L+R` (e.g. `30 × 5+5`);
  // paired shows `w × N` unchanged; bilateral is the current
  // `w × reps` form. Uses the exercise library's `load_type` since
  // this component receives the library exercise object.
  function _formatSet(s, h) {
    // Timed sets (issue #89) read as a duration: "1:00" or "25×1:00";
    // distance and calorie sets (issue #119) as "500 m" or "20 cal".
    const kind = setKind({ set_type: h?.set_type }, s);
    if (kind !== 'reps') {
      const unit = distanceUnitOf({ exercise_id: exercise?.id, exercise_name: exercise?.name, distance_unit: h?.distance_unit },
        $weightUnit === 'lbs', $exerciseDistanceUnits);
      return fmtSetLabel({ set_type: kind }, s, unit);
    }
    const lt = exercise?.load_type || 'bilateral';
    if (lt === 'unilateral' && (s.reps_l != null || s.reps_r != null)) {
      const l = s.reps_l ?? '';
      const r = s.reps_r ?? '';
      return `${s.weight}×${l}+${r}`;
    }
    return `${s.weight}×${s.reps}`;
  }
</script>

{#if exercise}
  <!-- Media -->
  {#if exercise.video_url}
    <div class="media-card">
      {#if /youtube\.com|youtu\.be/.test(exercise.video_url)}
        <iframe class="media-video" src={exercise.video_url.replace('watch?v=', 'embed/')} title={$_('exercise_info.demo')} allowfullscreen frameborder="0"></iframe>
      {:else}
        <video class="media-video" src={resolveAssetUrl(exercise.video_url)} poster={resolveAssetUrl(exercise.img_url || exercise.gif_url) || undefined} controls playsinline></video>
      {/if}
      {#if exercise.source}<span class="media-source">{$_('exercise_info.via', { values: { source: exercise.source } })}</span>{/if}
    </div>
  {:else if exercise.gif_url && exercise.img_url && exercise.gif_url !== exercise.img_url && /\.(jpg|jpeg|png|webp)$/i.test(exercise.gif_url) && !$failedMedia.has(exercise.gif_url) && !$failedMedia.has(exercise.img_url)}
    <div class="media-card swap">
      <img class="swap-img frame-a" src={resolveAssetUrl(exercise.img_url)} alt={$_('exercise_info.start_position')} on:error={() => mediaFailed(exercise.img_url)} />
      <img class="swap-img frame-b" src={resolveAssetUrl(exercise.gif_url)} alt={$_('exercise_info.end_position')} on:error={() => mediaFailed(exercise.gif_url)} />
      {#if exercise.source}<span class="media-source">{$_('exercise_info.via', { values: { source: exercise.source } })}</span>{/if}
    </div>
  {:else if exercise.gif_url && !$failedMedia.has(exercise.gif_url)}
    <div class="media-card">
      <img class="media-img" src={resolveAssetUrl(exercise.gif_url)} alt={exercise.name} on:error={() => mediaFailed(exercise.gif_url)} />
      {#if exercise.source}<span class="media-source">{$_('exercise_info.via', { values: { source: exercise.source } })}</span>{/if}
    </div>
  {:else if exercise.img_url && !$failedMedia.has(exercise.img_url)}
    <div class="media-card">
      <img class="media-img" src={resolveAssetUrl(exercise.img_url)} alt={exercise.name} on:error={() => mediaFailed(exercise.img_url)} />
      {#if exercise.source}<span class="media-source">{$_('exercise_info.via', { values: { source: exercise.source } })}</span>{/if}
    </div>
  {/if}

  <!-- Category & Equipment -->
  <div class="info-row">
    {#if exercise.category}
      <span class="tag cat">{categoryLabel(exercise.category, $_)}</span>
    {/if}
    {#each exercise.equipment || [] as eq}
      <span class="tag">{equipmentLabel(eq, $_)}</span>
    {/each}
  </div>

  <!-- Muscles -->
  {#if exercise.primary_muscles?.length}
    <div class="section">
      <h3 class="section-title">{$_('exercise_info.primary_muscles')}</h3>
      <div class="tags">
        {#each exercise.primary_muscles as m}<span class="tag muscle">{muscleLabel(m, $_)}</span>{/each}
      </div>
    </div>
  {/if}
  {#if exercise.secondary_muscles?.length}
    <div class="section">
      <h3 class="section-title">{$_('exercise_info.secondary_muscles')}</h3>
      <div class="tags">
        {#each exercise.secondary_muscles as m}<span class="tag">{muscleLabel(m, $_)}</span>{/each}
      </div>
    </div>
  {/if}

  <!-- Instructions -->
  {#if exercise.instructions}
    <div class="section">
      <h3 class="section-title">{$_('exercise_info.how_to_perform')}</h3>
      <p class="instructions">{exercise.instructions}</p>
    </div>
  {/if}
  {#if exercise.tips}
    <div class="section">
      <h3 class="section-title">{$_('exercise_info.tips')}</h3>
      <p class="instructions">{exercise.tips}</p>
    </div>
  {/if}

  <!-- Personal Record (optional) -->
  {#if pr}
    <div class="pr-card">
      <span class="material-symbols-rounded pr-icon">emoji_events</span>
      <div class="pr-info">
        <span class="pr-label">{$_('exercise_info.personal_record')}</span>
        <span class="pr-value">{pr.label ?? `${pr.weight} ${pr.unit || ''}`}</span>
        <span class="pr-date">{pr.date}</span>
      </div>
    </div>
  {/if}

  <!-- History (optional) -->
  {#if history && history.length > 0}
    <div class="section">
      <h3 class="section-title">{$_('exercise_info.recent_history')}</h3>
      <div class="history-list">
        {#each history.slice(0, 10) as h}
          <div class="history-row">
            <span class="hist-date">{h.date}</span>
            <span class="hist-sets">
              {(h.sets || []).filter(s => s.completed).map(s => _formatSet(s, h)).join(' | ')}
            </span>
          </div>
        {/each}
      </div>
    </div>
  {/if}
{/if}

<style>
  .info-row { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 16px; }
  .tag {
    padding: 4px 12px; border-radius: var(--radius-full);
    background: var(--surface-2); border: 1px solid var(--border);
    font-size: 12px; color: var(--text-2); text-transform: capitalize;
  }
  .tag.cat { background: var(--accent-dim); border-color: var(--accent); color: var(--accent); font-weight: 600; }
  .tag.muscle { background: rgba(206,147,216,0.15); border-color: rgba(206,147,216,0.3); color: #CE93D8; }

  .section { margin-bottom: 20px; }
  .section-title { font-size: 13px; font-weight: 700; color: var(--text-2); margin: 0 0 8px; text-transform: uppercase; letter-spacing: 0.04em; }
  .tags { display: flex; flex-wrap: wrap; gap: 6px; }
  .instructions { font-size: 14px; color: var(--text-2); line-height: 1.7; margin: 0; white-space: pre-wrap; }

  .pr-card {
    display: flex; align-items: center; gap: 12px;
    background: linear-gradient(135deg, rgba(255,213,79,0.1), rgba(255,213,79,0.05));
    border: 1px solid rgba(255,213,79,0.2);
    border-radius: var(--radius-lg); padding: 16px;
    margin-bottom: 20px;
  }
  .pr-icon { font-size: 32px; color: #FFD54F; }
  .pr-info { display: flex; flex-direction: column; gap: 2px; }
  .pr-label { font-size: 12px; color: var(--text-3); font-weight: 600; text-transform: uppercase; }
  .pr-value { font-size: 22px; font-weight: 700; color: #FFD54F; }
  .pr-date  { font-size: 12px; color: var(--text-3); }

  .history-list { display: flex; flex-direction: column; gap: 6px; }
  .history-row {
    display: flex; justify-content: space-between; align-items: center;
    padding: 10px 14px;
    background: var(--surface-1); border: 1px solid var(--border);
    border-radius: var(--radius-md);
  }
  .hist-date { font-size: 13px; font-weight: 600; color: var(--text-2); }
  .hist-sets { font-size: 13px; color: var(--text-1); font-variant-numeric: tabular-nums; }

  /* ── Media ────────────────────────────────────────────────────────── */
  .media-card {
    position: relative;
    border-radius: var(--radius-lg);
    overflow: hidden;
    background: var(--surface-2);
    margin-bottom: 16px;
    aspect-ratio: 4 / 3;
    max-height: 360px;
  }
  .media-img, .media-video, .swap-img {
    width: 100%; height: 100%; object-fit: contain;
    display: block;
  }
  .media-source {
    position: absolute; bottom: 8px; right: 8px;
    background: rgba(0,0,0,0.6); color: #fff;
    font-size: 10px; padding: 2px 8px;
    border-radius: var(--radius-full);
    text-transform: uppercase; letter-spacing: 0.04em;
  }
  .media-card.swap .swap-img {
    position: absolute; inset: 0;
    animation: swap-frames 1.8s steps(1, end) infinite;
  }
  .media-card.swap .frame-a { animation-delay: 0s; }
  .media-card.swap .frame-b { animation-delay: 0.9s; }
  @keyframes swap-frames {
    0%, 50%   { opacity: 1; }
    50.01%, 100% { opacity: 0; }
  }
  @media (prefers-reduced-motion: reduce) {
    .media-card.swap .swap-img { animation: none; }
    .media-card.swap .frame-b { display: none; }
  }
</style>

<script>
  import { onMount, onDestroy } from 'svelte';
  import { wideContent } from '../lib/wide.js';
  import { fold } from '../lib/fold.js';
  import { columnsAcrossFold, gridTemplateAcrossFold, columnForIndex } from '../lib/fold-core.js';
  import { push } from 'svelte-spa-router';
  import { _ } from 'svelte-i18n';
  import { goalLabel } from '../lib/training-labels.js';
  import { LtApi } from '../lib/api.js';
  import { isNative, getServerUrl } from '../lib/platform.js';
  import { showSuccess, showError } from '../stores/toast.js';
  import { confirmDialog } from '../stores/confirmDialog.js';
  import { GOALS } from '../lib/workout.js';
  import Sheet from '../components/ui/Sheet.svelte';
  import ActionSheet from '../components/ui/ActionSheet.svelte';
  import { duplicateProgram, setActive, clearActive, renameProgram } from '../lib/program-actions.js';
  import CoachTabs from '../components/layout/CoachTabs.svelte';
  import { pageBanners, bannerStyle } from '../stores/settings.js';

  let programs = [];
  let loading = true;

  // New program form
  let showCreate = false;
  let newName = '';
  let newGoal = 'general';
  let newDurationWeeks = 1;
  let creating = false;

  // Re-fetch when a background sync brings updates (native+server mode).
  let _onSyncComplete = null;
  onMount(() => {
    load();
    if (isNative && getServerUrl()) {
      _onSyncComplete = (e) => { if (e?.detail?.changed !== false) load(); };
      window.addEventListener('lt:sync-complete', _onSyncComplete);
    }
  });
  onDestroy(() => {
    if (_onSyncComplete) window.removeEventListener('lt:sync-complete', _onSyncComplete);
  });

  async function load() {
    loading = true;
    try { programs = await LtApi.getPrograms(); }
    catch(e) { showError(e.message); }
    loading = false;
  }

  async function createProgram() {
    if (!newName.trim() || creating) return;
    creating = true;
    try {
      const p = await LtApi.createProgram({ name: newName.trim(), goal: newGoal, duration_weeks: newDurationWeeks });
      showCreate = false;
      newName = '';
      newGoal = 'general';
      newDurationWeeks = 1;
      push(`/programs/${p.id}`);
    } catch(e) { showError(e.message); }
    creating = false;
  }

  async function deleteProgram(e, id) {
    e.stopPropagation();
    if (!await confirmDialog({ title: $_('programs.delete_title'), message: $_('programs.delete_message'), confirmText: $_('programs.delete_confirm'), dangerous: true })) return;
    try {
      await LtApi.deleteProgram(id);
      showSuccess($_('programs.toast_deleted'));
      await load();
    } catch(err) { showError(err.message); }
  }

  // Wide-mode gate — same pattern the picker + exercises route use.
  // At >=1280px on non-forced-mobile viewports, tapping a program card
  // loads its templates into an inline preview pane instead of
  // route-pushing to /programs/:id — the "compare programs before
  // committing" flow becomes one glance instead of an in-and-out.
  let _wideMode = false;
  // Room for the preview pane is the content width minus any pinned sidebar,
  // which html.wide-content already tracks. A 1280px media query never matched
  // on a foldable open flat (about 852px), so this route stayed single-column
  // on the biggest screen it ever gets.
  $: _wideMode = $wideContent;
  // Preview pane actions. Without these the wide layout was a downgrade: a
  // tap opened a read-only summary where a tap used to open the editable
  // page, so the bigger screen could do less than the phone.
  let _previewMenuOpen = false;
  let _renameOpen = false;
  let _renameValue = '';
  $: _previewActions = _previewSelected ? [
    { label: $_('programs.rename'), icon: 'edit', value: 'rename' },
    { label: $_('programs.duplicate'), icon: 'content_copy', value: 'duplicate' },
    { label: _previewSelected.is_active ? $_('programs.deactivate') : $_('programs.set_active'),
      icon: _previewSelected.is_active ? 'pause_circle' : 'play_arrow',
      value: _previewSelected.is_active ? 'deactivate' : 'activate' },
    { label: $_('programs.delete_confirm'), icon: 'delete', value: 'delete', danger: true },
  ] : [];
  async function _onPreviewAction(e) {
    const v = e.detail?.value;
    const p = _previewSelected;
    if (!p) return;
    try {
      if (v === 'rename') { _renameValue = p.name || ''; _renameOpen = true; return; }
      if (v === 'duplicate') {
        const copy = await duplicateProgram(p);
        showSuccess($_('programs.toast_duplicated'));
        push(`/programs/${copy.id}`);
        return;
      }
      if (v === 'activate')   { await setActive(p.id);  showSuccess($_('programs.toast_activated')); }
      if (v === 'deactivate') { await clearActive();    showSuccess($_('programs.toast_deactivated')); }
      if (v === 'delete') {
        if (!await confirmDialog({ title: $_('programs.delete_title'), message: $_('programs.delete_message'),
                                   confirmText: $_('programs.delete_confirm'), dangerous: true })) return;
        await LtApi.deleteProgram(p.id);
        showSuccess($_('programs.toast_deleted'));
        _previewSelected = null;
      }
      await load();
    } catch (err) { showError(err.message); }
  }
  async function _commitRename() {
    const next = (_renameValue || '').trim();
    if (!next || !_previewSelected || next === _previewSelected.name) { _renameOpen = false; return; }
    try {
      _previewSelected = await renameProgram(_previewSelected.id, next, _previewSelected);
      showSuccess($_('programs.toast_renamed'));
      _renameOpen = false;
      await load();
    } catch (err) { showError(err.message); }
  }

  // Inline preview pane state — mirrors the Exercises route detail
  // pane so the two library surfaces feel like one system.
  let _previewSelected = null;   // full program object with templates[]
  let _previewLoading = false;
  async function _loadPreview(program) {
    _previewSelected = program;  // show the card metadata immediately
    _previewLoading = true;
    try {
      const full = await LtApi.getProgram(program.id);
      // Only update if the user hasn't tapped another card mid-fetch.
      if (_previewSelected?.id === program.id) _previewSelected = full;
    } catch (e) {
      showError(e.message || $_('programs.load_failed'));
    }
    _previewLoading = false;
  }
  function _openProgram(p) {
    if (_wideMode) _loadPreview(p);
    else push(`/programs/${p.id}`);
  }

  // Half open like a book, the programs are dealt onto the two pages rather
  // than run in one long column. The grid above only exists on a desktop-sized
  // viewport, which a foldable's inner display never reaches, so this turns it
  // on from the crease instead, with an empty track where the hinge is.
  const CARD_MIN = 320;
  const GRID_GAP = 12;
  let listEl, listLeft = 0, listW = 0;
  function measureList() {
    const box = listEl?.getBoundingClientRect();
    listLeft = box?.left ?? 0;
    listW = box?.width ?? 0;
  }
  onMount(() => {
    measureList();
    const ro = new ResizeObserver(measureList);
    if (listEl) ro.observe(listEl);
    return () => ro.disconnect();
  });
  $: if ($fold !== undefined && listEl) measureList();
  $: listSplit = columnsAcrossFold({ width: listW, left: listLeft, gap: GRID_GAP, minCard: CARD_MIN, fold: $fold });
  $: listTemplate = gridTemplateAcrossFold(listSplit, null);
</script>

<div class="page">
  <header class="page-header" class:banner-gradient={$bannerStyle === 'gradient'} class:banner-animated={$bannerStyle === 'animated'}>
    <h1>{$_('routes.programs.title')}</h1>
    <div class="header-actions">
      <button class="btn-primary-sm" on:click={() => showCreate = true}>
        <span class="material-symbols-rounded">add</span>
        {$_('programs.new')}
      </button>
    </div>
  </header>

  <CoachTabs />

  <div class="content">
    <!-- Body wrapper — at wide widths becomes a 2-col grid holding
         the tile-grid program list on the left and the inline
         preview pane on the right. On mobile this is a plain block. -->
    <div class="programs-body">
    {#if loading}
      <div class="loading">{$_('programs.loading_list')}</div>
    {:else if programs.length === 0}
      <div class="empty">
        <span class="material-symbols-rounded">calendar_month</span>
        <h3>{$_('programs.empty_title')}</h3>
        <p>{$_('programs.empty_hint')}</p>
        <button class="btn btn-primary" on:click={() => showCreate = true}>{$_('programs.create_program')}</button>
      </div>
    {:else}
      <div class="program-list" class:fold-split={!!listSplit} bind:this={listEl}
        style={listTemplate ? `grid-template-columns:${listTemplate}` : ''}>
        {#each programs as p, _i}
          <button class="program-card" style={listSplit ? `grid-column:${columnForIndex(_i, listSplit)}` : ''}
                  class:is-active={p.is_active}
                  class:selected-for-preview={_wideMode && _previewSelected?.id === p.id}
                  on:click={() => _openProgram(p)}>

            <div class="card-top">
              <span class="program-name">{p.name}</span>
              {#if p.is_active}
                <span class="active-badge">{$_('programs.active')}</span>
              {/if}
            </div>
            <div class="card-meta">
              <span class="goal-tag">{goalLabel(p.goal, $_)}</span>
              <span class="template-count">{$_('training.workout_count', { values: { count: p.template_count } })}</span>
              {#if p.is_assigned && p.assigned_by_name}
                <span class="coach-badge" title={$_('programs.assigned_by_coach')}>
                  <span class="material-symbols-rounded" style="font-size:12px">supervisor_account</span>
                  {$_('programs.coach_label', { values: { name: p.assigned_by_name } })}
                </span>
              {/if}
            </div>

            <!-- Progress chip for the active program — week-since-assign +
                 sessions logged from this program. Skips when both are 0
                 (just-assigned, never run). The template preview pills
                 lived here previously but were dropped: users already
                 know what's in their own programs and the cards were
                 getting too tall. Program detail page has the full list. -->
            {#if p.is_active && (p.weeks_active > 0 || p.sessions_in_program > 0)}
              <div class="card-progress">
                {#if p.duration_weeks > 1 && p.current_week}
                  <span class="progress-stat">{$_('programs.week_of', { values: { week: p.current_week, total: p.duration_weeks } })}</span>
                {:else if p.weeks_active > 0}
                  <span class="progress-stat">{$_('workout_editor.week', { values: { n: p.weeks_active } })}</span>
                {/if}
                {#if p.sessions_in_program > 0}
                  <span class="progress-sep">·</span>
                  <span class="progress-stat">{p.sessions_in_program} {p.sessions_in_program === 1 ? 'session' : 'sessions'}</span>
                {/if}
              </div>
            {/if}
            <!-- Excused days push a calendar program back a day each (#121). -->
            {#if p.is_active && p.paused_days > 0}
              <div class="card-paused">
                <span class="material-symbols-rounded" aria-hidden="true">event_busy</span>
                {$_('programs.paused_days', { values: { count: p.paused_days } })}
              </div>
            {/if}
          </button>
        {/each}
      </div>
    {/if}
    </div>

    <!-- Inline preview pane — visible only at wide widths (CSS-gated).
         Shows the tapped program's day-by-day template list so a
         lifter comparing programs can see the structure without
         route-pushing into each one. "Full details" button jumps to
         the standalone ProgramDetail route for editing / assign /
         duration controls. Prompts on empty state. -->
    <aside class="programs-preview-pane">
      {#if _previewSelected}
        {@const p = _previewSelected}
        <div class="ppp-head">
          <div class="ppp-title-block">
            <h3 class="ppp-title">{p.name}</h3>
            <div class="ppp-meta">
              <span class="goal-tag">{goalLabel(p.goal, $_)}</span>
              {#if p.duration_weeks && p.duration_weeks > 1}
                <span class="ppp-meta-item">{$_('programs.n_weeks', { values: { n: p.duration_weeks } })}</span>
              {/if}
              {#if p.is_active}
                <span class="active-badge">{$_('programs.active')}</span>
              {/if}
            </div>
          </div>
          <div class="ppp-head-actions">
            <button class="ppp-close" on:click={() => { _previewMenuOpen = true; }}
                    aria-label={$_('programs.actions')} title={$_('programs.actions')} aria-haspopup="menu">
              <span class="material-symbols-rounded">more_vert</span>
            </button>
            <button class="ppp-close" on:click={() => { _previewSelected = null; }}
                    aria-label={$_('training.close_preview')} title={$_('training.close_preview')}>
              <span class="material-symbols-rounded">close</span>
            </button>
          </div>
        </div>
        {#if p.description}
          <p class="ppp-desc">{p.description}</p>
        {/if}
        <div class="ppp-templates-head">{$_('program_detail.workouts')}</div>
        {#if _previewLoading && !p.templates}
          <div class="ppp-loading">{$_('common.loading')}</div>
        {:else if !p.templates || p.templates.length === 0}
          <div class="ppp-empty-templates">{$_('programs.no_workouts')}</div>
        {:else}
          <ol class="ppp-templates">
            {#each p.templates as t, i}
              <li class="ppp-template">
                <button class="ppp-template-btn" type="button"
                  on:click={() => push(`/programs/${p.id}/template/${t.id}`)}>
                  <span class="ppp-template-num">{i + 1}</span>
                  <div class="ppp-template-body">
                    <span class="ppp-template-name">{t.name || $_('training.day_n', { values: { n: i + 1 } })}</span>
                    {#if t.exercises && t.exercises.length}
                      <span class="ppp-template-meta">{$_('diary_extra.exercise_count', { values: { count: t.exercises.length } })}</span>
                    {/if}
                  </div>
                  <span class="material-symbols-rounded ppp-template-chev">chevron_right</span>
                </button>
              </li>
            {/each}
          </ol>
        {/if}
        <button class="btn btn-primary ppp-full-btn" on:click={() => push(`/programs/${p.id}`)}>
          <span class="material-symbols-rounded">open_in_new</span>
          {$_('programs.full_details')}
        </button>
        <ActionSheet bind:open={_previewMenuOpen} title={p.name}
          actions={_previewActions} on:select={_onPreviewAction} />
        <Sheet bind:open={_renameOpen} title={$_('programs.rename_title')}>
          <div class="ppp-rename">
            <input class="input" bind:value={_renameValue} maxlength="120" aria-label={$_('programs.name_aria')}
              on:keydown={(e) => { if (e.key === 'Enter') _commitRename(); }} />
            <div class="ppp-rename-actions">
              <button class="btn btn-secondary" on:click={() => _renameOpen = false}>{$_('common.cancel')}</button>
              <button class="btn btn-primary" on:click={_commitRename}>{$_('common.save')}</button>
            </div>
          </div>
        </Sheet>
      {:else}
        <div class="ppp-empty">
          <span class="material-symbols-rounded ppp-empty-icon">calendar_month</span>
          <p class="ppp-empty-title">{$_('programs.preview_title')}</p>
          <p class="ppp-empty-desc">{$_('programs.preview_hint')}</p>
        </div>
      {/if}
    </aside>
  </div>
</div>

<!-- New Program Sheet -->
<Sheet open={showCreate} on:close={() => showCreate = false}>
  <div class="form-sheet">
    <h3 class="form-title">{$_('programs.new_program')}</h3>
    <div class="form-group">
      <label class="form-label">{$_('programs.name')}</label>
      <input class="form-input" type="text" bind:value={newName} placeholder={$_('programs.name_ph')} autofocus
        on:keydown={e => e.key === 'Enter' && createProgram()} />
    </div>
    <div class="form-group">
      <label class="form-label">{$_('programs.goal')}</label>
      <select class="form-select" bind:value={newGoal}>
        {#each GOALS as g}<option value={g.id}>{goalLabel(g.id, $_)}</option>{/each}
      </select>
    </div>
    <div class="form-group">
      <label class="form-label">{$_('programs.duration_weeks')}</label>
      <input class="form-input" type="number" min="1" max="52" bind:value={newDurationWeeks}
        placeholder="1" />
      <p class="form-hint">{$_('programs.duration_hint')}</p>
    </div>
    <div class="form-actions">
      <button class="btn btn-secondary" on:click={() => showCreate = false}>{$_('programs.cancel')}</button>
      <button class="btn btn-primary" on:click={createProgram} disabled={creating || !newName.trim()}>
        {creating ? $_('programs.creating') : $_('programs.create')}
      </button>
    </div>
  </div>
</Sheet>


<style>
  .page { min-height: 100dvh; background: var(--bg); padding-bottom: calc(var(--nav-h) + var(--safe-bottom) + var(--mini-player-h, 0px) + 16px); }

  /* page-header styled globally in base.css */
  .header-actions { display: flex; gap: 8px; align-items: center; }
  .btn-icon { background: none; border: none; cursor: pointer; color: var(--text-2); padding: 6px; border-radius: var(--radius-sm); display: flex; }
  .btn-icon:hover { background: var(--surface-2); }
  .btn-primary-sm {
    display: flex; align-items: center; gap: 4px;
    padding: 8px 14px; font-size: 13px; font-weight: 600;
    background: var(--accent); color: var(--accent-text);
    border: none; border-radius: var(--radius-md); cursor: pointer;
  }
  .btn-primary-sm .material-symbols-rounded { font-size: 18px; }

  .content { padding: 16px var(--page-px); }

  .program-list { display: flex; flex-direction: column; gap: 10px; }
  .program-card {
    display: flex; flex-direction: column; gap: 8px;
    padding: 16px;
    background: var(--surface-1); border: 1px solid var(--border);
    border-radius: var(--radius-lg);
    cursor: pointer; width: 100%; text-align: left;
    transition: all var(--dur-fast);
  }
  .program-card:hover { background: var(--surface-2); }
  .program-card:active { transform: scale(0.98); }
  .card-top { display: flex; align-items: center; justify-content: space-between; }
  .program-name { font-size: 16px; font-weight: 700; color: var(--text-1); }
  .active-badge {
    padding: 3px 10px; border-radius: var(--radius-full);
    background: var(--accent-dim); color: var(--accent);
    font-size: 11px; font-weight: 700; text-transform: uppercase;
  }
  .card-meta { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
  .coach-badge {
    display: inline-flex; align-items: center; gap: 4px;
    padding: 3px 10px; border-radius: var(--radius-full);
    background: var(--accent-dim); color: var(--accent);
    font-size: 11px; font-weight: 600;
  }
  .goal-tag {
    padding: 3px 10px; border-radius: var(--radius-full);
    background: var(--surface-2); font-size: 12px; color: var(--text-2); text-transform: capitalize;
  }
  .template-count { font-size: 12px; color: var(--text-3); }
  .program-card.is-active {
    border-color: color-mix(in srgb, var(--accent) 35%, var(--border));
    background: color-mix(in srgb, var(--accent) 3%, var(--surface-1));
  }

  /* Active-program progress chip — Week 3 · 12 sessions */
  .card-progress {
    display: flex; align-items: center; gap: 6px;
    font-size: 11px; font-weight: 700; color: var(--accent);
    margin-top: 2px;
  }
  .progress-sep { color: var(--text-3); font-weight: 500; }
  .card-paused {
    display: flex; align-items: center; gap: 4px;
    font-size: 11px; font-weight: 500; color: var(--text-3);
  }
  .card-paused .material-symbols-rounded { font-size: 14px; color: var(--excused); }

  .empty { text-align: center; padding: 48px 24px; color: var(--text-3); }
  .empty .material-symbols-rounded { font-size: 48px; display: block; margin-bottom: 12px; color: var(--text-3); }
  .empty h3 { font-size: 20px; color: var(--text-2); margin: 0 0 8px; }
  .empty p { margin: 0 0 16px; font-size: 14px; }

  .loading { text-align: center; padding: 48px; color: var(--text-3); }

  /* Form sheet styles */
  .form-sheet { padding: 4px 0 8px; }
  .form-title { font-size: 20px; font-weight: 700; color: var(--text-1); margin: 0 0 20px; }
  .form-group { margin-bottom: 16px; }
  .form-label { display: block; font-size: 13px; font-weight: 600; color: var(--text-2); margin-bottom: 6px; }
  .form-input, .form-select {
    width: 100%; padding: 12px 14px;
    background: var(--surface-2); border: 1px solid var(--border);
    border-radius: var(--radius-md); color: var(--text-1);
    font-size: 15px; font-family: inherit; outline: none;
  }
  .form-input:focus, .form-select:focus { border-color: var(--accent); }
  .form-hint { margin: 6px 0 0; font-size: 12px; color: var(--text-3); line-height: 1.4; }
  .form-actions { display: flex; gap: 10px; margin-top: 24px; }
  .form-actions button { flex: 1; padding: 13px; font-size: 15px; }

  /* Mobile default — preview pane hidden. Programs body flows as a
     plain block so the existing single-column card list is unchanged
     on phones and force-mobile-layout viewports. */
  .programs-preview-pane { display: none; }

  /* ────────────────────────────────────────────────────────────
     Wide-layout Programs library. Same shape idiom as Exercises:
       - .content becomes a 2-col grid — the tile-grid card wall on
         the left, sticky inline preview pane on the right.
       - .program-list flips from a vertical stack to a tile grid
         (auto-fill / minmax 320px) so a lifter comparing programs
         sees the whole library at once.
       - Tapping a card loads the program's templates into the
         preview pane instead of route-pushing — one glance vs.
         open/back/open/back.
     Gated by html:not(.force-mobile-layout) so the desktop opt-out
     toggle in Settings still delivers the phone-shaped list at
     any width. */
  @media all {
    :global(html.wide-content) .content {
      display: grid;
      /* The pane gives ground when there is less room, so the card column
         keeps its 320px minimum. At 1280px this still resolves to 380px. */
      grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
      gap: 24px;
      align-items: start;
    }
    :global(html.wide-content) .content > .programs-body {
      min-width: 0;
    }
    :global(html.wide-content) .content > .programs-body > .program-list {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(320px, 1fr));
      gap: 12px;
    }
    /* Selected card carries an accent border so the user tracks
       which program the preview pane is showing. */
    :global(html.wide-content) .content > .programs-body :global(.program-card.selected-for-preview) {
      border-color: var(--accent);
      box-shadow: 0 0 0 1px var(--accent);
    }
    /* Preview pane — sticky in the right column. Same surface
       tokens as the rest of the library preview panes. */
    :global(html.wide-content) .content > .programs-preview-pane {
      display: flex;
      flex-direction: column;
      gap: 10px;
      background: var(--surface-1);
      border: 1px solid var(--border);
      border-radius: var(--radius-md);
      padding: 14px;
      position: sticky;
      top: calc(var(--page-top, var(--safe-top)) + 130px + var(--hamburger-row, 0px));
      align-self: start;
      max-height: calc(100vh
        - var(--page-top, var(--safe-top))
        - 150px
        - var(--hamburger-row, 0px)
        - var(--nav-h, 0px)
        - var(--bottom-overlays, 0px)
        - var(--safe-bottom, 0px));
      overflow-y: auto;
      scrollbar-width: thin;
      scrollbar-color: var(--border) transparent;
    }
    .ppp-head {
      display: flex;
      align-items: flex-start;
      justify-content: space-between;
      gap: 8px;
    }
    .ppp-title-block { min-width: 0; flex: 1; display: flex; flex-direction: column; gap: 6px; }
    .ppp-title {
      margin: 0;
      font-size: 16px;
      font-weight: 700;
      color: var(--text-1);
      line-height: 1.25;
    }
    .ppp-meta { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; }
    .ppp-meta-item {
      font-size: 11px;
      color: var(--text-3);
      padding: 2px 8px;
      background: var(--surface-2);
      border-radius: var(--radius-full);
    }
    .ppp-close {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 28px;
      height: 28px;
      background: transparent;
      border: none;
      border-radius: 6px;
      color: var(--text-3);
      cursor: pointer;
      transition: background var(--dur-fast), color var(--dur-fast);
      flex-shrink: 0;
    }
    .ppp-close:hover { background: var(--surface-2); color: var(--text-1); }
    .ppp-close .material-symbols-rounded { font-size: 18px; }
    .ppp-desc {
      margin: 0;
      font-size: 12px;
      color: var(--text-3);
      line-height: 1.5;
    }
    .ppp-templates-head {
      font-size: 11px;
      font-weight: 600;
      color: var(--text-3);
      text-transform: uppercase;
      letter-spacing: 0.06em;
      margin-top: 4px;
    }
    .ppp-templates {
      list-style: none;
      padding: 0;
      margin: 0;
      display: flex;
      flex-direction: column;
      gap: 4px;
    }
    .ppp-template {
      display: flex;
      align-items: center;
      gap: 10px;
      padding: 8px 10px;
      background: var(--surface-2);
      border-radius: var(--radius-sm);
    }
    .ppp-template-num {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 22px;
      height: 22px;
      border-radius: 50%;
      background: var(--accent-dim);
      color: var(--accent);
      font-size: 11px;
      font-weight: 700;
      flex-shrink: 0;
    }
    .ppp-template-body { display: flex; flex-direction: column; gap: 2px; min-width: 0; flex: 1; }
    .ppp-template-name {
      font-size: 13px;
      font-weight: 600;
      color: var(--text-1);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .ppp-template-meta { font-size: 11px; color: var(--text-3); }
    .ppp-full-btn {
      width: 100%;
      padding: 8px 12px;
      justify-content: center;
      margin-top: 6px;
    }
    .ppp-full-btn .material-symbols-rounded { font-size: 18px; }
    .ppp-loading,
    .ppp-empty-templates {
      font-size: 12px;
      color: var(--text-3);
      font-style: italic;
      padding: 8px 2px;
    }
    .ppp-empty {
      display: flex;
      flex-direction: column;
      align-items: center;
      text-align: center;
      gap: 6px;
      padding: 40px 16px;
      color: var(--text-3);
    }
    .ppp-empty-icon { font-size: 32px; opacity: 0.6; }
    .ppp-empty-title { margin: 0; font-size: 14px; font-weight: 600; color: var(--text-2); }
    .ppp-empty-desc { margin: 0; font-size: 12px; line-height: 1.5; max-width: 260px; }
  }

  /* Dealt onto the two pages of a half-open foldable. The rule above waits for
     a desktop-sized viewport, which a foldable never reaches, so this turns
     the same grid on from the crease. */
  :global(html.fold-book) .program-list.fold-split {
    display: grid;
    gap: 12px;
    align-items: start;
  }

  /* Desktop keeps its fixed-width pane. The half-and-half split above is for
     the in-between widths a foldable lands in. */
  @media (min-width: 1280px) {
    :global(html.wide-content) .content {
      grid-template-columns: minmax(0, 1fr) 380px;
    }
  }

  .ppp-head-actions { display: flex; align-items: center; gap: 2px; }
  .ppp-rename { display: flex; flex-direction: column; gap: 12px; padding: 4px 0 8px; }
  .ppp-rename-actions { display: flex; justify-content: flex-end; gap: 8px; }
  /* A primary action wants a real touch target, not a 40px pill. */
  .ppp-full-btn { min-height: 48px; }

  /* 28px was under the touch-target minimum on a device. */
  .ppp-close { min-width: 40px; min-height: 40px; }

  /* The pane lists the workouts, so they open the workout. Without this a
     wide screen needed four taps to reach the editor where a phone needed
     two: the pane swallowed the tap and sent you via Full details. */
  .ppp-template-btn {
    display: flex; align-items: center; gap: 10px; width: 100%;
    background: none; border: 0; padding: 0; margin: 0;
    color: inherit; font: inherit; text-align: left; cursor: pointer;
    min-height: 44px; min-width: 0;
  }
  .ppp-template-btn .ppp-template-body { min-width: 0; flex: 1; }
  .ppp-template-chev { margin-left: auto; opacity: 0.5; font-size: 20px; flex: none; }
  .ppp-template-btn:hover .ppp-template-chev { opacity: 0.9; }

  /* Same rule as the program page: the card's heading and its primary action
     stay put, and only the list between them scrolls. Putting overflow on the
     whole card scrolled the title out of view. */
  :global(html.wide-content) .programs-preview-pane { overflow: hidden; min-height: 0; }
  :global(html.wide-content) .programs-preview-pane .ppp-head,
  :global(html.wide-content) .programs-preview-pane .ppp-desc,
  :global(html.wide-content) .programs-preview-pane .ppp-templates-head,
  :global(html.wide-content) .programs-preview-pane .ppp-full-btn { flex: none; }
  :global(html.wide-content) .programs-preview-pane .ppp-templates {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    scrollbar-width: thin;
    scrollbar-color: var(--border) transparent;
  }
</style>

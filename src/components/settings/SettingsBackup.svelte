<script>
  import { slide } from 'svelte/transition';
  import { _ } from 'svelte-i18n';
  import { currentUser, userMgmtActive, logout } from '../../stores/auth.js';
  import {
    appearance, applyAppearance, accentColor, applyAccentColor,
    weightUnit, dateFormat, timeFormat, weeklyWorkoutGoal,
    navStyle, sidebarPersistent, disableAnimations, bannerStyle,
    startPage, screenKeepAwake, goalCelebrations, regionalFallback,
  } from '../../stores/settings.js';
  import { showSuccess, showError } from '../../stores/toast.js';
  import Dialog from '../ui/Dialog.svelte';
  import TimePicker from '../ui/TimePicker.svelte';
  import { isNative, getNativeMode } from '../../lib/platform.js';
  import {
    localBackupSchedule, localBackupTime, localBackupRetention,
    localBackupLastRun, localBackupLastError, localBackupSetAt,
  } from '../../stores/settings.js';
  import { nextBackupAt } from '../../../server/lib/backup-schedule.js';

  export let expanded = false;
  export let visible = true;
  export let onToggle = () => {};

  let fullBackups = [];
  let fullBackupBusy = false;
  let restoreTarget = null;
  let deleteTarget = null;
  let showRestoreDialog = false;
  let showDeleteBkDialog = false;
  let showUploadRestoreDialog = false;
  let uploadRestoreFile = null;
  let restoreStatus = null;
  let restoreProgressEl;

  let showClearDataDialog = false;
  let showClearSettingsDialog = false;

  // Mode gates — server full-backup APIs return 501 in local mode, so
  // the manual Create / Restore / list buttons are server-mode only.
  // Auto Backup config renders in both modes from different sources.
  const _isNativeLocal = isNative && getNativeMode() === 'local';
  $: serverEnabled = !_isNativeLocal;

  // Scheduled-backup state — TraceApps parity with NT + CT.
  let scheduleCfg = null;
  let scheduleBusy = false;

  async function loadSchedule() {
    if (!serverEnabled) return;
    try {
      const res = await fetch('/api/full-backup/schedule', { credentials: 'include' });
      if (!res.ok) return;
      scheduleCfg = await res.json();
    } catch {}
  }

  // The browser's own zone: a time picked here is on this clock (TraceApps/notetrace#44).
  const browserZone = (() => {
    try { return Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch { return ''; }
  })();
  // Running in another zone than this browser's (an install from before #44,
  // or set from elsewhere): say so in both times, with a way to switch.
  $: zoneDiffers = !!(scheduleCfg && !scheduleCfg.envLocked && scheduleCfg.runsIn && browserZone
    && scheduleCfg.schedule !== 'off' && !_sameZone(scheduleCfg.runsIn, browserZone));
  // Browsers and Node name some zones differently (Asia/Calcutta and
  // Asia/Kolkata, UTC and Etc/UTC): the same zone when this browser resolves
  // both to one name, or their clocks agree all through the coming year.
  function _sameZone(a, b) {
    if (a === b) return true;
    const name = (z) => { try { return new Intl.DateTimeFormat('en-US', { timeZone: z }).resolvedOptions().timeZone; } catch { return null; } };
    const na = name(a), nb = name(b);
    if (!na || !nb) return false;
    if (na === nb) return true;
    const clock = (z, t) => new Intl.DateTimeFormat('en-US', { timeZone: z, hourCycle: 'h23', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' }).format(t);
    const now = Date.now();
    for (let i = 0; i < 366; i++) {
      const t = now + i * 86_400_000;
      if (clock(a, t) !== clock(b, t)) return false;
    }
    return true;
  }
  function _clock(time) {
    // "2:00 AM" for "02:00", as the schedule says it (in its own zone).
    const [hh, mm] = String(time || '').split(':').map(n => parseInt(n, 10));
    if (!Number.isFinite(hh) || !Number.isFinite(mm)) return time || '';
    return new Date(Date.UTC(2000, 0, 1, hh, mm)).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit', timeZone: 'UTC' });
  }
  function _hereFor(cfg) {
    if (!cfg?.nextRunAt) return '';
    return new Date(cfg.nextRunAt).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  }

  async function saveSchedule(patch) {
    if (!scheduleCfg || scheduleCfg.envLocked) return;
    // A time or schedule picked here is in this browser's zone, so it goes with it.
    if (browserZone && (patch.time != null || patch.schedule != null)) patch = { ...patch, timeZone: browserZone };
    scheduleBusy = true;
    try {
      const res = await fetch('/api/full-backup/schedule', {
        method: 'PUT',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        showError(data.error || $_('settings_backup.toast.save_failed'));
        await loadSchedule();
        return;
      }
      scheduleCfg = data;
    } catch (e) {
      showError(e?.message || $_('settings_backup.toast.save_failed'));
    } finally {
      scheduleBusy = false;
    }
  }

  $: localScheduleCfg = _isNativeLocal ? {
    schedule:      $localBackupSchedule  || 'off',
    time:          $localBackupTime      || '03:00',
    retention:     parseInt($localBackupRetention, 10) || 7,
    lastAutoRun:   $localBackupLastRun   || null,
    setAt:         $localBackupSetAt     || null,
    lastAutoError: $localBackupLastError || null,
    envLocked:     false,
  } : null;

  function saveLocalSchedule(patch) {
    if (!_isNativeLocal) return;
    // Its first run comes at the time set, after now (TraceApps/notetrace#44).
    if (patch.schedule != null || patch.time != null) localBackupSetAt.set(new Date().toISOString());
    if (patch.schedule != null && ['off','daily','weekly','monthly'].includes(patch.schedule)) {
      localBackupSchedule.set(patch.schedule);
    }
    if (patch.time != null && /^\d{1,2}:\d{2}$/.test(patch.time)) {
      const [h, m] = patch.time.split(':').map(n => parseInt(n, 10));
      if (h >= 0 && h <= 23 && m >= 0 && m <= 59) {
        localBackupTime.set(`${String(h).padStart(2,'0')}:${String(m).padStart(2,'0')}`);
      }
    }
    if (patch.retention != null) {
      const r = parseInt(patch.retention, 10);
      if (Number.isFinite(r) && r >= 1 && r <= 99) localBackupRetention.set(r);
    }
  }

  function _formatRelative(iso) {
    if (!iso) return null;
    const ms = Date.now() - new Date(iso).getTime();
    if (!Number.isFinite(ms) || ms < 0) return null;
    const hours = ms / 3_600_000;
    if (hours < 1)   return $_('settings_backup.relative.minutes_ago', { values: { n: Math.max(1, Math.round(ms / 60_000)) } });
    if (hours < 36)  return $_('settings_backup.relative.hours_ago', { values: { n: Math.round(hours) } });
    return $_('settings_backup.relative.days_ago', { values: { n: Math.round(hours / 24) } });
  }
  function _nextDueLabel(cfg) {
    if (!cfg || cfg.schedule === 'off') return null;
    // The server says exactly when; the phone's own schedule (and an older
    // server) uses the same rule here, on this device's clock (TraceApps/notetrace#44).
    const at = new Date(cfg.nextRunAt || nextBackupAt({ ...cfg, timeZone: null }) || NaN);
    if (!Number.isFinite(at.getTime())) return null;
    return at.toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  }


  $: if (expanded && serverEnabled) loadFullBackups();
  $: if (expanded && serverEnabled) loadSchedule();

  async function loadFullBackups() {
    try {
      const res = await fetch('/api/full-backup', { credentials: 'include' });
      if (!res.ok) {
        // Surface the server's error so the user knows the list is empty
        // because of a failure (not because there are no backups). The
        // catch block previously swallowed both fetch errors AND non-2xx
        // responses, leaving the user with a silent empty list.
        const body = await res.json().catch(() => ({}));
        showError(body?.error || $_('settings_backup.toast.cant_load_backups', { values: { status: res.status } }));
        return;
      }
      fullBackups = await res.json();
    } catch (e) {
      showError(e?.message || $_('settings_backup.toast.cant_reach_load'));
    }
  }

  async function createFullBackup() {
    fullBackupBusy = true;
    try {
      const res = await fetch('/api/full-backup', { method: 'POST', credentials: 'include' });
      if (!res.ok) throw new Error((await res.json()).error || $_('settings_backup.toast.backup_failed'));
      showSuccess($_('settings_backup.toast.backup_created'));
      await loadFullBackups();
    } catch(e) { showError(e.message); }
    fullBackupBusy = false;
  }

  function downloadBackup(name) {
    const a = document.createElement('a');
    a.href = `/api/full-backup/${encodeURIComponent(name)}/download`;
    a.download = name;
    a.click();
  }

  function confirmRestoreBackup() {
    showRestoreDialog = false;
    restoreStatus = { phase: 'restoring', percent: 40, label: $_('settings_backup.progress.restoring') };
    scrollToProgress();
    fetch(`/api/full-backup/${encodeURIComponent(restoreTarget)}/restore`, {
      method: 'POST', credentials: 'include',
    }).then(res => {
      if (!res.ok) throw new Error($_('settings_backup.toast.restore_failed'));
      restoreStatus = { phase: 'restoring', percent: 100, label: $_('settings_backup.progress.restore_complete') };
      setTimeout(() => location.reload(), 1500);
    }).catch(e => {
      showError(e.message);
      restoreStatus = null;
    });
  }

  function confirmDeleteBackup() {
    showDeleteBkDialog = false;
    fetch(`/api/full-backup/${encodeURIComponent(deleteTarget)}`, {
      method: 'DELETE', credentials: 'include',
    }).then(() => loadFullBackups()).catch(e => showError(e.message));
  }

  function pickUploadRestore() {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.zip';
    input.onchange = () => {
      if (!input.files?.[0]) return;
      uploadRestoreFile = input.files[0];
      showUploadRestoreDialog = true;
    };
    input.click();
  }

  function confirmUploadRestore() {
    showUploadRestoreDialog = false;
    restoreStatus = { phase: 'uploading', percent: 0, label: $_('settings_backup.progress.uploading') };
    scrollToProgress();

    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/full-backup/upload-restore');
    xhr.withCredentials = true;
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) {
        restoreStatus = { phase: 'uploading', percent: Math.round((e.loaded / e.total) * 85), label: $_('settings_backup.progress.uploading') };
      }
    };
    xhr.onload = () => {
      if (xhr.status >= 400) {
        const msg = xhr.status === 413 ? $_('settings_backup.toast.file_too_large') : (JSON.parse(xhr.responseText || '{}').error || $_('settings_backup.toast.restore_failed'));
        showError(msg);
        restoreStatus = null;
        return;
      }
      restoreStatus = { phase: 'restoring', percent: 95, label: $_('settings_backup.progress.restoring') };
      setTimeout(() => {
        restoreStatus = { phase: 'restoring', percent: 100, label: $_('settings_backup.progress.restore_complete') };
        setTimeout(() => location.reload(), 1000);
      }, 600);
    };
    xhr.onerror = () => { showError($_('common.errors.network_error_upload')); restoreStatus = null; };
    const form = new FormData();
    form.append('backup', uploadRestoreFile);
    xhr.send(form);
  }

  // This phone's own backup (no server).
  let localBusy = false;
  let localRestoreFile = null;
  let showLocalRestoreDialog = false;

  async function createLocalBackup() {
    localBusy = true;
    try {
      const { exportBackup } = await import('../../lib/local-backup.js');
      await exportBackup();
      showSuccess($_('settings_backup.toast.backup_created'));
    } catch (e) { showError(e?.message || $_('settings_backup.toast.backup_failed')); }
    localBusy = false;
  }

  function pickLocalRestore() {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.json,application/json';
    input.onchange = () => {
      if (!input.files?.[0]) return;
      localRestoreFile = input.files[0];
      showLocalRestoreDialog = true;
    };
    input.click();
  }

  async function confirmLocalRestore() {
    showLocalRestoreDialog = false;
    localBusy = true;
    try {
      const { importBackup } = await import('../../lib/local-backup.js');
      await importBackup(await localRestoreFile.text());
      showSuccess($_('settings_backup.progress.restore_complete'));
      setTimeout(() => location.reload(), 1000);
    } catch (e) {
      showError(e?.code === 'NOT_A_BACKUP' ? $_('settings_backup.toast.not_a_backup') : (e?.message || $_('settings_backup.toast.restore_failed')));
      localBusy = false;
    }
  }

  function fmtBytes(b) {
    if (b < 1024) return b + ' B';
    if (b < 1024 * 1024) return (b / 1024).toFixed(1) + ' KB';
    return (b / (1024 * 1024)).toFixed(1) + ' MB';
  }

  function scrollToProgress() {
    setTimeout(() => restoreProgressEl?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 100);
  }

  function resetDefaults() {
    appearance.set('system');     applyAppearance('system');
    accentColor.set('orange');    applyAccentColor('orange');
    weightUnit.set('lbs');
    // Today's defaults (the server's, else this device's region), not US.
    dateFormat.set(regionalFallback('dateFormat', 'US'));
    timeFormat.set(regionalFallback('timeFormat', '12h'));
    weeklyWorkoutGoal.set(3);
    navStyle.set('bottom');
    sidebarPersistent.set(false);
    disableAnimations.set(false);
    bannerStyle.set('off');
    startPage.set('/');
    screenKeepAwake.set(true);
    goalCelebrations.set(true);
    showSuccess($_('settings_backup.toast.settings_reset'));
  }

  async function clearAllData() {
    showClearDataDialog = false;
    try {
      const res = await fetch('/api/settings/clear-data', { method: 'DELETE', credentials: 'include' });
      if (!res.ok) throw new Error((await res.json()).error || $_('common.errors.failed'));
      showSuccess($_('settings_backup.toast.data_cleared'));
      setTimeout(() => location.reload(), 1000);
    } catch(e) { showError(e.message); }
  }

  async function clearAllSettings() {
    showClearSettingsDialog = false;
    resetDefaults();
  }
</script>

{#if visible}
  <button class="section-toggle" on:click={onToggle}>
    <span class="si"><span class="material-symbols-rounded">backup</span></span>
    <span class="section-name">{$_('settings.backup.section')}</span>
    <span class="material-symbols-rounded chevron" class:rotated={expanded}>expand_more</span>
  </button>
  {#if expanded}
    <div class="section-body" transition:slide={{ duration: 180 }}>

      <!-- Auto Backup — admin-global (server) or per-device (local).
           Mirrors NutriTrace + CookTrace 1:1. Off by default. -->
      {#if scheduleCfg || localScheduleCfg}
        {@const _cfg = scheduleCfg || localScheduleCfg}
        {@const _isLocal = !scheduleCfg && !!localScheduleCfg}
        <p class="sub-label">{$_('settings_backup.sections.auto_backup')}</p>
        <div class="card">
          <div style="padding:14px 16px">
            <div class="auto-bk">
              <div class="auto-bk-head">
                <span class="auto-bk-title">{$_('settings_backup.auto.schedule')}</span>
                {#if _cfg.envLocked}
                  <span class="env-lock-pill" title={$_('settings_backup.auto.env_lock_title')}>{$_('settings_backup.auto.env_lock_pill')}</span>
                {/if}
              </div>
              <div class="auto-bk-fields">
                <label class="auto-bk-field">
                  <span class="auto-bk-label">{$_('settings_backup.auto.schedule')}</span>
                  <select class="select sel-sm"
                    value={_cfg.schedule}
                    disabled={_cfg.envLocked || scheduleBusy}
                    on:change={(e) => _isLocal ? saveLocalSchedule({ schedule: e.target.value }) : saveSchedule({ schedule: e.target.value })}>
                    <option value="off">{$_('settings_backup.auto.schedule_off')}</option>
                    <option value="daily">{$_('settings_backup.auto.schedule_daily')}</option>
                    <option value="weekly">{$_('settings_backup.auto.schedule_weekly')}</option>
                    <option value="monthly">{$_('settings_backup.auto.schedule_monthly')}</option>
                  </select>
                </label>
                {#if _cfg.schedule !== 'off'}
                  <label class="auto-bk-field">
                    <span class="auto-bk-label">{$_('settings_backup.auto.time')}</span>
                    <TimePicker value={_cfg.time}
                      disabled={_cfg.envLocked || scheduleBusy}
                      on:change={(e) => _isLocal ? saveLocalSchedule({ time: e.detail }) : saveSchedule({ time: e.detail })} />
                    {#if !_isLocal && _cfg.runsIn}
                      <span class="auto-bk-zone">{_cfg.runsIn}</span>
                    {/if}
                  </label>
                  <label class="auto-bk-field">
                    <span class="auto-bk-label">{$_('settings_backup.auto.keep_last')}</span>
                    <input class="input" type="number" min="1" max="99"
                      value={_cfg.retention}
                      disabled={_cfg.envLocked || scheduleBusy}
                      on:change={(e) => _isLocal ? saveLocalSchedule({ retention: e.target.value }) : saveSchedule({ retention: e.target.value })} />
                  </label>
                {/if}
              </div>
              {#if _cfg.schedule !== 'off'}
                <div class="auto-bk-status">
                  {#if _cfg.lastAutoError}
                    <div class="auto-bk-status-row error">
                      <span class="material-symbols-rounded" style="font-size:16px">error</span>
                      <span>{$_('settings_backup.auto.last_failed', { values: { error: _cfg.lastAutoError } })}</span>
                    </div>
                  {/if}
                  {#if _cfg.lastAutoRun}
                    <div class="auto-bk-status-row">
                      <span class="material-symbols-rounded" style="font-size:16px">check_circle</span>
                      <span>{$_('settings_backup.auto.last_success', { values: { when: _formatRelative(_cfg.lastAutoRun) } })}</span>
                    </div>
                  {/if}
                  {#if _nextDueLabel(_cfg)}
                    <div class="auto-bk-status-row">
                      <span class="material-symbols-rounded" style="font-size:16px">schedule</span>
                      <span>{_isLocal ? $_('settings_backup.auto.next_when_open', { values: { when: _nextDueLabel(_cfg) } }) : $_('settings_backup.auto.next', { values: { when: _nextDueLabel(_cfg) } })}</span>
                    </div>
                  {/if}
                  {#if !_isLocal && zoneDiffers}
                    <div class="auto-bk-status-row zone-differs">
                      <span class="material-symbols-rounded" style="font-size:16px">public</span>
                      <span>{$_('settings_backup.auto.zone_differs', { values: { time: _clock(_cfg.time), zone: _cfg.runsIn, local: _hereFor(_cfg) } })}</span>
                      <button class="btn btn-secondary btn-sm" disabled={scheduleBusy}
                        on:click={() => saveSchedule({ timeZone: browserZone })}>{$_('settings_backup.auto.use_my_zone')}</button>
                    </div>
                  {/if}
                  <div class="auto-bk-status-row subtle">
                    {_isLocal
                      ? (_cfg.retention === 1
                          ? $_('settings_backup.auto.retention_note_local',        { values: { n: _cfg.retention } })
                          : $_('settings_backup.auto.retention_note_local_plural', { values: { n: _cfg.retention } }))
                      : (_cfg.retention === 1
                          ? $_('settings_backup.auto.retention_note',        { values: { n: _cfg.retention } })
                          : $_('settings_backup.auto.retention_note_plural', { values: { n: _cfg.retention } }))}
                  </div>
                </div>
              {/if}
            </div>
          </div>
        </div>
      {/if}

      {#if serverEnabled}
      <p class="sub-label">{$_('settings_backup.sections.full_backup')}</p>
      <div class="card">
        <div style="padding:12px 16px 4px">
          <p class="setting-desc" style="margin:0 0 12px">{$_('settings_backup.full.desc')}</p>
          <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:14px">
            <button class="btn btn-primary" style="height:36px;font-size:13px"
              on:click={createFullBackup} disabled={fullBackupBusy}>
              {#if fullBackupBusy}
                <span class="material-symbols-rounded spin" style="font-size:16px">autorenew</span> {$_('settings_backup.full.working')}
              {:else}
                <span class="material-symbols-rounded" style="font-size:16px">add_circle</span> {$_('settings_backup.full.create')}
              {/if}
            </button>
            <button class="btn btn-secondary" style="height:36px;font-size:13px"
              on:click={pickUploadRestore} disabled={fullBackupBusy}>
              <span class="material-symbols-rounded" style="font-size:16px">upload</span> {$_('settings_backup.full.upload_restore')}
            </button>
          </div>
          {#if restoreStatus}
            <div class="restore-progress" bind:this={restoreProgressEl}>
              <div class="restore-progress-label">
                <span class="material-symbols-rounded spin" style="font-size:15px;flex-shrink:0">autorenew</span>
                {restoreStatus.label}
              </div>
              <div class="restore-progress-track">
                <div class="restore-progress-fill" style="width:{restoreStatus.percent}%"></div>
              </div>
            </div>
          {/if}
        </div>

        {#if fullBackups.length > 0}
          <div class="setting-divider"></div>
          <div class="backup-table-header">
            <span>{$_('settings_backup.full.col_name')}</span>
            <span>{$_('settings_backup.full.col_created')}</span>
            <span>{$_('settings_backup.full.col_size')}</span>
            <span></span>
          </div>
          <div class="setting-divider"></div>
          {#each fullBackups as bk, i}
            {#if i > 0}<div class="setting-divider"></div>{/if}
            <div class="backup-row">
              <span class="backup-name">{bk.filename || bk.name}</span>
              <span class="backup-col-date">{new Date(bk.createdAt || bk.created_at || bk.name).toLocaleDateString()}</span>
              <span class="backup-col-size">{fmtBytes(bk.size || 0)}</span>
              <div class="backup-actions">
                <button class="btn btn-secondary backup-action-btn"
                  on:click={() => downloadBackup(bk.filename || bk.name)}>
                  <span class="material-symbols-rounded" style="font-size:15px">download</span> {$_('settings_backup.full.download')}
                </button>
                <button class="btn btn-secondary backup-action-btn"
                  on:click={() => { restoreTarget = bk.filename || bk.name; showRestoreDialog = true; }} disabled={fullBackupBusy}>
                  <span class="material-symbols-rounded" style="font-size:15px">restore</span> {$_('settings_backup.full.restore')}
                </button>
                <button class="btn-icon-danger"
                  on:click={() => { deleteTarget = bk.filename || bk.name; showDeleteBkDialog = true; }} title={$_('settings_backup.full.delete_title')}>
                  <span class="material-symbols-rounded" style="font-size:20px">delete</span>
                </button>
              </div>
            </div>
          {/each}
        {:else}
          <div class="setting-divider"></div>
          <p style="padding:12px 16px;font-size:13px;color:var(--text-3);margin:0">{$_('settings_backup.full.empty')}</p>
        {/if}
      </div>
      {/if}

      {#if _isNativeLocal}
      <p class="sub-label">{$_('settings_backup.sections.full_backup')}</p>
      <div class="card">
        <div style="padding:12px 16px 14px">
          <p class="setting-desc" style="margin:0 0 12px">{$_('settings_backup.full.desc_local')}</p>
          <div style="display:flex;gap:8px;flex-wrap:wrap">
            <button class="btn btn-primary" style="height:36px;font-size:13px"
              on:click={createLocalBackup} disabled={localBusy}>
              {#if localBusy}
                <span class="material-symbols-rounded spin" style="font-size:16px">autorenew</span> {$_('settings_backup.full.working')}
              {:else}
                <span class="material-symbols-rounded" style="font-size:16px">add_circle</span> {$_('settings_backup.full.create')}
              {/if}
            </button>
            <button class="btn btn-secondary" style="height:36px;font-size:13px"
              on:click={pickLocalRestore} disabled={localBusy}>
              <span class="material-symbols-rounded" style="font-size:16px">restore</span> {$_('settings_backup.full.restore_file')}
            </button>
          </div>
        </div>
      </div>
      {/if}

      <p class="sub-label danger-zone-label">{$_('settings_backup.sections.danger_zone')}</p>
      <div class="card danger-zone-card">
        <button class="setting-row setting-action danger" on:click={() => showClearSettingsDialog = true}>
          <span class="material-symbols-rounded si-danger">manage_history</span>
          <div class="setting-label-group">
            <span class="setting-label" style="color:var(--danger)">{$_('settings_backup.danger.clear_settings')}</span>
            <div class="setting-desc">{$_('settings_backup.danger.clear_settings_desc')}</div>
          </div>
          <span class="material-symbols-rounded" style="font-size:18px;color:var(--danger);flex-shrink:0">chevron_right</span>
        </button>
        <div class="setting-divider"></div>
        <button class="setting-row setting-action danger" on:click={() => showClearDataDialog = true}>
          <span class="material-symbols-rounded si-danger">delete_forever</span>
          <div class="setting-label-group">
            <span class="setting-label" style="color:var(--danger)">{$_('settings_backup.danger.clear_data')}</span>
            <div class="setting-desc">{$_('settings_backup.danger.clear_data_desc')}</div>
          </div>
          <span class="material-symbols-rounded" style="font-size:18px;color:var(--danger);flex-shrink:0">chevron_right</span>
        </button>
        <!-- Delete my account lives in Profile → Danger zone (single source of truth). -->
      </div>
    </div>
  {/if}
{/if}

<Dialog bind:open={showRestoreDialog}
  title={$_('settings_backup.dialogs.restore_title')}
  message={$_('settings_backup.dialogs.restore_msg')}
  confirmText={$_('settings_backup.dialogs.restore_confirm')}
  cancelText={$_('settings_backup.dialogs.cancel')}
  dangerous
  on:confirm={confirmRestoreBackup}
/>

<Dialog bind:open={showLocalRestoreDialog}
  title={$_('settings_backup.dialogs.restore_title')}
  message={$_('settings_backup.dialogs.restore_msg')}
  confirmText={$_('settings_backup.dialogs.restore_confirm')}
  cancelText={$_('settings_backup.dialogs.cancel')}
  dangerous
  on:confirm={confirmLocalRestore}
/>

<Dialog bind:open={showUploadRestoreDialog}
  title={$_('settings_backup.dialogs.upload_restore_title')}
  message={$_('settings_backup.dialogs.upload_restore_msg')}
  confirmText={$_('settings_backup.dialogs.restore_confirm')}
  cancelText={$_('settings_backup.dialogs.cancel')}
  dangerous
  on:confirm={confirmUploadRestore}
/>

<Dialog bind:open={showDeleteBkDialog}
  title={$_('settings_backup.dialogs.delete_backup_title')}
  message={$_('settings_backup.dialogs.delete_backup_msg')}
  confirmText={$_('settings_backup.dialogs.delete_backup_confirm')}
  cancelText={$_('settings_backup.dialogs.cancel')}
  dangerous
  on:confirm={confirmDeleteBackup}
/>

<Dialog bind:open={showClearDataDialog}
  title={$_('settings_backup.dialogs.clear_data_title')}
  message={$_('settings_backup.dialogs.clear_data_msg')}
  confirmText={$_('settings_backup.dialogs.clear_data_confirm')}
  cancelText={$_('settings_backup.dialogs.cancel')}
  dangerous
  on:confirm={clearAllData}
/>

<Dialog bind:open={showClearSettingsDialog}
  title={$_('settings_backup.dialogs.clear_settings_title')}
  message={$_('settings_backup.dialogs.clear_settings_msg')}
  confirmText={$_('settings_backup.dialogs.clear_settings_confirm')}
  cancelText={$_('settings_backup.dialogs.cancel')}
  dangerous
  on:confirm={clearAllSettings}
/>

<style>
  /* Auto Backup schedule block — TraceApps parity with NT + CT. */
  .auto-bk { display: flex; flex-direction: column; gap: 10px; }
  .auto-bk-head {
    display: flex; align-items: center; justify-content: space-between; gap: 8px;
  }
  .auto-bk-title {
    font-size: 13px; font-weight: 600; color: var(--text-1);
    text-transform: uppercase; letter-spacing: 0.04em;
  }
  .env-lock-pill {
    font-size: 11px; font-weight: 600;
    padding: 2px 8px;
    background: var(--surface-2); color: var(--text-3);
    border: 1px solid var(--border); border-radius: 999px;
  }
  .auto-bk-fields { display: flex; flex-wrap: wrap; gap: 10px; }
  .auto-bk-field { display: flex; flex-direction: column; gap: 4px; flex: 1 1 auto; min-width: 110px; }
  .auto-bk-label { font-size: 11px; color: var(--text-3); font-weight: 500; }
  .auto-bk-field .input, .auto-bk-field .select { width: 100%; }
  .auto-bk-field :global(.tp-trigger) {
    width: 100%; justify-content: space-between; height: 36px;
  }
  .auto-bk-status {
    display: flex; flex-direction: column; gap: 4px;
    padding: 8px 12px;
    background: var(--surface-2);
    border-radius: var(--radius-md);
    font-size: 12px; color: var(--text-2);
  }
  .auto-bk-status-row { display: flex; align-items: center; gap: 6px; }
  .auto-bk-zone { font-size: 11px; color: var(--text-3); overflow-wrap: anywhere; }
  .auto-bk-status-row.zone-differs { flex-wrap: wrap; }
  .auto-bk-status-row.zone-differs > span:nth-child(2) { flex: 1 1 200px; min-width: 0; }
  .auto-bk-status-row.subtle { color: var(--text-3); font-size: 11.5px; }
  .auto-bk-status-row.error  { color: var(--danger); }

  .sub-label {
    font-size: 11px; font-weight: 700; letter-spacing: 0.06em;
    text-transform: uppercase; color: var(--text-3);
    padding: 4px 2px 2px; margin: 0;
  }
  .setting-desc {
    font-size: 12px; color: var(--text-3); margin-top: 2px; font-weight: 400; line-height: 1.5;
  }
  .restore-progress {
    padding: 0 0 14px;
    display: flex; flex-direction: column; gap: 6px;
  }
  .restore-progress-label {
    display: flex; align-items: center; gap: 6px;
    font-size: 13px; color: var(--text-2);
  }
  .restore-progress-track {
    height: 6px; border-radius: 3px;
    background: var(--surface-2); overflow: hidden;
  }
  .restore-progress-fill {
    height: 100%; border-radius: 3px;
    background: var(--accent); transition: width 300ms ease;
  }
  .spin { animation: settings-spin 0.8s linear infinite; }
  @keyframes settings-spin { to { transform: rotate(360deg); } }

  .backup-table-header {
    display: grid;
    grid-template-columns: 1fr 100px 80px auto;
    gap: 12px; padding: 6px 16px;
    font-size: 11px; font-weight: 700; text-transform: uppercase;
    color: var(--text-3);
  }
  .backup-row {
    display: grid;
    grid-template-columns: 1fr 100px 80px auto;
    gap: 12px; padding: 10px 16px;
    align-items: center;
  }
  .backup-name {
    font-size: 12px; font-weight: 500; color: var(--text-1);
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  }
  .backup-col-date { font-size: 13px; color: var(--text-2); }
  .backup-col-size { font-size: 13px; color: var(--text-2); }
  .backup-actions {
    display: flex; align-items: center; gap: 6px;
    justify-content: flex-end; flex-wrap: wrap;
  }
  .backup-action-btn {
    height: 30px; font-size: 12px; padding: 0 10px;
    display: flex; align-items: center; gap: 4px;
  }
  .btn-icon-danger {
    background: none; border: none; cursor: pointer;
    color: var(--danger); padding: 0 4px;
    display: flex; align-items: center;
  }
  .btn-icon-danger:hover { opacity: 0.7; }
  .btn-icon-danger:disabled { opacity: 0.4; cursor: not-allowed; }

  .danger-zone-label { color: var(--danger) !important; opacity: 0.85; }
  .danger-zone-card { border-color: color-mix(in srgb, var(--danger) 30%, transparent); }
  .setting-action {
    cursor: pointer; background: none; border: none; width: 100%; text-align: left;
    transition: background var(--dur-fast);
  }
  .setting-action:hover { background: var(--surface-2); }
  .setting-action.danger:hover { background: rgba(255,92,92,0.06); }
  .si-danger {
    font-size: 20px; color: var(--danger); flex-shrink: 0;
    width: 32px; display: flex; align-items: center; justify-content: center;
  }

  @media (max-width: 480px) {
    .backup-table-header { display: none; }
    .backup-row {
      grid-template-columns: 1fr auto;
      grid-template-rows: auto auto;
    }
    .backup-name { grid-column: 1; grid-row: 1; }
    .backup-col-date { grid-column: 1; grid-row: 2; font-size: 12px; }
    .backup-col-size { display: none; }
    .backup-actions {
      grid-column: 2; grid-row: 1 / 3;
      flex-direction: column; align-items: stretch;
    }
    .backup-action-btn { justify-content: center; }
  }
</style>

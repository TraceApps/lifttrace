<script context="module">
  // Survives the remount between /settings and /settings/<slug> (NutriTrace #227).
  // railTop: the desktop rail is rebuilt by that remount too, so opening a
  // section from the index would otherwise snap the rail back to Profile.
  const _scrollMemo = { page: null, indexTop: 0, railTop: 0 };
</script>

<script>
  import { closeOnBack } from '../lib/back-stack.js';
  import { onMount, tick, afterUpdate, onDestroy } from 'svelte';
  import { fold } from '../lib/fold.js';
  import { HIDDEN_SETTINGS, HIDDEN_SETTINGS_NOTE } from '../lib/hidden-settings.js';
  import { slide, fade } from 'svelte/transition';
  import { push, querystring } from 'svelte-spa-router';
  import { _ } from 'svelte-i18n';
  import { currentUser, userMgmtActive } from '../stores/auth.js';
  import { accentColor, applyAccentColor, pageBanners, bannerStyle, aiEnabled, appearance as appearanceStore, disableAnimations } from '../stores/settings.js';
  import { activeProgram, loadActiveProgram } from '../stores/workout.js';
  import { showSuccess, showError } from '../stores/toast.js';
  import SettingsSupport from '../components/settings/SettingsSupport.svelte';
  import SettingsAbout from '../components/settings/SettingsAbout.svelte';
  import SettingsUpdates from '../components/settings/SettingsUpdates.svelte';
  import SettingsAppearance from '../components/settings/SettingsAppearance.svelte';
  import SettingsUnits from '../components/settings/SettingsUnits.svelte';
  import SettingsWorkout from '../components/settings/SettingsWorkout.svelte';
  import SettingsStatistics from '../components/settings/SettingsStatistics.svelte';
  import SettingsTrace from '../components/settings/SettingsTrace.svelte';
  import SettingsRadio from '../components/settings/SettingsRadio.svelte';
  import SettingsFederation from '../components/settings/SettingsFederation.svelte';
  import SettingsCatalog from '../components/settings/SettingsCatalog.svelte';
  import SettingsBackup from '../components/settings/SettingsBackup.svelte';
  import SettingsWorkoutImport from '../components/settings/SettingsWorkoutImport.svelte';
  import SettingsNotifications from '../components/settings/SettingsNotifications.svelte';
  import SettingsEmail from '../components/settings/SettingsEmail.svelte';
  import SettingsUserManagement from '../components/settings/SettingsUserManagement.svelte';
  import SettingsAuth from '../components/settings/SettingsAuth.svelte';
  import SettingsApiTokens from '../components/settings/SettingsApiTokens.svelte';
  import SettingsWebhooks from '../components/settings/SettingsWebhooks.svelte';
  import SettingsDiagnostics from '../components/settings/SettingsDiagnostics.svelte';
  // Profile is a route in its own right, but the desktop welcome hero
  // embeds it inline so users can edit their info without navigating
  // away from Settings. The Profile route detects the /settings prefix
  // and strips its own header when embedded (see Profile.svelte).
  import Profile from './Profile.svelte';
  import Sheet from '../components/ui/Sheet.svelte';
  import { portal } from '../lib/portal.js';
  import { foldText } from '../lib/search-text.js';
  import { SETTING_LABELS } from '../lib/setting-labels.js';

  import {
    isNative, getNativeMode, setNativeMode, getServerUrl, setServerUrl,
    getAuthToken, setAuthToken, resolveAssetUrl, explainConnectError,
  } from '../lib/platform.js';
  import {
    serverReady, checkPagesCanRead, discoverSignIn, passwordSignIn, accountFor, ssoSignInUrl, providerLogo, createSignInOptions,
    rememberSsoConnect, forgetSsoConnect, ssoConnectResult, createConnectHint, leaveServer,
  } from '../lib/server-signin.js';
  import { serverAddressCheck, confirmPlainHttp } from '../lib/plain-http.js';
  import { classifyServerAddress } from '../lib/local-address.js';
  import { askPlainHttp } from '../stores/plainHttp.js';
  import TwoStepChallenge from '../components/two-step/TwoStepChallenge.svelte';

  // ── Server Connection (native only) ─────────────────────────────────────
  let serverUrlInput = getServerUrl() || '';
  let serverUsername = '';
  let serverPassword = '';
  let serverShowPw = false;
  let serverConnecting = false;
  let serverMode = getNativeMode(); // 'local' | 'server'
  // On plain http:// (from TraceApps/nutritrace#194): shown under the server's address.
  const _plainHttp = classifyServerAddress(getServerUrl() || '') === 'local';
  // The server's sign-in options, read as soon as its address is in
  // (TraceApps/notetrace#36): SSO buttons, and the password fields only when
  // it takes one. Typing clears them; a half-typed host isn't an error.
  //   signinState: '' (no address yet) | 'checking' | 'ok' | 'failed'
  // Nothing is sent to a plain-http address before its warning: while
  // typing it isn't looked up.
  const _lookupAllowed = (url) => !isNative || ['https', 'confirmed'].includes(serverAddressCheck(url));
  // The app's pages must read the server too (#48): a proxy that strips
  // CORS is said with the options, before anyone signs in.
  async function _discover(url) {
    if (!_lookupAllowed(url)) throw new Error('not asked yet');
    const found = await discoverSignIn(url);
    await checkPagesCanRead(url);
    return found;
  }
  const signinOptions = createSignInOptions({ discover: _discover });
  onDestroy(() => signinOptions.stop());
  let signinProviders = [], signinPasswordEnabled = true, signinState = '', signinError = '', signinFor = '';
  $: ({ state: signinState, providers: signinProviders, passwordLoginEnabled: signinPasswordEnabled, error: signinError, url: signinFor } = $signinOptions);
  // SSO: lets Log Out end the IdP session too, kept only once connected.
  const connectHint = createConnectHint();
  // True when running as a standalone phone app (hide multi-user / server
  // features). Reactive on serverMode so the UI updates instantly when the
  // user disconnects, without waiting for the post-disconnect reload.
  $: localOnly = isNative && (serverMode !== 'server' || !getServerUrl());

  // ── Sync state + manual trigger ────────────────────────────────────────
  let lastSyncAt = null;
  let _nowTick = Date.now(); // re-render the "X ago" label every 30s
  let _syncing = false;

  onMount(() => {
    refreshSyncStatus();
    const t = setInterval(() => { _nowTick = Date.now(); }, 30000);
    window.addEventListener('lt:sync-complete', refreshSyncStatus);
    return () => {
      clearInterval(t);
      window.removeEventListener('lt:sync-complete', refreshSyncStatus);
    };
  });

  async function refreshSyncStatus() {
    if (!isNative || serverMode !== 'server') return;
    try {
      const { getSyncStatus } = await import('../lib/sync.js');
      const s = await getSyncStatus();
      lastSyncAt = s?.lastPullAt || null;
    } catch {}
  }

  async function manualSync() {
    if (_syncing) return;
    _syncing = true;
    try {
      const { runSync } = await import('../lib/sync.js');
      await runSync();
      await refreshSyncStatus();
      showSuccess($_('settings_main.toast.synced'));
    } catch (e) {
      showError(e.message || $_('settings_main.toast.sync_failed'));
    } finally {
      _syncing = false;
    }
  }

  function _fmtTimeAgo(iso) {
    if (!iso) return $_('settings_main.time.never');
    const ms = _nowTick - new Date(iso).getTime();
    if (ms < 0) return $_('settings_main.time.just_now');
    const s = Math.floor(ms / 1000);
    if (s < 10)  return $_('settings_main.time.just_now');
    if (s < 60)  return $_('settings_main.time.sec_ago', { values: { n: s } });
    const m = Math.floor(s / 60);
    if (m < 60)  return $_('settings_main.time.min_ago', { values: { n: m } });
    const h = Math.floor(m / 60);
    if (h < 24)  return $_('settings_main.time.hr_ago', { values: { n: h } });
    const d = Math.floor(h / 24);
    return $_('settings_main.time.day_ago', { values: { n: d } });
  }

  // ── Server connect / merge flow ────────────────────────────────────────
  let mergeStep = null;  // null | 'ask-settings' | 'syncing' | 'summary'
  let mergeProgress = '';
  let mergeProgressPct = 0;
  let mergeStage = '';
  let _pendingServerUrl = '';
  let _pendingUserId = null;
  let _connectMode = null;  // 'upload' | 'download' | 'merge' | null (no local data)
  let localCounts = null;   // counts from migrate.countLocalData()
  let migrationSummary = null;

  const _serverUrlTyped = () => serverUrlInput.trim().replace(/\/$/, '');
  // A sign-in proxy's web page is said as such (lib/server-signin.js).
  const _connectError = (e, url) => (e?.webPage || e?.cors ? e.message : explainConnectError(e, url, $_));

  // The server is there and is LiftTrace, and the app's pages can read it:
  // a proxy that strips CORS is said before Connect signs in (#48).
  async function _serverReady(url) {
    await serverReady(url);
    await checkPagesCanRead(url);
  }

  // Plain http:// (from TraceApps/nutritrace#194): refused unless the server
  // is on your own network, and then only after the warning. Nothing is sent
  // before this.
  async function _plainHttpOk(url) {
    if (!isNative) return true;
    const plain = serverAddressCheck(url);
    if (plain === 'invalid') { showError($_('plain_http.invalid_address')); return false; }
    if (plain === 'refuse') { await askPlainHttp(url, { kind: 'refuse' }); return false; }
    if (plain === 'ask') {
      if (!(await _askOnce(url))) return false;
      confirmPlainHttp(url);
    }
    return true;
  }

  // Leaving the field asks first, so a tap on Connect right after (the field
  // loses focus to it) waits for that same answer instead of a second sheet.
  let _asking = null;
  function _askOnce(url) {
    if (_asking?.url !== url) {
      const pending = { url, answer: askPlainHttp(url) };
      _asking = pending;
      pending.answer.finally(() => { if (_asking === pending) _asking = null; });
    }
    return _asking.answer;
  }

  // Leaving the address field: a local plain-http address is asked about
  // first (its warning), then its sign-in options are read.
  async function addressLeft() {
    const url = _serverUrlTyped();
    if (isNative && serverAddressCheck(url) === 'ask') {
      if (!(await _askOnce(url))) return;
      confirmPlainHttp(url);
    }
    if (!_lookupAllowed(url)) return; // a refused or half-typed address: Connect says why
    signinOptions.left(serverUrlInput);
  }

  // Two-step sign-in's second step (nutritrace#222): { kind, pendingToken, url } while open.
  let twoStepChallengeOpen = null;
  async function twoStepDone(e) {
    const { url } = twoStepChallengeOpen;
    const loginData = e.detail || {};
    twoStepChallengeOpen = null;
    serverConnecting = true;
    try {
      connectHint.password();
      forgetSsoConnect();
      await _afterSignIn(url, { token: loginData.token, user: loginData.user });
    } catch (err) {
      showError(_connectError(err, url));
    } finally {
      serverConnecting = false;
    }
  }
  function twoStepRestart(e) {
    twoStepChallengeOpen = null;
    serverPassword = '';
    if (e.detail?.message) showError(e.detail.message);
  }

  // Server Connection is on the phone only, so the server is asked natively
  // (CapacitorHttp: no CORS).
  async function connectServer() {
    if (!serverUrlInput.trim()) { showError($_('settings_main.toast.server_url_required')); return; }
    if (!serverUsername.trim() || !serverPassword.trim()) { showError($_('settings_main.toast.credentials_required')); return; }
    if (serverConnecting) return;
    const url = _serverUrlTyped();
    if (!(await _plainHttpOk(url))) return;
    serverConnecting = true;
    try {
      await _serverReady(url);
      const loginData = await passwordSignIn(url, serverUsername.trim(), serverPassword);
      connectHint.password();
      forgetSsoConnect(); // an SSO sign-in left open in the browser is over
      await _afterSignIn(url, loginData);
    } catch (e) {
      // Two-step sign-in (nutritrace#222): the code, or its setup, comes next.
      if (e?.twoStep) { twoStepChallengeOpen = { ...e.twoStep, url }; return; }
      showError(_connectError(e, url));
    } finally {
      serverConnecting = false;
    }
  }

  // Signed in, by password or SSO: the phone's data and the merge choice,
  // then the switch to the server.
  async function _afterSignIn(url, loginData) {
    _pendingServerUrl = url;
    if (loginData.token) setAuthToken(loginData.token);
    if (loginData.user?.id) localStorage.setItem('wl:userId', String(loginData.user.id));
    _pendingUserId = loginData.user?.id ?? null;
    _connectMode = null;

    // Count local data so the merge dialog can show what's about to move
    const { countLocalData } = await import('../lib/migrate.js');
    localCounts = await countLocalData({ serverUrl: url, userId: _pendingUserId });

    if (localCounts.total > 0) {
      mergeStep = 'ask-settings';
    } else {
      _finalizeConnect();
    }
  }

  // SSO: the sign-in page opens in the browser; the deep link brings the
  // token back here (App.svelte, lib/server-signin.js), and the phone's
  // workouts move over as they do after a password sign-in.
  async function connectServerSso(provider) {
    // One sign-in at a time: a second tap would open another browser and
    // replace the code's secret, so the first one's hand-off would fail.
    if (serverConnecting) return;
    const url = signinFor;
    if (!(await _plainHttpOk(url))) return;
    serverConnecting = true;
    try {
      await _serverReady(url);
      rememberSsoConnect(url);
      const { Browser } = await import('@capacitor/browser');
      await Browser.open({ url: await ssoSignInUrl(url, provider.id), presentationStyle: 'popover' });
    } catch (e) {
      forgetSsoConnect();
      showError(e?.webPage || e?.cors ? e.message : $_('native_setup.toast.cant_open_oidc'));
    } finally {
      serverConnecting = false;
    }
  }

  async function _finishSso({ url, token, idTokenHint, providerId }) {
    serverConnecting = true;
    try {
      const user = await accountFor(url, token);
      connectHint.sso({ providerId, idTokenHint });
      await _afterSignIn(url, { token, user });
    } catch (e) {
      showError(_connectError(e, url));
    } finally {
      serverConnecting = false;
    }
  }
  onDestroy(ssoConnectResult.subscribe((r) => {
    if (!r) return;
    ssoConnectResult.set(null);
    _finishSso(r);
  }));

  async function _mergeAndConnect(mode) {
    // Download replaces the phone's data. Changes from an earlier
    // connection that never went up are part of it: asked about, never
    // dropped without a word (lib/local-account.js).
    if (mode === 'download') {
      const { settleQueuedChanges } = await import('../lib/local-account.js');
      if (!(await settleQueuedChanges('download', { send: false }))) return;
    }
    _connectMode = mode;
    mergeStep = 'syncing';
    mergeProgress = '';
    mergeProgressPct = 0;
    mergeStage = '';
    migrationSummary = null;

    try {
      if (mode === 'upload' || mode === 'merge') {
        // Switch into server mode before uploading so apiFetch routes the
        // writes to the remote instead of intercepting them as local SQLite.
        setServerUrl(_pendingServerUrl);
        setNativeMode('server');

        const { uploadLocalToServer } = await import('../lib/migrate.js');
        const stageLabels = {
          settings:        $_('settings_main.merge.stage.settings'),
          workouts:        $_('settings_main.merge.stage.workouts'),
          bodyStats:       $_('settings_main.merge.stage.body_stats'),
          programs:        $_('settings_main.merge.stage.programs'),
          templates:       $_('settings_main.merge.stage.templates'),
          customExercises: $_('settings_main.merge.stage.custom_exercises'),
          excusedDays:     $_('settings_main.merge.stage.excused_days'),
        };
        migrationSummary = await uploadLocalToServer({
          userId: _pendingUserId,
          onProgress: (stage, current, total) => {
            mergeStage = stageLabels[stage] || stage;
            mergeProgress = $_('settings_main.merge.uploading', { values: { stage: mergeStage, current: current + 1, total } });
            mergeProgressPct = total > 0 ? Math.round(((current + 1) / total) * 100) : 0;
          },
        });
      }

      // mode === 'download' or 'merge': server data is pulled on reload via
      // runSync(). mode === 'upload': server settings stay, local data
      // pushed up.

      if (migrationSummary && (migrationSummary.errors.length > 0 || migrationSummary.totalSuccess > 0)) {
        mergeStep = 'summary';
      } else {
        _finalizeConnect();
      }
    } catch (e) {
      mergeStep = null;
      showError($_('settings_main.toast.sync_failed_prefix', { values: { error: e.message || $_('settings_main.toast.unknown_error') } }));
    }
  }

  async function _finalizeConnect() {
    // The phone's data is this account's from now on, as chosen above:
    // Download empties it so it fills from the server (the setup screen's
    // Replace with Server does the same); otherwise it's kept and goes up.
    // Signing in after the reload then neither asks nor clears.
    if (_pendingUserId != null) {
      try {
        const { claimForServer } = await import('../lib/local-account.js');
        await claimForServer(_pendingServerUrl, _pendingUserId, { clear: _connectMode === 'download' });
      } catch (e) {
        showError(e?.message || String(e));
        return;
      }
    }
    // Signed in by SSO: Log Out can end the IdP session too (as App.svelte
    // keeps it for a sign-in from the setup screen). By password: none, so
    // one from an earlier SSO never goes to this server.
    connectHint.connected();
    setServerUrl(_pendingServerUrl);
    setNativeMode('server');
    serverMode = 'server';
    mergeStep = null;
    showSuccess($_('settings_main.toast.connected'));
    setTimeout(() => window.location.reload(), 600);
  }

  function cancelMerge() {
    connectHint.cancelled();
    mergeStep = null;
    _pendingServerUrl = '';
    localCounts = null;
    migrationSummary = null;
  }

  // Disconnect is making the account's rows the phone's own (shown on the
  // button; the app doesn't sync meanwhile).
  let disconnecting = false;
  async function disconnectServer() {
    if (disconnecting) return;
    // Changes still queued for this server go up first; any that can't are
    // asked about. Left queued, they'd go up later under whichever account
    // the phone connects to next.
    // The phone's data is its own now, and goes to whichever account it's
    // connected to next (lib/server-signin.js leaveServer, #48).
    try {
      if (!(await leaveServer({ leaving: () => { disconnecting = true; } }))) return;
    } catch (e) {
      // Not made the phone's own: still this account's, so stay connected
      // rather than leave it to be cleared by the next sign-in.
      disconnecting = false;
      showError(e?.message || String(e));
      return;
    }
    connectHint.disconnected(); // this server's SSO session isn't the next one's

    currentUser.set(null);
    userMgmtActive.set(false);

    serverMode = 'local';
    serverUrlInput = '';
    serverUsername = '';
    serverPassword = '';

    showSuccess($_('settings_main.toast.disconnected'));
    setTimeout(() => window.location.reload(), 600);
  }

  async function logoutServer() {
    document.body.style.transition = 'opacity 0.3s';
    document.body.style.opacity = '0';
    try {
      const { logout } = await import('../stores/auth.js');
      await logout();
    } catch {}
    setTimeout(() => window.location.reload(), 300);
  }

  // AI model handling moved into SettingsTrace.svelte

  const ACCENTS = [
    { id: 'orange', label: 'Iron',    color: '#FF7433' },
    { id: 'mint',   label: 'Mint',    color: '#4FFFB0' },
    { id: 'blue',   label: 'Blue',    color: '#4FC3F7' },
    { id: 'red',    label: 'Red',     color: '#FF7070' },
    { id: 'purple', label: 'Purple',  color: '#CE93D8' },
    { id: 'teal',   label: 'Teal',    color: '#4DD0E1' },
    { id: 'yellow', label: 'Gold',    color: '#FFF176' },
    { id: 'indigo', label: 'Indigo',  color: '#9FA8DA' },
    { id: 'pink',   label: 'Pink',    color: '#F48FB1' },
    { id: 'rose',   label: 'Rose',    color: '#FF80AB' },
    { id: 'cyan',   label: 'Cyan',    color: '#80DEEA' },
    { id: 'lime',   label: 'Lime',    color: '#C5E1A5' },
  ];

  const START_PAGES = [
    { value: '/',           label: 'Diary'      },
    { value: '/exercises',  label: 'Exercises'  },
    { value: '/programs',   label: 'Programs'   },
    { value: '/statistics', label: 'Statistics' },
    { value: '/settings',   label: 'Settings'   },
  ];

  // ── Custom accent color (HSL/RGB/Hex picker — matches NutriTrace) ────────
  $: isCustomHex = /^#[0-9a-fA-F]{6}$/.test($accentColor);
  let customColorHex = isCustomHex ? $accentColor : '#FF7433';
  let customHexInput = customColorHex;
  let showColorSheet = false;
  let cpHue = 20, cpSat = 100, cpLgt = 60;
  let cpR = 255, cpG = 116, cpB = 51;

  function _hslToHex(h, s, l) {
    s /= 100; l /= 100;
    const a = s * Math.min(l, 1 - l);
    const f = n => {
      const k = (n + h / 30) % 12;
      const c = l - a * Math.max(Math.min(k - 3, 9 - k, 1), -1);
      return Math.round(255 * c).toString(16).padStart(2, '0');
    };
    return '#' + f(0) + f(8) + f(4);
  }
  function _hexToHsl(hex) {
    const r = parseInt(hex.slice(1,3),16)/255;
    const g = parseInt(hex.slice(3,5),16)/255;
    const b = parseInt(hex.slice(5,7),16)/255;
    const max = Math.max(r,g,b), min = Math.min(r,g,b);
    let h = 0, s = 0, l = (max+min)/2;
    if (max !== min) {
      const d = max - min;
      s = l > 0.5 ? d/(2-max-min) : d/(max+min);
      switch(max) {
        case r: h = ((g-b)/d + (g<b?6:0))/6; break;
        case g: h = ((b-r)/d + 2)/6; break;
        case b: h = ((r-g)/d + 4)/6; break;
      }
    }
    return [Math.round(h*360), Math.round(s*100), Math.round(l*100)];
  }
  function _syncRgbFromHex(hex) {
    cpR = parseInt(hex.slice(1,3),16);
    cpG = parseInt(hex.slice(3,5),16);
    cpB = parseInt(hex.slice(5,7),16);
  }
  function openColorSheet() {
    const cur = isCustomHex ? $accentColor : '#FF7433';
    customColorHex = cur;
    customHexInput = cur;
    [cpHue, cpSat, cpLgt] = _hexToHsl(cur);
    _syncRgbFromHex(cur);
    showColorSheet = true;
  }
  function cpUpdateFromSliders() {
    customColorHex = _hslToHex(cpHue, cpSat, cpLgt);
    customHexInput = customColorHex;
    _syncRgbFromHex(customColorHex);
    applyAccentColor(customColorHex);
  }
  function cpUpdateFromHex() {
    if (/^#[0-9a-fA-F]{6}$/.test(customHexInput)) {
      customColorHex = customHexInput;
      [cpHue, cpSat, cpLgt] = _hexToHsl(customHexInput);
      _syncRgbFromHex(customHexInput);
      applyAccentColor(customHexInput);
    }
  }
  function cpUpdateFromRgb() {
    const r = Math.min(255, Math.max(0, cpR || 0));
    const g = Math.min(255, Math.max(0, cpG || 0));
    const b = Math.min(255, Math.max(0, cpB || 0));
    cpR = r; cpG = g; cpB = b;
    const hex = '#' + r.toString(16).padStart(2,'0') + g.toString(16).padStart(2,'0') + b.toString(16).padStart(2,'0');
    customColorHex = hex;
    customHexInput = hex;
    [cpHue, cpSat, cpLgt] = _hexToHsl(hex);
    applyAccentColor(hex);
  }
  function applyCustomColor() {
    if (/^#[0-9a-fA-F]{6}$/.test(customHexInput)) {
      applyAccentColor(customHexInput);
    }
    showColorSheet = false;
  }

  // ── Search ───────────────────────────────────────────────────────────────
  let settingsSearch = '';
  $: settingsQuery = foldText(settingsSearch).trim();

  const SECTION_KEYWORDS = {
    profile:        ['profile','my profile','account','user','name','nickname','birthday','dob','date of birth','gender','sex','male','female','height','cm','centimetres','feet','foot','inches','weight','lbs','kg','body','about you','sign out','logout','log out','password','change password','email','two-step sign-in','two-step','two step','2fa','mfa','two-factor','two factor','totp','authenticator','authenticator app','one-time code','recovery code','recovery codes','sign out everywhere','sign out all devices','sign out other devices','other devices','sessions','stolen session'],
    appearance:     ['appearance','theme','dark','light','accent','colour','color','custom','navigation','sidebar','persistent','start page','banner','animation','animations','motion','reduce','force mobile','mobile layout','mobile view','phone layout','narrow layout','desktop'],
    workout:        ['workout','finish','finish workout','auto finish','last set','weekly','goal','goals','celebration','celebrations','screen','keep awake','keep-awake','wake lock','rest','timer','rest timer','countdown','duration','alert','vibrate','tone','sound','do not disturb','dnd','alarm','alarm volume','silent mode','calorie','calories','kcal','burn','burned','estimate','cardio','cardio minutes','weekly cardio','track cardio','enable cardio','bike','run','row','treadmill','video','videos','clip','clips','set video','film','filming','footage','form check','technique','storage','disk','space','delete clips'],
    units:          ['language','languages','units','measurement','measurement system','format','date','time','12h','24h','locale','region','regional','weight unit','height unit','lbs','kg','cm','ft','imperial','metric'],
    statistics:     ['statistics','stats','chart','bar','line','average','trend','y-axis','zero','calorie','calories','kcal'],
    trace:          ['trace','ai','assistant','test connection','connection','failed to fetch','cors','v1','without','chat','provider','model','custom model','model id','claude','openai','gemini','sonnet','opus','haiku','fable','gpt','gpt-6','luna','sol','terra','gemini 3','flash','flash lite','pro preview','ollama','lm studio','deepseek','groq','localai','vllm','llama.cpp','mistral','base url','oai-compat','openai compatible','api key','rapidapi','artificial intelligence','bot','voice','hold to record','smart log','smart add','microphone','speech','attach','image','voice language','voice input','language','environment','env','locked'],
    radio:          ['radio','music','player','subsonic','navidrome','jellyfin','streaming','audio','playlist'],
    federation:     ['federation','nutritrace','nt','sync','integration','calorie sync','log workouts','log calories','api','api token','access token','instance','wearable','double count'],
    catalog:        ['catalog','catalogue','exercise','exercises','source','sources','wger','free','db','exercisedb','rapidapi','import','sync','library','custom','custom exercise','custom exercises','my exercises','create exercise','offline','offline exercise library','image cache'],
    data:           ['data','export','import','backup','reset','json','defaults','local backup','full backup','restore','restore from file','new phone','schedule'],
    workoutImport:  ['import','workout','strong','hevy','fitnotes','jefit','garmin','fit','fit file','garmin connect','watch','strength training','migration','csv'],
    notifications:  ['notifications','reminders','workout reminder','rest day','rest timer','rest complete','streak','push','gotify','ntfy','apprise','celebration','pr','weekly summary','alert','permission','channel','sound','vibrate','vibration','battery','low battery','android','coaching','coach','client','request','coaching request','recommendation','new recommendation','prescription','answer','client answer','accepted','declined','left','message','messages','new message','conversation','chat','email me too','coaching email'],
    email:          ['email','smtp','mail','host','port','tls','password reset','invite','test','test email','send test','recipient','change password','stored password'],
    users:          ['users','user management','accounts','login','admin','defaults','defaults for everyone','default language','date format','time format','new accounts','regional defaults','everyone','trainer','member','client','clients','coach','coaching','request','coaching request','pairing','pairings','end coaching','register','invite','session','my profile','account','biometric','fingerprint','face','two-step sign-in','require two-step','require for everyone','reset two-step','2fa','mfa','two-factor','authenticator'],
    authentication: ['authentication','auth','sso','single sign-on','single sign on','oidc','openid','authentik','keycloak','authelia','pocket id','auth0','google','password login','admin group','provider','client id','client secret','discovery','discovery url','redirect uri','callback','env lock'],
    apiTokens:      ['api','api tokens','token','tokens','personal access token','pat','mcp','model context protocol','bearer','integration','integrations','external','third-party','third party','claude desktop','agent','scope','scopes','revoke','token expiry','expires','expiry'],
    webhooks:       ['webhook','webhooks','outgoing webhook','automation','automations','home assistant','n8n','integration','integrations','event','events','signature','hmac','secret','payload','pr','personal record','workout completed','program advanced','test webhook'],
    serverConnection: ['server','connection','sync','cloud','local','remote','connect','disconnect','url','http','https','plain http','not encrypted','unencrypted','encryption','last sync','log out','logout','sign out','sign in','sso','single sign-on','oidc','proxy'],
    updates:        ['updates','update','upgrade','version','new version','changelog','release','releases','apk','install','download','check for updates','auto-check','channel','stable','dev','dev-latest','beta','github','server update','docker','compose','docker-compose','check frequency','check interval','how often','hourly','daily','manual','manual only','cadence','banner','notification'],
    helpImprove:    ['diagnostics','logs','log','verbose','debug','bug','troubleshoot','report','clipboard'],
    support:        ['support','donate','donation','sponsor','github sponsors','ko-fi','kofi','tip','star','report a bug','bug','translate','weblate','help'],
    about:          ['about','version','lifttrace','license','sister','nutritrace'],
  };

  // Search match: a settings sub-component declares its keyword bucket either
  // as a known SECTION_KEYWORDS key (e.g. 'workout') OR as a space-separated
  // inline string of fallback terms ('mode app server'). The inline form is
  // what older call sites pass; we treat each whitespace-separated token as
  // its own alternative keyword so they actually match search.
  // ── Drill-in navigation ────────────────────────────────────────────────
  // svelte-spa-router passes route params via a `params` prop. When URL is
  // /settings/<slug>, currentSection = <slug> and we render only that
  // section under a back-arrow header ("sub-page view"). On /settings
  // alone (index view) we render the list of section rows.
  export let params = {};
  $: currentSection = params?.section || null;

  // ── Scroll position between the index and a section (NutriTrace #227) ─
  // The document is the page's scroller here (not an inner .page-transition
  // like NT/CT) and moving between /settings and /settings/<slug> doesn't
  // reset it, so a section opened wherever the index was scrolled to: pick
  // a category from the bottom of the list and it opened at its bottom. A
  // section now opens at its top, and going back to the index returns to
  // where you were on it.
  //
  // The router remounts this component between the two routes, so what
  // has to survive that lives in _scrollMemo (module scope). .page-transition
  // remounts only when the first path segment changes, so the same element
  // as last time means we came here from elsewhere in Settings. Moving
  // between sections keeps the instance and goes through _onSectionChange.
  // Both run before the search deep-link scroll, which waits a tick plus
  // 60ms, so a ?q= landing still scrolls to its match.
  const _pageEl = () => (typeof document !== 'undefined' ? document.querySelector('.page-transition') : null);
  const _docScroller = () => (typeof document !== 'undefined' ? (document.scrollingElement || document.documentElement) : null);
  function _placeScroll(section) {
    const s = _docScroller();
    // 'instant': a smooth scroll would glide there, and the positions it
    // passes through would be recorded as the index's place.
    if (s) s.scrollTo({ top: section ? 0 : _scrollMemo.indexTop, behavior: 'instant' });
  }
  let _scrollReady = false;
  let _shownSection;
  // #/settings or #/settings?q=..., not #/settings/<slug>.
  const _onIndexUrl = () => typeof location !== 'undefined' && /^#\/settings\/?(\?|$)/.test(location.hash);
  // The index's position is recorded as it scrolls: by the time this
  // component is torn down its content is already gone and the page has
  // snapped back, so it can't be read on the way out. Only while the URL
  // is the index itself: once a section is on its way in, the scroll events
  // of the swap (the page shortening, the jump to the top) aren't the
  // index's place.
  function _recordIndexScroll() {
    if (_onIndexUrl()) _scrollMemo.indexTop = _docScroller()?.scrollTop || 0;
  }
  onMount(() => {
    const page = _pageEl();
    // A different page element: Settings was opened fresh from elsewhere.
    if (page && page === _scrollMemo.page) {
      _placeScroll(currentSection);
      if (_railEl) _railEl.scrollTop = _scrollMemo.railTop;
    } else {
      _scrollMemo.indexTop = 0;
      _scrollMemo.railTop = 0;
    }
    _scrollMemo.page = page;
    window.addEventListener('scroll', _recordIndexScroll, { passive: true });
    _shownSection = currentSection;
    _scrollReady = true;
  });
  onDestroy(() => { if (typeof window !== 'undefined') window.removeEventListener('scroll', _recordIndexScroll); });
  $: if (_scrollReady) _onSectionChange(currentSection);
  async function _onSectionChange(section) {
    if (section === _shownSection) return;
    if (!_shownSection) _scrollMemo.indexTop = _docScroller()?.scrollTop || 0;
    _shownSection = section;
    await tick();
    _placeScroll(section);
  }

  const SECTION_META = {
    profile:          { titleKey: 'profile.title',                      icon: 'person' },
    appearance:       { titleKey: 'settings.appearance.section',        icon: 'contrast' },
    units:            { titleKey: 'settings.units.section',             icon: 'language' },
    workout:          { titleKey: 'settings.workout.section',           icon: 'fitness_center' },
    statistics:       { titleKey: 'settings.statistics.section',        icon: 'bar_chart' },
    catalog:          { titleKey: 'settings.catalog.section',           icon: 'library_books' },
    trace:            { titleKey: 'settings.trace.section',             icon: 'smart_toy' },
    radio:            { titleKey: 'settings.radio.section',             icon: 'radio' },
    federation:       { titleKey: 'settings.federation.section',        icon: 'link' },
    serverConnection: { titleKey: 'settings.server.section',            icon: 'cloud' },
    notifications:    { titleKey: 'settings.notifications.section',     icon: 'notifications' },
    data:             { titleKey: 'settings.backup.section',            icon: 'archive' },
    workoutImport:    { titleKey: 'settings.workout_import.section',    icon: 'upload' },
    updates:          { titleKey: 'settings.updates.section',           icon: 'system_update' },
    helpImprove:      { titleKey: 'settings.diagnostics.section',       icon: 'troubleshoot' },
    users:            { titleKey: 'settings.users.section',             icon: 'group' },
    authentication:   { titleKey: 'settings.authentication.section',    icon: 'shield_person' },
    apiTokens:        { titleKey: 'settings.api_tokens.section',        icon: 'key' },
    webhooks:         { titleKey: 'settings.webhooks.section',          icon: 'webhook' },
    email:            { titleKey: 'settings.email.section',             icon: 'mail' },
    support:          { titleKey: 'settings.support.section',           icon: 'volunteer_activism' },
    about:            { titleKey: 'settings.about.section',             icon: 'info' },
  };

  // Reactive predicates. On sub-page (currentSection truthy) hide every
  // other section via visible=false, force-open the current one via
  // expanded=true. On index keep the classic keyword filter.
  $: sectionVisible = (query, keyOrInline) => {
    if (HIDDEN_SETTINGS.has(keyOrInline)) return false;
    if (currentSection) return keyOrInline === currentSection;
    if (!query) return true;
    if (SECTION_KEYWORDS[keyOrInline]) {
      // The words on screen, in the app's language, then the English extras.
      return [SECTION_META[keyOrInline]?.titleKey, ...(SETTING_LABELS[keyOrInline] || [])]
        .some(key => key && foldText($_(key)).includes(query))
        || SECTION_KEYWORDS[keyOrInline].some(kw => kw.includes(query));
    }
    return String(keyOrInline || '').toLowerCase().split(/\s+/).filter(Boolean)
      .some(kw => kw.includes(query));
  };

  // Reverse the peel-in animation on tap: swap the back button + title
  // into their -out classes so the reversed CSS keyframe plays, then
  // navigate after the animation completes.
  let _leaving = false;
  async function backToIndex() {
    if (_leaving) return;
    _leaving = true;
    await new Promise(r => setTimeout(r, 240));
    push('/settings');
  }

  // Deep-link ?q= scroll: on sub-page mount, scan DOM for the search
  // query and scroll+highlight the first matching setting.
  $: _urlQuery = $querystring ? new URLSearchParams($querystring).get('q') : null;
  let _lastDeepLinkKey = null;
  $: {
    const key = `${currentSection || ''}|${_urlQuery || ''}`;
    if (currentSection && _urlQuery && key !== _lastDeepLinkKey) {
      _lastDeepLinkKey = key;
      _scheduleDeepLinkScroll(_urlQuery);
    }
  }
  async function _scheduleDeepLinkScroll(q) {
    await tick();
    await new Promise(r => setTimeout(r, 60));
    const q_norm = foldText(q).trim();
    if (!q_norm) return;
    const scope = document.querySelector('.subpage-view');
    if (!scope) return;
    const candidates = scope.querySelectorAll('.setting-label, .setting-desc, .sub-label, .setting-row');
    let hit = null;
    for (const el of candidates) {
      if (foldText(el.textContent).includes(q_norm)) { hit = el; break; }
    }
    if (!hit) return;
    const row = hit.closest('.setting-row') || hit;
    row.scrollIntoView({ behavior: 'smooth', block: 'center' });
    row.classList.add('deep-link-highlight');
    setTimeout(() => row.classList.remove('deep-link-highlight'), 2200);
  }

  // ── Collapsible sections ─────────────────────────────────────────────────
  let openSections = {
    serverConnection: false,
    profile: false,
    appearance: false,
    workout: false,
    units: false,
    statistics: false,
    trace: false,
    radio: false,
    federation: false,
    catalog: false,
    data: false,
    workoutImport: false,
    notifications: false,
    email: false,
    users: false,
    authentication: false,
    apiTokens: false,
    webhooks: false,
    updates: false,
    helpImprove: false,
    support: false,
    about: false,
  };
  // Drill-in navigation replaces the old accordion toggle. On the index
  // (/settings) tapping a section-toggle button routes to the section's
  // sub-page. On a sub-page tapping the same section behaves as "back to
  // index". Forwards active search query as ?q= so the sub-page can
  // auto-scroll to the matching setting on land.
  function toggleSection(key) {
    if (currentSection === key) push('/settings');
    else {
      const q = settingsQuery ? `?q=${encodeURIComponent(settingsQuery)}` : '';
      push(`/settings/${key}${q}`);
    }
  }
  // Reactive expanded map: on sub-page force-open the current section,
  // on index keep everything collapsed (drill-in replaces accordion,
  // bodies are one nav-click away).
  $: expanded = Object.fromEntries(
    Object.keys(openSections).map(k => [k, currentSection === k])
  );

  // Exercise catalog state moved into SettingsCatalog.svelte

  // Backup / restore / danger-zone moved into SettingsBackup.svelte

  // SMTP config moved into SettingsEmail.svelte

  // User management + enable flow moved into SettingsUserManagement.svelte
  // Exercise import + Catalog state moved into SettingsCatalog.svelte
  // AI key + Radio config moved into SettingsTrace.svelte / SettingsRadio.svelte
  // Push test moved into SettingsNotifications.svelte
  // Reset to defaults + clear-data + delete-account moved into SettingsBackup.svelte

  // Sign-out is handled in the sidebar footer. See Sidebar.svelte.

  // Desktop-only rail: friendly placeholder when the current search query
  // matches nothing. Mobile drops back to the "no settings match" empty
  // state below the section stack; the rail rendering is desktop-only.
  $: _railNoMatches = !!settingsQuery && Object.keys(SECTION_META).every(k => !sectionVisible(settingsQuery, k));

  // Desktop welcome-hero: profile card is expandable inline instead of
  // routing away (matches NT). Chevron rotates + body slides in/out.
  // Default expanded so the pane is immediately useful. Mobile keeps
  // routing to /profile via the mobile profile-hero button — no rail
  // context to preserve there.
  let _profileHeroExpanded = true;
  function _toggleProfileHero() {
    _profileHeroExpanded = !_profileHeroExpanded;
  }
  // Auto-expand ONLY on the transition into /settings/profile from
  // another section (rail-tap flow) so "Profile from rail" and
  // "Profile as landing" look the same. Tracked via a watch flag —
  // a plain `$: if (currentSection === 'profile') expanded = true`
  // would re-force expanded on every Svelte tick while currentSection
  // stays 'profile', making the collapse toggle look broken (chevron
  // rotates but body never leaves).
  // Rail active-pill: the moving highlight that slides between rail
  // items on section change. Absolutely positioned inside the rail;
  // we measure the active button's offsetTop/offsetHeight and drive
  // CSS transform + height. First measurement is applied without a
  // transition (via _pillReady flag) so it doesn't jump from 0 on
  // initial mount.
  let _railEl;
  let _pillY = 0;
  let _pillH = 0;
  let _pillVisible = false;
  let _pillReady = false;
  let _pillRO;
  function _measurePill() {
    if (!_railEl) return;
    const btn = _railEl.querySelector('.rail-btn.active');
    if (!btn) { _pillVisible = false; return; }
    const y = btn.offsetTop;
    const h = btn.offsetHeight;
    if (_pillVisible && y === _pillY && h === _pillH) return;
    _pillY = y;
    _pillH = h;
    _pillVisible = true;
    if (!_pillReady) requestAnimationFrame(() => { _pillReady = true; });
  }
  // Defer one paint frame so any conditional subtrees (the admin
  // {#if $userMgmtActive && $currentUser?.role === 'admin'} block
  // holding Users/Authentication/Email) have committed before we
  // querySelector for .active. Without the rAF, clicking a section
  // inside that block races past the measurement, comes up empty,
  // and hides the pill until an unrelated re-render lands.
  afterUpdate(() => requestAnimationFrame(_measurePill));
  onMount(() => {
    if (typeof ResizeObserver === 'undefined' || !_railEl) return;
    _pillRO = new ResizeObserver(_measurePill);
    _pillRO.observe(_railEl);
  });
  onDestroy(() => { _pillRO?.disconnect(); });

  let _lastProfileNavKey = null;
  $: {
    const key = String(currentSection || '');
    if (key !== _lastProfileNavKey) {
      _lastProfileNavKey = key;
      if (key === 'profile') _profileHeroExpanded = true;
    }
  }

  // Desktop welcome-hero onboarding cards (mirrors NT). Each card is
  // state-gated so it disappears once the underlying thing is set up.
  // Established users see a clean welcome; new users get one-tap
  // nudges toward the high-value setup steps. Order chosen for LT:
  // Server (blocks sync) → Program (drives every workout suggestion)
  // → Trace (the AI coach). Users can also × any card they don't
  // intend to configure — dismissals persist in localStorage as a
  // comma-separated key list.
  //
  // A card's `route` overrides the default "open the matching settings
  // section" behavior. Used for Pick-a-Program, which lives at the
  // Programs library route, not in a Settings sub-page.
  let _onboardingDismissed = new Set();
  try {
    if (typeof localStorage !== 'undefined') {
      const raw = localStorage.getItem('lt:onboardingDismissed') || '';
      _onboardingDismissed = new Set(raw.split(',').filter(Boolean));
    }
  } catch { /* ignore */ }
  function _dismissOnboarding(key) {
    _onboardingDismissed = new Set([..._onboardingDismissed, key]);
    try {
      localStorage.setItem('lt:onboardingDismissed', [..._onboardingDismissed].join(','));
    } catch { /* ignore */ }
  }
  // `$activeProgram` starts null and gets populated async from the API,
  // so the Pick-a-Program card would render for the ~200ms round-trip
  // even on accounts that have a program active — a visible flash on
  // first-load of Settings. Gate the card on `_activeProgramLoaded` so
  // it only appears once we've confirmed the load state.
  let _activeProgramLoaded = false;
  onMount(async () => {
    try { await loadActiveProgram(); } catch {}
    _activeProgramLoaded = true;
  });
  $: _onboardingCards = (() => {
    const cards = [];
    if (isNative && !getServerUrl()) {
      cards.push({ key: 'serverConnection', icon: 'cloud_sync', labelKey: 'settings_main.onboarding.server', descKey: 'settings_main.onboarding.server_desc' });
    }
    if (_activeProgramLoaded && !$activeProgram) {
      cards.push({ key: 'program',   icon: 'fitness_center', labelKey: 'settings_main.onboarding.program', descKey: 'settings_main.onboarding.program_desc', route: '/programs' });
    }
    if (!$aiEnabled) {
      cards.push({ key: 'trace',     icon: 'smart_toy', labelKey: 'settings_main.onboarding.trace', descKey: 'settings_main.onboarding.trace_desc' });
    }
    return cards.filter(c => !_onboardingDismissed.has(c.key));
  })();
  // Half open like a book, the section list fills the panel on the left of the
  // crease and the section itself the panel on the right, with the crease as
  // the divider. The page's own left edge is measured rather than worked out
  // from the sidebar's width, since a pinned sidebar, a rail and an overlay
  // are all different numbers and a centred page would be none of them.
  let paneEl, paneLeft = 0, paneW = 0;
  function measurePane() {
    const box = paneEl?.getBoundingClientRect();
    paneLeft = box?.left ?? 0;
    paneW = box?.width ?? 0;
  }
  onMount(() => {
    measurePane();
    const ro = new ResizeObserver(measurePane);
    if (paneEl) ro.observe(paneEl);
    return () => ro.disconnect();
  });
  // Folding moves the crease without resizing the page.
  $: if ($fold !== undefined && paneEl) measurePane();
  $: foldRailW = $fold?.posture === 'book' && paneW > 0 ? $fold.start - paneLeft : null;
  // Only when both panels are left usable.
  $: railSnap = foldRailW != null && foldRailW >= 200 && paneW - foldRailW >= 320;
  $: hingeW = railSnap ? Math.max(0, $fold.end - $fold.start) : 0;

</script>

<!-- Rail + mobile-index section list. Same list markup rendered in two
     places (aside.settings-nav-rail on desktop ≥1024px, and inline in
     the pane on mobile via CSS). Each button routes to /settings/<key>
     via toggleSection. Sections are laid out to match the group labels
     already used in the pane. -->
{#snippet sectionButtons()}
  <!-- Profile always sits at the top — it's the account-level entry
       and gets a matching hero card in the desktop welcome pane. From
       any deep sub-page users can jump straight here via the rail. -->
  <button class="section-toggle rail-btn" class:hidden={!sectionVisible(settingsQuery, 'profile')} class:active={currentSection === 'profile'} aria-current={currentSection === 'profile' ? 'page' : undefined} on:click={() => toggleSection('profile')}>
    <span class="material-symbols-rounded si">person</span>
    <span>{$_('profile.title')}</span>
    <span class="material-symbols-rounded chevron">chevron_right</span>
  </button>

  <p class="settings-group-label">{$_('settings_main.group_display')}</p>
  <button class="section-toggle rail-btn" class:hidden={!sectionVisible(settingsQuery, 'appearance')} class:active={currentSection === 'appearance'} aria-current={currentSection === 'appearance' ? 'page' : undefined} on:click={() => toggleSection('appearance')}>
    <span class="material-symbols-rounded si">contrast</span>
    <span>{$_('settings.appearance.section')}</span>
    <span class="material-symbols-rounded chevron">chevron_right</span>
  </button>
  <button class="section-toggle rail-btn" class:hidden={!sectionVisible(settingsQuery, 'units')} class:active={currentSection === 'units'} aria-current={currentSection === 'units' ? 'page' : undefined} on:click={() => toggleSection('units')}>
    <span class="material-symbols-rounded si">language</span>
    <span>{$_('settings.units.section')}</span>
    <span class="material-symbols-rounded chevron">chevron_right</span>
  </button>

  <p class="settings-group-label">{$_('settings_main.group_data')}</p>
  <button class="section-toggle rail-btn" class:hidden={!sectionVisible(settingsQuery, 'workout')} class:active={currentSection === 'workout'} aria-current={currentSection === 'workout' ? 'page' : undefined} on:click={() => toggleSection('workout')}>
    <span class="material-symbols-rounded si">fitness_center</span>
    <span>{$_('settings.workout.section')}</span>
    <span class="material-symbols-rounded chevron">chevron_right</span>
  </button>
  <button class="section-toggle rail-btn" class:hidden={!sectionVisible(settingsQuery, 'statistics')} class:active={currentSection === 'statistics'} aria-current={currentSection === 'statistics' ? 'page' : undefined} on:click={() => toggleSection('statistics')}>
    <span class="material-symbols-rounded si">bar_chart</span>
    <span>{$_('settings.statistics.section')}</span>
    <span class="material-symbols-rounded chevron">chevron_right</span>
  </button>
  <button class="section-toggle rail-btn" class:hidden={!sectionVisible(settingsQuery, 'catalog')} class:active={currentSection === 'catalog'} aria-current={currentSection === 'catalog' ? 'page' : undefined} on:click={() => toggleSection('catalog')}>
    <span class="material-symbols-rounded si">library_books</span>
    <span>{$_('settings.catalog.section')}</span>
    <span class="material-symbols-rounded chevron">chevron_right</span>
  </button>
  <button class="section-toggle rail-btn" class:hidden={!sectionVisible(settingsQuery, 'workoutImport')} class:active={currentSection === 'workoutImport'} aria-current={currentSection === 'workoutImport' ? 'page' : undefined} on:click={() => toggleSection('workoutImport')}>
    <span class="material-symbols-rounded si">upload</span>
    <span>{$_('settings.workout_import.section')}</span>
    <span class="material-symbols-rounded chevron">chevron_right</span>
  </button>

  {#if !HIDDEN_SETTINGS.has('trace')}<p class="settings-group-label">{$_('settings_main.group_integrations')}</p>{/if}
  <button class="section-toggle rail-btn" class:hidden={!sectionVisible(settingsQuery, 'trace')} class:active={currentSection === 'trace'} aria-current={currentSection === 'trace' ? 'page' : undefined} on:click={() => toggleSection('trace')}>
    <span class="material-symbols-rounded si">smart_toy</span>
    <span>{$_('settings.trace.section')}</span>
    <span class="material-symbols-rounded chevron">chevron_right</span>
  </button>
  <button class="section-toggle rail-btn" class:hidden={!sectionVisible(settingsQuery, 'radio')} class:active={currentSection === 'radio'} aria-current={currentSection === 'radio' ? 'page' : undefined} on:click={() => toggleSection('radio')}>
    <span class="material-symbols-rounded si">radio</span>
    <span>{$_('settings.radio.section')}</span>
    <span class="material-symbols-rounded chevron">chevron_right</span>
  </button>
  <button class="section-toggle rail-btn" class:hidden={!sectionVisible(settingsQuery, 'federation')} class:active={currentSection === 'federation'} aria-current={currentSection === 'federation' ? 'page' : undefined} on:click={() => toggleSection('federation')}>
    <span class="material-symbols-rounded si">link</span>
    <span>{$_('settings.federation.section')}</span>
    <span class="material-symbols-rounded chevron">chevron_right</span>
  </button>
  <!-- API Tokens (issue #78: MCP server): any signed-in user's own tokens
       (from nutritrace#245). Needs real multi-user mode: a token needs a
       real user_id to own it. See server/routes/api-tokens.js. -->
  {#if !localOnly && $userMgmtActive}
    <button class="section-toggle rail-btn" class:hidden={!sectionVisible(settingsQuery, 'apiTokens')} class:active={currentSection === 'apiTokens'} aria-current={currentSection === 'apiTokens' ? 'page' : undefined} on:click={() => toggleSection('apiTokens')}>
      <span class="material-symbols-rounded si">key</span>
      <span>{$_('settings.api_tokens.section')}</span>
      <span class="material-symbols-rounded chevron">chevron_right</span>
    </button>
  {/if}

  <p class="settings-group-label">{$_('settings_main.group_app')}</p>
  {#if isNative}
    <button class="section-toggle rail-btn" class:hidden={!sectionVisible(settingsQuery, 'serverConnection')} class:active={currentSection === 'serverConnection'} aria-current={currentSection === 'serverConnection' ? 'page' : undefined} on:click={() => toggleSection('serverConnection')}>
      <span class="material-symbols-rounded si">cloud</span>
      <span>{$_('settings.server.section')}</span>
      <span class="material-symbols-rounded chevron">chevron_right</span>
    </button>
  {/if}
  <button class="section-toggle rail-btn" class:hidden={!sectionVisible(settingsQuery, 'notifications')} class:active={currentSection === 'notifications'} aria-current={currentSection === 'notifications' ? 'page' : undefined} on:click={() => toggleSection('notifications')}>
    <span class="material-symbols-rounded si">notifications</span>
    <span>{$_('settings.notifications.section')}</span>
    <span class="material-symbols-rounded chevron">chevron_right</span>
  </button>
  <button class="section-toggle rail-btn" class:hidden={!sectionVisible(settingsQuery, 'data')} class:active={currentSection === 'data'} aria-current={currentSection === 'data' ? 'page' : undefined} on:click={() => toggleSection('data')}>
    <span class="material-symbols-rounded si">archive</span>
    <span>{$_('settings.backup.section')}</span>
    <span class="material-symbols-rounded chevron">chevron_right</span>
  </button>
  <button class="section-toggle rail-btn" class:hidden={!sectionVisible(settingsQuery, 'updates')} class:active={currentSection === 'updates'} aria-current={currentSection === 'updates' ? 'page' : undefined} on:click={() => toggleSection('updates')}>
    <span class="material-symbols-rounded si">system_update</span>
    <span>{$_('settings.updates.section')}</span>
    <span class="material-symbols-rounded chevron">chevron_right</span>
  </button>
  <button class="section-toggle rail-btn" class:hidden={!sectionVisible(settingsQuery, 'helpImprove')} class:active={currentSection === 'helpImprove'} aria-current={currentSection === 'helpImprove' ? 'page' : undefined} on:click={() => toggleSection('helpImprove')}>
    <span class="material-symbols-rounded si">troubleshoot</span>
    <span>{$_('settings.diagnostics.section')}</span>
    <span class="material-symbols-rounded chevron">chevron_right</span>
  </button>

  {#if $userMgmtActive && $currentUser?.role === 'admin'}
    <p class="settings-group-label">{$_('settings_main.group_admin')}</p>
    <button class="section-toggle rail-btn" class:hidden={!sectionVisible(settingsQuery, 'users')} class:active={currentSection === 'users'} aria-current={currentSection === 'users' ? 'page' : undefined} on:click={() => toggleSection('users')}>
      <span class="material-symbols-rounded si">group</span>
      <span>{$_('settings.users.section')}</span>
      <span class="material-symbols-rounded chevron">chevron_right</span>
    </button>
    <button class="section-toggle rail-btn" class:hidden={!sectionVisible(settingsQuery, 'authentication')} class:active={currentSection === 'authentication'} aria-current={currentSection === 'authentication' ? 'page' : undefined} on:click={() => toggleSection('authentication')}>
      <span class="material-symbols-rounded si">shield_person</span>
      <span>{$_('settings.authentication.section')}</span>
      <span class="material-symbols-rounded chevron">chevron_right</span>
    </button>
    <!-- Webhooks (issue #79). Real multi-user mode plus admin: a
         webhook needs a real user_id to own it. See server/routes/webhooks.js for the
         matching server-side guard. -->
    <button class="section-toggle rail-btn" class:hidden={!sectionVisible(settingsQuery, 'webhooks')} class:active={currentSection === 'webhooks'} aria-current={currentSection === 'webhooks' ? 'page' : undefined} on:click={() => toggleSection('webhooks')}>
      <span class="material-symbols-rounded si">webhook</span>
      <span>{$_('settings.webhooks.section')}</span>
      <span class="material-symbols-rounded chevron">chevron_right</span>
    </button>
    <button class="section-toggle rail-btn" class:hidden={!sectionVisible(settingsQuery, 'email')} class:active={currentSection === 'email'} aria-current={currentSection === 'email' ? 'page' : undefined} on:click={() => toggleSection('email')}>
      <span class="material-symbols-rounded si">mail</span>
      <span>{$_('settings.email.section')}</span>
      <span class="material-symbols-rounded chevron">chevron_right</span>
    </button>
  {/if}

  <!-- Support + About: the app's own group, so they don't read as
       members of the Admin group above them. -->
  <p class="settings-group-label">LiftTrace</p>
  <button class="section-toggle rail-btn" class:hidden={!sectionVisible(settingsQuery, 'support')} class:active={currentSection === 'support'} aria-current={currentSection === 'support' ? 'page' : undefined} on:click={() => toggleSection('support')}>
    <span class="material-symbols-rounded si">volunteer_activism</span>
    <span>{$_('settings.support.section')}</span>
    <span class="material-symbols-rounded chevron">chevron_right</span>
  </button>
  <button class="section-toggle rail-btn" class:hidden={!sectionVisible(settingsQuery, 'about')} class:active={currentSection === 'about'} aria-current={currentSection === 'about' ? 'page' : undefined} on:click={() => toggleSection('about')}>
    <span class="material-symbols-rounded si">info</span>
    <span>{$_('settings.about.section')}</span>
    <span class="material-symbols-rounded chevron">chevron_right</span>
  </button>
  {@render hiddenNote()}
{/snippet}

{#snippet hiddenNote()}
  {#if HIDDEN_SETTINGS_NOTE}
    <p class="hidden-settings-note">
      {HIDDEN_SETTINGS_NOTE.text}
      <a href={HIDDEN_SETTINGS_NOTE.url} target="_blank" rel="noopener">{HIDDEN_SETTINGS_NOTE.link}</a>
    </p>
  {/if}
{/snippet}

<div class="page">
  <!-- Sticky header + search wrap so the search bar tracks the page header
       at the same y position when scrolling instead of computing its own
       top offset (which budged when the header re-laid out under it). -->
  <div class="settings-sticky-top">
    <header class="page-header" class:banner-gradient={$bannerStyle === 'gradient'} class:banner-animated={$bannerStyle === 'animated'}>
      {#if currentSection}
        <!-- Back button "peels out" from the left edge of the section
             title via a CSS keyframe (Svelte transitions don't fire
             here because svelte-spa-router unmounts + remounts the
             whole component between /settings and /settings/:section). -->
        <button class="settings-back"
                class:back-peel-in={!_leaving}
                class:back-peel-out={_leaving}
                on:click={backToIndex}
                aria-label={$_('common.back')}>
          <span class="material-symbols-rounded">arrow_back</span>
        </button>
        <h1 class:title-slide-in={!_leaving}
            class:title-slide-out={_leaving}>
          {SECTION_META[currentSection]?.titleKey ? $_(SECTION_META[currentSection].titleKey) : currentSection}
        </h1>
      {:else}
        <h1>{$_('routes.settings.title')}</h1>
      {/if}
    </header>

    <!-- Search bar always in DOM. On mobile the sub-page hides it via
         CSS (users just backed into a section, they don't need to filter
         again). On desktop it stays visible so the rail on the left can
         be filtered while inside any section. -->
    <div class="settings-search-bar" class:mobile-hide-on-subpage={!!currentSection}>
      <span class="material-symbols-rounded settings-search-icon">search</span>
      <input
        class="settings-search-input"
        type="search"
        placeholder={$_('settings_main.search_ph')}
        bind:value={settingsSearch}
      />
      {#if settingsSearch}
        <button class="settings-search-clear" on:click={() => settingsSearch = ''} title={$_('settings_main.clear_search')}>
          <span class="material-symbols-rounded" style="font-size:18px">close</span>
        </button>
      {/if}
    </div>
  </div>

  <div class="content settings-content" class:subpage-view={!!currentSection}>
    <!-- Two-pane shell. Below 1024px this is a plain block (rail
         hidden, pane full-width). At ≥1024px + not force-mobile the
         rail becomes a sticky 280px column with its own scroll and
         the pane takes the remaining space. Matches NutriTrace's
         shell 1:1 so the family stays visually uniform. -->
    <div class="settings-two-pane" bind:this={paneEl} class:fold-snap={railSnap}
      style={railSnap ? `--rail-w:${foldRailW}px; --hinge:${hingeW}px` : ''}>
      <aside class="settings-nav-rail" aria-label={$_('settings_main.sections_aria')}
             bind:this={_railEl}
             on:scroll={() => { _scrollMemo.railTop = _railEl.scrollTop; }}>
        <!-- Sliding highlight pill. Absolutely positioned; its
             translateY + height animate to the active rail button on
             every section change. Behind the button text (z-index:0). -->
        <div class="rail-active-pill"
             class:visible={_pillVisible}
             class:ready={_pillReady && !$disableAnimations}
             style="transform: translateY({_pillY}px); height: {_pillH}px;"
             aria-hidden="true"></div>
        {@render sectionButtons()}
        {#if _railNoMatches}
          <div class="settings-nav-empty">
            <span class="material-symbols-rounded">search_off</span>
            <p>{$_('settings_main.no_sections_match', { values: { query: settingsSearch } })}</p>
            <button type="button" class="settings-nav-clear"
              on:click={() => settingsSearch = ''}>
              {$_('settings_main.clear_search_button')}
            </button>
          </div>
        {/if}
      </aside>

      <div class="settings-pane">

    <!-- Desktop welcome hero. Shown only when no section is drilled into
         (or when the drill target is the Profile section — the hero
         + inline Profile IS the Profile view on desktop). Below 1024px
         this whole block hides via CSS; the mobile profile-hero below
         (which routes to /profile) takes over there. Mirrors NT's
         desktop-hero pattern 1:1. -->
    {#if !currentSection || currentSection === 'profile'}
      {@const _u = $currentUser || {}}
      {@const _nick = (_u.nickname || '').trim()}
      {@const _full = (_u.full_name || '').trim()}
      {@const _hasName = !!(_nick || (_full && _full !== 'Local User'))}
      {@const _displayName = _nick || (_full && _full !== 'Local User' ? _full : '') || $_('settings_main.profile_fallback')}
      {@const _initial = (_displayName[0] || '?').toUpperCase()}
      <div class="settings-desktop-hero">
        <button class="profile-hero profile-hero-expander" on:click={_toggleProfileHero}
          aria-expanded={_profileHeroExpanded}>
          <div class="profile-hero-avatar">
            {#if _u.avatar_url}
              <img src={resolveAssetUrl(_u.avatar_url)} alt="" />
            {:else if _hasName}
              <span class="profile-hero-initial">{_initial}</span>
            {:else}
              <span class="material-symbols-rounded">person</span>
            {/if}
          </div>
          <div class="profile-hero-info">
            <span class="profile-hero-name">{_displayName}</span>
            {#if _hasName && _u.role === 'admin' && $userMgmtActive}
              <span class="profile-hero-role">{$_('common.admin')}</span>
            {:else if !_hasName}
              <span class="profile-hero-sub">{$_('settings_main.profile_hero_sub')}</span>
            {/if}
          </div>
          <span class="material-symbols-rounded profile-hero-chev profile-hero-chev-toggle"
            class:profile-hero-chev-open={_profileHeroExpanded}>expand_more</span>
        </button>
        {#if _profileHeroExpanded}
          <!-- Profile editor rendered inline inside the welcome pane.
               Same <Profile /> route component; it detects the /settings
               URL prefix and strips its own header when embedded. Slide
               transition gives the accordion feel NT users are used to. -->
          <div class="profile-hero-body"
            transition:slide={{ duration: $disableAnimations ? 0 : 220 }}>
            <Profile />
          </div>
        {/if}
        {#if !currentSection && _onboardingCards.length > 0}
          <!-- Onboarding shortcut grid. Only shown on the desktop
               welcome pane (not the /settings/profile drill), and
               only when at least one card is state-relevant. Cards
               disappear once the underlying thing is configured or
               the user × dismisses them. Ports NT's shape. -->
          <div class="settings-onboarding">
            <p class="settings-onboarding-heading">{$_('settings_main.onboarding.heading')}</p>
            <div class="settings-onboarding-grid">
              {#each _onboardingCards as card (card.key)}
                <div class="settings-onboarding-card-wrap">
                  <button type="button" class="settings-onboarding-card"
                    on:click={() => card.route ? push(card.route) : toggleSection(card.key)}>
                    <span class="material-symbols-rounded">{card.icon}</span>
                    <div class="settings-onboarding-copy">
                      <span class="settings-onboarding-label">{$_(card.labelKey)}</span>
                      <span class="settings-onboarding-desc">{$_(card.descKey)}</span>
                    </div>
                  </button>
                  <button type="button" class="settings-onboarding-dismiss"
                    on:click|stopPropagation={() => _dismissOnboarding(card.key)}
                    aria-label={$_('settings_main.onboarding.dismiss_named', { values: { name: $_(card.labelKey) } })}
                    title={$_('settings_main.onboarding.dismiss')}>
                    <span class="material-symbols-rounded">close</span>
                  </button>
                </div>
              {/each}
            </div>
          </div>
        {:else if !currentSection}
          <!-- Everyone dismissed or configured: fall back to the plain
               prompt so the pane isn't left with a lone profile card. -->
          <p class="settings-desktop-prompt">{$_('settings_main.pick_a_section')}</p>
        {/if}
      </div>
    {/if}

    {#if currentSection === 'profile'}
      <!-- Mobile fallback for a direct URL land on /settings/profile.
           Desktop already shows Profile inline via the welcome hero
           above (with _profileHeroExpanded), so this block is hidden
           on desktop via CSS to avoid rendering Profile twice. Mobile
           has no rail so it wouldn't reach here through normal UX,
           but URL / back-nav / bookmark still needs to work. -->
      <div class="mobile-profile-inline">
        <Profile />
      </div>
    {/if}

    <!-- ── Mobile profile hero — identity card at the top of Settings.
         Avatar + name (nickname → full name → "My Profile" fallback) +
         optional admin pill. Click → /profile (full-page editor). Hidden
         on desktop via CSS since the welcome hero above owns that
         surface. Hidden during search when no profile keyword matches
         so it doesn't dilute results. -->
    {#if sectionVisible(settingsQuery, 'profile')}
    {@const _u = $currentUser || {}}
    {@const _nick = (_u.nickname || '').trim()}
    {@const _full = (_u.full_name || '').trim()}
    {@const _hasName = !!(_nick || (_full && _full !== 'Local User'))}
    {@const _displayName = _nick || (_full && _full !== 'Local User' ? _full : '') || $_('settings_main.profile_fallback')}
    {@const _initial = (_displayName[0] || '?').toUpperCase()}
    <button class="profile-hero mobile-profile-hero" on:click={() => push('/profile')}>
      <div class="profile-hero-avatar">
        {#if _u.avatar_url}
          <img src={resolveAssetUrl(_u.avatar_url)} alt="" />
        {:else if _hasName}
          <span class="profile-hero-initial">{_initial}</span>
        {:else}
          <span class="material-symbols-rounded">person</span>
        {/if}
      </div>
      <div class="profile-hero-info">
        <span class="profile-hero-name">{_displayName}</span>
        {#if _hasName && _u.role === 'admin' && $userMgmtActive}
          <span class="profile-hero-role">{$_('common.admin')}</span>
        {:else if !_hasName}
          <span class="profile-hero-sub">{$_('settings_main.profile_hero_sub')}</span>
        {/if}
      </div>
      <span class="material-symbols-rounded profile-hero-chev">chevron_right</span>
    </button>
    {/if}

    {#if currentSection && currentSection !== 'profile'}
      <!-- Sub-page render (Unit 2C). Only the current section mounts,
           keyed on currentSection so navigating between sections
           cross-fades cleanly. Mounts on nav = onMount fires on every
           section change; accepted trade-off (matches NT) so users see
           a fresh view + short intro animation per section instead of
           the always-mounted accordion. The .settings-mobile-index
           branch below still handles the non-sub-page case (mobile
           and desktop /settings landing). -->
      {#key currentSection}
        <!-- in:fade only (matches NutriTrace). transition:fade would
             cross-fade old + new, but the two divs are in normal flow
             so they'd stack vertically for the transition duration —
             visible double-height flash. Old-out-instantly + new-fades-
             in is what NT does and it reads clean. -->
        <div class="settings-pane-fade"
             in:fade={{ duration: $disableAnimations ? 0 : 140 }}>
          {#if currentSection === 'appearance'}
            <SettingsAppearance visible={true} expanded={true} onToggle={backToIndex} onOpenColorSheet={openColorSheet} />
          {:else if currentSection === 'units'}
            <SettingsUnits visible={true} expanded={true} onToggle={backToIndex} />
          {:else if currentSection === 'workout'}
            <SettingsWorkout visible={true} expanded={true} onToggle={backToIndex} />
          {:else if currentSection === 'statistics'}
            <SettingsStatistics visible={true} expanded={true} onToggle={backToIndex} />
          {:else if currentSection === 'catalog'}
            <SettingsCatalog visible={true} expanded={true} onToggle={backToIndex} {localOnly} />
          {:else if currentSection === 'trace'}
            <SettingsTrace visible={true} expanded={true} onToggle={backToIndex} />
          {:else if currentSection === 'radio'}
            <SettingsRadio visible={true} expanded={true} onToggle={backToIndex} />
          {:else if currentSection === 'federation'}
            <SettingsFederation visible={true} expanded={true} onToggle={backToIndex} />
          {:else if currentSection === 'notifications'}
            <SettingsNotifications visible={true} expanded={true} onToggle={backToIndex} />
          {:else if currentSection === 'data'}
            <SettingsBackup visible={true} expanded={true} onToggle={backToIndex} />
          {:else if currentSection === 'workoutImport'}
            <SettingsWorkoutImport visible={true} expanded={true} onToggle={backToIndex} />
          {:else if currentSection === 'helpImprove'}
            <SettingsDiagnostics visible={true} expanded={true} onToggle={backToIndex} />
          {:else if currentSection === 'users'}
            <SettingsUserManagement visible={true} expanded={true} onToggle={backToIndex} />
          {:else if currentSection === 'authentication'}
            <SettingsAuth visible={true} expanded={true} onToggle={backToIndex} />
          {:else if currentSection === 'apiTokens'}
            <!-- SettingsApiTokens is body-only (matches NT), not the
                 visible/expanded/onToggle prop shape SettingsAuth etc.
                 use — same reason SettingsUpdates below needs its own
                 explicit header wrapper. -->
            <button class="section-toggle" on:click={backToIndex}>
              <span class="material-symbols-rounded si">key</span>
              <span class="section-name">{$_('settings.api_tokens.section')}</span>
              <span class="material-symbols-rounded chevron rotated">expand_more</span>
            </button>
            <div class="section-body">
              <SettingsApiTokens expanded={true} />
            </div>
          {:else if currentSection === 'webhooks'}
            <!-- SettingsWebhooks is body-only, same shape as
                 SettingsApiTokens just above. -->
            <button class="section-toggle" on:click={backToIndex}>
              <span class="material-symbols-rounded si">webhook</span>
              <span class="section-name">{$_('settings.webhooks.section')}</span>
              <span class="material-symbols-rounded chevron rotated">expand_more</span>
            </button>
            <div class="section-body">
              <SettingsWebhooks expanded={true} />
            </div>
          {:else if currentSection === 'email'}
            <SettingsEmail visible={true} expanded={true} onToggle={backToIndex} />
          {:else if currentSection === 'support'}
            <SettingsSupport visible={true} expanded={true} onToggle={backToIndex} />
          {:else if currentSection === 'about'}
            <SettingsAbout visible={true} expanded={true} onToggle={backToIndex} />
          {:else if currentSection === 'updates'}
            <!-- Updates is a shared TraceApps component without the
                 visible/expanded/onToggle prop shape; render it in the
                 same header + body wrapper the mobile-index inline
                 rendering uses so it looks identical. -->
            <button class="section-toggle" on:click={backToIndex}>
              <span class="material-symbols-rounded si">system_update</span>
              <span class="section-name">{$_('settings.updates.section')}</span>
              <span class="material-symbols-rounded chevron rotated">expand_more</span>
            </button>
            <div class="section-body">
              <SettingsUpdates />
            </div>
          {:else if currentSection === 'serverConnection'}
            <!-- Server Connection is inline markup, not a component.
                 Rendered elsewhere in the accordion stack — but for
                 sub-page mode we intentionally keep the accordion
                 stack rendering for this ONE section so we don't have
                 to duplicate ~80 lines of markup here. The stack below
                 already renders it under the correct visible/expanded
                 flags; .subpage-view CSS filters the others out. -->
            <div class="settings-mobile-index">
              {@render _inlineStack()}
            </div>
          {/if}
        </div>
      {/key}
    {:else}
    <!-- Non-sub-page render: the mobile-index accordion (also serves
         as the desktop landing before Unit 1's rail gets used). -->
    <div class="settings-mobile-index">
    {@render _inlineStack()}
    </div>
    {/if}

    <!-- Accordion stack — extracted into a snippet so both the mobile-
         index branch and the serverConnection sub-page branch can call
         it without duplication. Inside {@render}, .subpage-view CSS
         still handles filtering when we're on the serverConnection
         sub-page (hides everything except that section's body). -->
    {#snippet _inlineStack()}
    <!-- ═══ DISPLAY ═══════════════════════════════════════════════════════ -->
    <p class="group-label">{$_('settings_main.group_display')}</p>

    <SettingsAppearance
      visible={sectionVisible(settingsQuery, 'appearance')}
      expanded={expanded.appearance}
      onToggle={() => toggleSection('appearance')}
      onOpenColorSheet={openColorSheet}
    />

    <SettingsUnits
      visible={sectionVisible(settingsQuery, 'units')}
      expanded={expanded.units}
      onToggle={() => toggleSection('units')}
    />

    <!-- ═══ DATA & TRACKING (workout settings, charts — mirrors NutriTrace) -->
    <p class="group-label">{$_('settings_main.group_data')}</p>

    <SettingsWorkout
      visible={sectionVisible(settingsQuery, 'workout')}
      expanded={expanded.workout}
      onToggle={() => toggleSection('workout')}
    />

    <SettingsStatistics
      visible={sectionVisible(settingsQuery, 'statistics')}
      expanded={expanded.statistics}
      onToggle={() => toggleSection('statistics')}
    />

    <!-- ═══ INTEGRATIONS ══════════════════════════════════════════════════ -->
    <p class="group-label">{$_('settings_main.group_integrations')}</p>

    <!-- Shown in local mode too (issue #133): every call it makes is answered
         on the phone, and the setup wizard promises the library can be
         changed "any time from Settings". -->
    <SettingsCatalog
      visible={sectionVisible(settingsQuery, 'catalog')}
      expanded={expanded.catalog}
      onToggle={() => toggleSection('catalog')}
      {localOnly}
    />

    <SettingsTrace
      visible={sectionVisible(settingsQuery, 'trace')}
      expanded={expanded.trace}
      onToggle={() => toggleSection('trace')}
    />

    <SettingsRadio
      visible={sectionVisible(settingsQuery, 'radio')}
      expanded={expanded.radio}
      onToggle={() => toggleSection('radio')}
    />

    {#if !localOnly}
      <SettingsFederation
        visible={sectionVisible(settingsQuery, 'federation')}
        expanded={expanded.federation}
        onToggle={() => toggleSection('federation')}
      />
    {/if}

    <!-- API Tokens (issue #78: MCP server): body-only component like
         SettingsUpdates. Any signed-in user's own tokens (from
         nutritrace#245); needs real multi-user mode, a token needs a
         real user_id to own it. -->
    {#if !localOnly && $userMgmtActive}
      {#if sectionVisible(settingsQuery, 'apiTokens')}
        <button class="section-toggle" on:click={() => toggleSection('apiTokens')}>
          <span class="material-symbols-rounded si">key</span>
          <span class="section-name">{$_('settings.api_tokens.section')}</span>
          <span class="material-symbols-rounded chevron" class:rotated={openSections.apiTokens}>expand_more</span>
        </button>
        {#if expanded.apiTokens}
          <div class="section-body" transition:slide={{ duration: 180 }}>
            <SettingsApiTokens expanded={true} />
          </div>
        {/if}
      {/if}
    {/if}

    <!-- ═══ APP (server connection + notifications + data movement, app-level — visible to all) -->
    <p class="group-label">{$_('settings_main.group_app')}</p>

    <!-- ── Server Connection (native only — manages connection to a remote
         LiftTrace server). PWA users have no "server connection" concept;
         their Log Out lives in My Profile. -->
    {#if isNative}
    <button class="section-toggle" class:hidden={!sectionVisible(settingsQuery, 'serverConnection')} on:click={() => toggleSection('serverConnection')}>
      <span class="material-symbols-rounded si">cloud_sync</span>
      <span class="section-name">{$_('settings.server.section')}</span>
      <span class="material-symbols-rounded chevron" class:rotated={openSections.serverConnection}>expand_more</span>
    </button>
    {#if expanded.serverConnection && sectionVisible(settingsQuery, 'serverConnection')}
      <div class="section-body" transition:slide={{ duration: 180 }}>
        <div class="card settings-card">
          {#if serverMode === 'server' && getServerUrl()}
            <div class="setting-row">
              <div>
                <span class="setting-label">{$_('settings_main.server.connected')}</span>
                <div class="setting-desc">{getServerUrl()}</div>
                {#if _plainHttp}
                  <div class="not-encrypted"><span class="material-symbols-rounded" aria-hidden="true">lock_open</span>{$_('plain_http.not_encrypted')}</div>
                {/if}
              </div>
              <span class="material-symbols-rounded" style="color:var(--success, #22c55e);font-size:22px">cloud_done</span>
            </div>
            <div class="setting-divider"></div>
            <div class="setting-row">
              <div>
                <span class="setting-label">{$_('settings_main.server.last_synced')}</span>
                <div class="setting-desc">
                  {#key _nowTick}{_fmtTimeAgo(lastSyncAt)}{/key}
                </div>
              </div>
              <button class="btn btn-secondary" style="height:32px;font-size:12px;padding:0 12px;display:flex;align-items:center;gap:6px" on:click={manualSync} disabled={_syncing}>
                <span class="material-symbols-rounded" class:spin={_syncing} style="font-size:16px">{_syncing ? 'autorenew' : 'sync'}</span>
                {_syncing ? $_('sync.syncing') : $_('settings_main.server.sync_now')}
              </button>
            </div>
            <div class="setting-divider"></div>
            <div style="padding:12px 16px;display:flex;flex-direction:column;gap:8px">
              <button class="btn btn-ghost w-full" on:click={logoutServer}>
                <span class="material-symbols-rounded" style="font-size:18px">logout</span>
                {$_('common.log_out')}
              </button>
              <button class="btn btn-ghost w-full" style="color:var(--danger)" on:click={disconnectServer} disabled={disconnecting}>
                <span class="material-symbols-rounded" style="font-size:18px">{disconnecting ? 'progress_activity' : 'link_off'}</span>
                {#if disconnecting}{$_('sync.disconnecting')}{:else}{$_('settings_main.server.disconnect')}{/if}
              </button>
            </div>
          {:else}
            <div class="setting-row">
              <div>
                <span class="setting-label">{$_('settings_main.server.local_mode')}</span>
                <div class="setting-desc">{$_('settings_main.server.local_mode_desc')}</div>
              </div>
              <span class="material-symbols-rounded" style="color:var(--text-3);font-size:22px">smartphone</span>
            </div>
            <div class="setting-divider"></div>
            <div style="padding:12px 16px;display:flex;flex-direction:column;gap:10px">
              <div class="form-group" style="margin:0">
                <label class="form-label">{$_('settings_main.server.server_url')}</label>
                <input class="form-input" type="url" placeholder="https://lifttrace.example.com" bind:value={serverUrlInput} on:input={() => signinOptions.typed(serverUrlInput)} on:blur={addressLeft} />
              </div>
              <!-- The server's sign-in options (TraceApps/notetrace#36): SSO first,
                   and a failure to read them said with Retry, never a quietly
                   password-only form. -->
              {#if signinState === 'checking'}
                <div class="signin-checking">{$_('server_signin.checking')}</div>
              {:else if signinState === 'failed'}
                <div class="signin-note" role="alert">
                  <span class="material-symbols-rounded">warning</span>
                  <div class="signin-note-text">{signinError}</div>
                  <button class="btn btn-secondary" on:click={() => signinOptions.retry()} disabled={serverConnecting}>{$_('server_signin.retry')}</button>
                </div>
              {/if}
              {#if signinProviders.length}
                {#each signinProviders as p (p.id)}
                  <button class="btn btn-primary sso-btn" on:click={() => connectServerSso(p)} disabled={serverConnecting}>
                    {#if p.logo_url}
                      <img src={providerLogo(signinFor, p.logo_url)} alt="" class="sso-logo" on:error={e => e.target.style.display = 'none'} />
                    {:else}
                      <span class="material-symbols-rounded" style="font-size:20px">login</span>
                    {/if}
                    {$_('server_signin.sign_in_with', { values: { provider: p.display_name || p.name || p.id } })}
                  </button>
                {/each}
                {#if signinPasswordEnabled}
                  <div class="signin-or"><span>{$_('server_signin.or')}</span></div>
                {/if}
              {/if}
              {#if signinPasswordEnabled}
              <div class="form-group" style="margin:0">
                <label class="form-label">{$_('settings_main.server.username')}</label>
                <input class="form-input" type="text" placeholder={$_('settings_main.server.username_ph')} bind:value={serverUsername} autocapitalize="off" />
              </div>
              <div class="form-group" style="margin:0">
                <label class="form-label">{$_('settings_main.server.password')}</label>
                <div style="position:relative">
                  {#if serverShowPw}
                    <input class="form-input" type="text" placeholder={$_('settings_main.server.password_ph')} bind:value={serverPassword} style="padding-right:40px" />
                  {:else}
                    <input class="form-input" type="password" placeholder={$_('settings_main.server.password_ph')} bind:value={serverPassword} style="padding-right:40px" />
                  {/if}
                  <button type="button" style="position:absolute;right:8px;top:50%;transform:translateY(-50%);background:none;border:none;cursor:pointer;color:var(--text-3);padding:4px" on:click={() => serverShowPw = !serverShowPw}>
                    <span class="material-symbols-rounded" style="font-size:20px">{serverShowPw ? 'visibility_off' : 'visibility'}</span>
                  </button>
                </div>
              </div>
              <button class="btn btn-primary" style="width:100%;justify-content:center;height:42px" on:click={connectServer} disabled={serverConnecting}>
                {serverConnecting ? $_('settings_main.server.connecting') : $_('native_setup.connect_server')}
              </button>
              {/if}
            </div>
          {/if}
        </div>
      </div>
    {/if}
    {/if}

    <SettingsNotifications
      visible={sectionVisible(settingsQuery, 'notifications')}
      expanded={expanded.notifications}
      onToggle={() => toggleSection('notifications')}
    />

    <!-- SettingsBackup is now visible in BOTH server + local mode so
         the new Auto Backup section is reachable from local-mode
         installs too. The server full-backup sub-section gates itself
         internally to server mode; local-mode users see only the
         Auto Backup config. -->
    {#if true}
      <SettingsBackup
        visible={sectionVisible(settingsQuery, 'data')}
        expanded={expanded.data}
        onToggle={() => toggleSection('data')}
      />
    {/if}

    <!-- Workout Import works in local-only mode too — the adapters run
         client-side and write directly to the local SQLite. When the
         user is server-connected, the imported rows sync up through
         the differential push like any other workout. -->
    <SettingsWorkoutImport
      visible={sectionVisible(settingsQuery, 'workoutImport')}
      expanded={expanded.workoutImport}
      onToggle={() => toggleSection('workoutImport')}
    />

    <!-- Updates — inline section since SettingsUpdates is a shared
         component across TraceApps and doesn't take the LT-specific
         visible/expanded/onToggle prop shape. Canonical position across
         NT/CT/LT: right before Diagnostics in the App group. -->
    {#if sectionVisible(settingsQuery, 'updates')}
      <button class="section-toggle" on:click={() => toggleSection('updates')}>
        <span class="material-symbols-rounded si">system_update</span>
        <span class="section-name">{$_('settings.updates.section')}</span>
        <span class="material-symbols-rounded chevron" class:rotated={openSections.updates}>expand_more</span>
      </button>
      {#if expanded.updates}
        <div class="section-body" transition:slide={{ duration: 180 }}>
          <SettingsUpdates />
        </div>
      {/if}
    {/if}

    <SettingsDiagnostics
      visible={sectionVisible(settingsQuery, 'helpImprove')}
      expanded={expanded.helpImprove}
      onToggle={() => toggleSection('helpImprove')}
    />

    <!-- ═══ ADMIN (Users + Authentication + Email — admin only).
         Mirrors NutriTrace: the profile-hero card at the top of Settings
         covers per-user profile editing in every mode, so this group is
         purely admin-facing. Hidden on native standalone (no server),
         and hidden for non-admin members on multi-user instances. -->
    {#if !localOnly && !HIDDEN_SETTINGS.has('users') && (!$userMgmtActive || $currentUser?.role === 'admin')}
      <p class="group-label">{$_('settings_main.group_admin')}</p>

      <SettingsUserManagement
        visible={sectionVisible(settingsQuery, 'users')}
        expanded={expanded.users}
        onToggle={() => toggleSection('users')}
      />

      {#if $userMgmtActive && $currentUser?.role === 'admin'}
        <SettingsAuth
          visible={sectionVisible(settingsQuery, 'authentication')}
          expanded={expanded.authentication}
          onToggle={() => toggleSection('authentication')}
        />


        <!-- Webhooks (issue #79), body-only component. Real multi-user
             mode plus admin: a webhook needs a real user_id to own it. -->
        {#if sectionVisible(settingsQuery, 'webhooks')}
          <button class="section-toggle" on:click={() => toggleSection('webhooks')}>
            <span class="material-symbols-rounded si">webhook</span>
            <span class="section-name">{$_('settings.webhooks.section')}</span>
            <span class="material-symbols-rounded chevron" class:rotated={openSections.webhooks}>expand_more</span>
          </button>
          {#if expanded.webhooks}
            <div class="section-body" transition:slide={{ duration: 180 }}>
              <SettingsWebhooks expanded={true} />
            </div>
          {/if}
        {/if}
      {/if}

      <SettingsEmail
        visible={sectionVisible(settingsQuery, 'email')}
        expanded={expanded.email}
        onToggle={() => toggleSection('email')}
      />
    {/if}

    <!-- ═══ LIFTTRACE (Support + About, always last) ══════════════════════ -->
    <p class="group-label">LiftTrace</p>

    <SettingsSupport
      visible={sectionVisible(settingsQuery, 'support')}
      expanded={expanded.support}
      onToggle={() => toggleSection('support')}
    />

    <SettingsAbout
      visible={sectionVisible(settingsQuery, 'about')}
      expanded={expanded.about}
      onToggle={() => toggleSection('about')}
    />
    {@render hiddenNote()}

    {#if settingsQuery && !Object.values(expanded).some(v => v)}
      <p class="empty-state">{$_('settings_main.no_settings_match', { values: { query: settingsSearch } })}</p>
    {/if}

    <div style="height:24px"></div>
    {/snippet}
      </div><!-- /.settings-pane -->
    </div><!-- /.settings-two-pane -->
  </div>
</div>

{#if twoStepChallengeOpen}
  <div class="merge-overlay" use:portal transition:fade={{ duration: 150 }} use:closeOnBack={() => { twoStepChallengeOpen = null; }}>
    <div class="merge-dialog">
      <TwoStepChallenge challenge={twoStepChallengeOpen} serverUrl={twoStepChallengeOpen.url} account={serverUsername.trim()}
        on:done={twoStepDone} on:restart={twoStepRestart} />
    </div>
  </div>
{/if}

<!-- Merge dialog (shown when connecting to server with existing local data) -->
{#if mergeStep === 'ask-settings'}
  <div class="merge-overlay" use:portal use:closeOnBack={() => {}} transition:fade={{ duration: 150 }}>
    <div class="merge-dialog">
      <h3 style="margin:0 0 6px;font-size:18px;color:var(--text-1)">{$_('settings_main.merge.title')}</h3>
      <p style="font-size:13px;color:var(--text-3);margin:0 0 12px;line-height:1.5">
        {$_('settings_main.merge.intro')}
      </p>
      {#if localCounts && localCounts.total > 0}
        <div class="merge-counts" style="margin:0 0 16px">
          <div class="merge-counts-title">{$_('settings_main.merge.on_this_phone')}</div>
          <div class="merge-counts-grid">
            {#if localCounts.workouts        > 0}<div><strong>{localCounts.workouts}</strong> {$_('settings_main.merge.unit_workouts', { values: { count: localCounts.workouts } })}</div>{/if}
            {#if localCounts.bodyStats       > 0}<div><strong>{localCounts.bodyStats}</strong> {$_('settings_main.merge.unit_body_stats', { values: { count: localCounts.bodyStats } })}</div>{/if}
            {#if localCounts.programs        > 0}<div><strong>{localCounts.programs}</strong> {$_('settings_main.merge.unit_programs', { values: { count: localCounts.programs } })}</div>{/if}
            {#if localCounts.templates       > 0}<div><strong>{localCounts.templates}</strong> {$_('settings_main.merge.unit_templates', { values: { count: localCounts.templates } })}</div>{/if}
            {#if localCounts.customExercises > 0}<div><strong>{localCounts.customExercises}</strong> {$_('settings_main.merge.unit_custom_exercises', { values: { count: localCounts.customExercises } })}</div>{/if}
            {#if localCounts.cardio          > 0}<div>{$_('sync.count_cardio', { values: { count: localCounts.cardio } })}</div>{/if}
            {#if localCounts.excusedDays     > 0}<div>{$_('sync.count_excused_days', { values: { count: localCounts.excusedDays } })}</div>{/if}
            {#if localCounts.settings        > 0}<div><strong>{localCounts.settings}</strong> {$_('settings_main.merge.unit_settings', { values: { count: localCounts.settings } })}</div>{/if}
          </div>
        </div>
      {/if}
      <div style="display:flex;flex-direction:column;gap:8px">
        <button class="merge-option" on:click={() => _mergeAndConnect('upload')}>
          <span class="material-symbols-rounded" style="font-size:22px;color:var(--accent)">cloud_upload</span>
          <div>
            <div class="merge-option-title">{$_('settings_main.merge.upload')}</div>
            <div class="merge-option-desc">{$_('settings_main.merge.upload_desc')}</div>
          </div>
        </button>
        <button class="merge-option" on:click={() => _mergeAndConnect('download')}>
          <span class="material-symbols-rounded" style="font-size:22px;color:var(--accent)">cloud_download</span>
          <div>
            <div class="merge-option-title">{$_('settings_main.merge.download')}</div>
            <div class="merge-option-desc">{$_('settings_main.merge.download_desc')}</div>
          </div>
        </button>
        <button class="merge-option" on:click={() => _mergeAndConnect('merge')}>
          <span class="material-symbols-rounded" style="font-size:22px;color:var(--accent)">sync</span>
          <div>
            <div class="merge-option-title">{$_('settings_main.merge.merge')}</div>
            <div class="merge-option-desc">{$_('settings_main.merge.merge_desc')}</div>
          </div>
        </button>
        <button class="btn btn-ghost" style="color:var(--text-3);margin-top:4px;width:100%;justify-content:center;height:40px" on:click={cancelMerge}>{$_('settings_main.merge.cancel')}</button>
      </div>
    </div>
  </div>
{:else if mergeStep === 'syncing'}
  <div class="merge-overlay" use:portal use:closeOnBack={() => {}} transition:fade={{ duration: 150 }}>
    <div class="merge-dialog" style="text-align:center">
      <span class="material-symbols-rounded" style="font-size:36px;color:var(--accent);animation:settings-spin 1.2s linear infinite">sync</span>
      <p style="font-size:15px;color:var(--text-1);margin:12px 0 4px;font-weight:600">{$_('sync.syncing')}</p>
      <p style="font-size:13px;color:var(--text-3);margin:0">{mergeProgress || $_('settings_main.merge.preparing')}</p>
      {#if mergeProgressPct > 0}
        <div class="merge-progress-bar" style="margin-top:14px">
          <div class="merge-progress-fill" style="width:{mergeProgressPct}%"></div>
        </div>
      {/if}
    </div>
  </div>
{:else if mergeStep === 'summary' && migrationSummary}
  <div class="merge-overlay" use:portal use:closeOnBack={() => {}} transition:fade={{ duration: 150 }}>
    <div class="merge-dialog">
      <h3 style="margin:0 0 6px;font-size:18px;color:var(--text-1)">
        {migrationSummary.errors.length === 0 ? $_('settings_main.merge.upload_complete') : $_('settings_main.merge.upload_issues')}
      </h3>
      <p style="font-size:13px;color:var(--text-3);margin:0 0 14px;line-height:1.5">
        {$_('settings_main.merge.uploaded_of', { values: { done: migrationSummary.totalSuccess, total: migrationSummary.total } })}
      </p>
      <div class="merge-counts" style="margin:0 0 14px">
        <div class="merge-counts-title">{$_('settings_main.merge.uploaded_to_server')}</div>
        <div class="merge-counts-grid">
          {#if migrationSummary.success.workouts        > 0}<div><strong>{migrationSummary.success.workouts}</strong> {$_('settings_main.merge.unit_workouts', { values: { count: migrationSummary.success.workouts } })}</div>{/if}
          {#if migrationSummary.success.bodyStats       > 0}<div><strong>{migrationSummary.success.bodyStats}</strong> {$_('settings_main.merge.unit_body_stats', { values: { count: migrationSummary.success.bodyStats } })}</div>{/if}
          {#if migrationSummary.success.programs        > 0}<div><strong>{migrationSummary.success.programs}</strong> {$_('settings_main.merge.unit_programs', { values: { count: migrationSummary.success.programs } })}</div>{/if}
          {#if migrationSummary.success.templates       > 0}<div><strong>{migrationSummary.success.templates}</strong> {$_('settings_main.merge.unit_templates', { values: { count: migrationSummary.success.templates } })}</div>{/if}
          {#if migrationSummary.success.customExercises > 0}<div><strong>{migrationSummary.success.customExercises}</strong> {$_('settings_main.merge.unit_custom_exercises', { values: { count: migrationSummary.success.customExercises } })}</div>{/if}
          {#if migrationSummary.success.excusedDays     > 0}<div>{$_('sync.count_excused_days', { values: { count: migrationSummary.success.excusedDays } })}</div>{/if}
          {#if migrationSummary.success.settings        > 0}<div><strong>{migrationSummary.success.settings}</strong> {$_('settings_main.merge.unit_settings', { values: { count: migrationSummary.success.settings } })}</div>{/if}
        </div>
      </div>
      {#if migrationSummary.errors.length > 0}
        <div style="margin:0 0 14px">
          <div class="merge-counts-title" style="color:var(--danger,#e57373)">
            {$_('settings_main.merge.error_count', { values: { count: migrationSummary.errors.length } })}
            {#if migrationSummary.errors.length > 5}{$_('settings_main.merge.showing_first', { values: { n: 5 } })}{/if}
          </div>
          <ul style="font-size:12px;color:var(--text-3);padding-left:18px;margin:6px 0 0;line-height:1.5">
            {#each migrationSummary.errors.slice(0, 5) as err}
              <li><strong>{err.stage}</strong> · {err.name}: {err.message}</li>
            {/each}
          </ul>
        </div>
      {/if}
      <button class="btn btn-primary" style="width:100%;justify-content:center;height:42px" on:click={_finalizeConnect}>{$_('settings_main.merge.continue')}</button>
    </div>
  </div>
{/if}

<!-- Custom color picker sheet -->
<Sheet bind:open={showColorSheet} title={$_('settings_main.color.title')}>
  <div class="cp-body">
    <div class="cp-preview" style="background:{customColorHex}">
      <span class="cp-preview-hex">{customHexInput}</span>
    </div>
    <div class="cp-slider-group">
      <label class="form-label">{$_('settings_main.color.hue')}</label>
      <div class="cp-slider-wrap">
        <input type="range" class="cp-slider cp-hue" min="0" max="360"
          bind:value={cpHue} on:input={cpUpdateFromSliders} />
      </div>
    </div>
    <div class="cp-slider-group">
      <label class="form-label">{$_('settings_main.color.saturation')}</label>
      <div class="cp-slider-wrap">
        <input type="range" class="cp-slider cp-sat" min="0" max="100"
          bind:value={cpSat} on:input={cpUpdateFromSliders}
          style="--cp-sat-lo:hsl({cpHue},0%,{cpLgt}%);--cp-sat-hi:hsl({cpHue},100%,{cpLgt}%)" />
      </div>
    </div>
    <div class="cp-slider-group">
      <label class="form-label">{$_('settings_main.color.lightness')}</label>
      <div class="cp-slider-wrap">
        <input type="range" class="cp-slider cp-lgt" min="0" max="100"
          bind:value={cpLgt} on:input={cpUpdateFromSliders}
          style="--cp-lgt-lo:hsl({cpHue},{cpSat}%,0%);--cp-lgt-mid:hsl({cpHue},{cpSat}%,50%);--cp-lgt-hi:hsl({cpHue},{cpSat}%,100%)" />
      </div>
    </div>
    <div class="cp-slider-group">
      <label class="form-label">RGB</label>
      <div class="cp-rgb-row">
        <div class="cp-rgb-field">
          <input class="form-input cp-rgb-input" type="number" min="0" max="255" bind:value={cpR} on:input={cpUpdateFromRgb} />
          <span class="cp-rgb-label">R</span>
        </div>
        <div class="cp-rgb-field">
          <input class="form-input cp-rgb-input" type="number" min="0" max="255" bind:value={cpG} on:input={cpUpdateFromRgb} />
          <span class="cp-rgb-label">G</span>
        </div>
        <div class="cp-rgb-field">
          <input class="form-input cp-rgb-input" type="number" min="0" max="255" bind:value={cpB} on:input={cpUpdateFromRgb} />
          <span class="cp-rgb-label">B</span>
        </div>
      </div>
    </div>
    <div class="cp-slider-group">
      <label class="form-label">{$_('settings_main.color.hex_code')}</label>
      <div class="cp-hex-row">
        <span class="cp-hex-dot" style="background:{/^#[0-9a-fA-F]{6}$/.test(customHexInput) ? customHexInput : '#ccc'}"></span>
        <input class="form-input" type="text" placeholder="#rrggbb" maxlength="7"
          style="font-family:monospace;letter-spacing:0.05em;flex:1"
          bind:value={customHexInput}
          on:input={cpUpdateFromHex}
          on:keydown={e => e.key === 'Enter' && applyCustomColor()} />
      </div>
    </div>
    <button class="btn btn-primary" style="height:44px;width:100%;margin-top:4px;justify-content:center" on:click={applyCustomColor}>{$_('settings_main.color.apply')}</button>
  </div>
</Sheet>

<style>
  .not-encrypted {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    margin-top: 4px;
    font-size: 12px;
    font-weight: 600;
    color: var(--warning, #f59e0b);
  }
  .not-encrypted .material-symbols-rounded { font-size: 15px; }
  /* Settings → Server Connection: sign-in options, as on the setup screen */
  .sso-btn { display: flex; align-items: center; justify-content: center; gap: 8px; width: 100%; height: 42px; }
  .sso-logo { width: 20px; height: 20px; object-fit: contain; }
  .signin-or { display: flex; align-items: center; gap: 10px; color: var(--text-3); font-size: 12px; }
  .signin-or::before, .signin-or::after { content: ''; flex: 1; height: 1px; background: var(--border); }
  .signin-note {
    display: flex; gap: 10px; align-items: center; flex-wrap: wrap;
    padding: 10px 12px;
    background: color-mix(in srgb, #f59e0b 8%, transparent);
    border-left: 3px solid #f59e0b; border-radius: 4px;
    font-size: 13px; line-height: 1.5; color: var(--text-2);
  }
  .signin-note .material-symbols-rounded { font-size: 20px; color: #f59e0b; flex-shrink: 0; }
  .signin-note-text { flex: 1; min-width: 160px; }
  .signin-checking { font-size: 13px; color: var(--text-3); }
  .page {
    min-height: 100dvh;
    background: var(--bg);
    padding-bottom: calc(var(--nav-h) + var(--safe-bottom) + var(--mini-player-h, 0px) + 32px);
  }

  /* Profile hero — identity card at the top of Settings (mirrors NutriTrace) */
  .profile-hero {
    display: flex; align-items: center; gap: 14px;
    width: calc(100% - var(--page-px) * 2);
    margin: 4px var(--page-px) 14px;
    padding: 14px 16px;
    background: var(--surface-2);
    border: 1px solid var(--border);
    border-radius: var(--radius-lg, 14px);
    color: var(--text-1);
    cursor: pointer;
    font-family: inherit; text-align: left;
    transition: background var(--dur-fast, 120ms), transform var(--dur-fast, 120ms);
  }
  .profile-hero:hover  { background: var(--surface-3); }
  .profile-hero:active { transform: scale(0.99); }
  .profile-hero-avatar {
    width: 48px; height: 48px; border-radius: 50%;
    background: linear-gradient(135deg, var(--accent), var(--accent-2, var(--accent)));
    color: #fff;
    display: flex; align-items: center; justify-content: center;
    flex-shrink: 0; overflow: hidden;
  }
  .profile-hero-avatar img { width: 100%; height: 100%; object-fit: cover; }
  .profile-hero-avatar :global(.material-symbols-rounded) { font-size: 26px; }
  .profile-hero-initial { font-size: 20px; font-weight: 700; line-height: 1; }
  .profile-hero-info { flex: 1; display: flex; flex-direction: column; gap: 4px; min-width: 0; }
  .profile-hero-name {
    font-size: 17px; font-weight: 700; color: var(--text-1);
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  }
  .profile-hero-role {
    align-self: flex-start;
    font-size: 10px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.06em;
    color: var(--accent); background: var(--accent-dim);
    padding: 2px 8px; border-radius: var(--radius-full, 999px);
  }
  .profile-hero-sub { font-size: 13px; color: var(--text-3); }
  .profile-hero-chev { color: var(--text-3); flex-shrink: 0; }

  /* ── Sticky search bar (NutriTrace pattern) ─────────────────────────── */
  /* Sticky container — keeps the page header AND the search bar pinned
     together as one unit so the search row doesn't shift relative to the
     header as the page scrolls. Single sticky-top is more reliable than
     two separate sticky elements with computed offsets. The nested
     .page-header is forced to static (!important to beat base.css's
     `.page-header { position: sticky }` rule) so it doesn't double-stick
     inside this container. */
  .settings-sticky-top {
    position: sticky;
    top: 0;
    z-index: 20;
    background: var(--bg);
  }
  :global(.settings-sticky-top .page-header) {
    position: static !important;
    top: auto !important;
    z-index: auto !important;
  }
  .settings-search-bar {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 10px var(--page-px) 12px;
    background: var(--glass-surface);
    backdrop-filter: blur(20px) saturate(180%);
    -webkit-backdrop-filter: blur(20px) saturate(180%);
    border-bottom: 1px solid var(--border);
  }
  .settings-search-icon { font-size: 20px; color: var(--text-3); flex-shrink: 0; }
  .settings-search-input {
    flex: 1;
    background: var(--surface-2);
    border: 1px solid var(--border);
    border-radius: var(--radius-full);
    padding: 8px 14px;
    font-size: 14px;
    color: var(--text-1);
    outline: none;
    font-family: inherit;
    transition: border-color var(--dur-fast);
  }
  .settings-search-input:focus { border-color: var(--accent); }
  .settings-search-clear {
    background: none; border: none; cursor: pointer;
    color: var(--text-3); padding: 4px; display: flex;
    border-radius: var(--radius-sm);
  }
  .settings-search-clear:hover { color: var(--text-1); background: var(--surface-2); }

  .content { padding: 16px var(--page-px) 0; }
  /* Settings-only override: reduce horizontal page padding on phone
     widths so cards get ~10-12px more breathing room per side. Desktop
     / tablet widths (>= 768px) keep the default padding. */
  @media (max-width: 767px) {
    .content { padding-left: 8px; padding-right: 8px; }
  }

  /* Sub-page view: hide index-only chrome (group labels, profile hero,
     the section-toggle header row). Each SettingsX wrapper renders
     both a section-toggle button AND its body when expanded=true;
     on drill-in we want ONLY the body, so hide every section-toggle
     descendant here. */
  .subpage-view :global(.group-label) { display: none; }
  .subpage-view :global(.profile-hero) { display: none; }
  .subpage-view :global(.section-toggle) { display: none; }
  /* Rows the search leaves out. */
  .hidden { display: none !important; }
  .hidden-settings-note { margin: 0; padding: 16px var(--page-px, 16px) 12px; font-size: 13px; line-height: 1.5; color: var(--text-3); }
  .hidden-settings-note a { color: var(--accent); }
  .subpage-view .settings-mobile-index .hidden-settings-note { display: none; }
  /* Kill Svelte's transition:slide on section-body when in sub-page
     view (matches NutriTrace). SettingsX children still declare a
     slide entry for the accordion pattern in the mobile stack, but
     on sub-page mount the .settings-pane-fade wrapper already fades
     in — a simultaneous body-slide reads as a growing/settling
     effect on top of the fade. Killing `animation` (which is what
     Svelte's slide compiles to) leaves the wrapper fade as the sole
     entry motion, so the swap feels identical to NT. */
  .subpage-view :global(.section-body) { animation: none !important; }

  /* Back arrow header button — mirrors NT + CT. */
  .settings-back {
    display: inline-flex; align-items: center; justify-content: center;
    width: 40px; height: 40px;
    margin-right: 8px;
    border: none; background: transparent; cursor: pointer;
    color: var(--text-1);
    border-radius: 50%;
    transition: background-color 120ms ease;
  }
  .settings-back:hover  { background: var(--surface-2); }
  .settings-back:active { background: var(--surface-3); }
  .settings-back .material-symbols-rounded { font-size: 24px; }

  /* Back button peel-in — the button appears to unfold from the left
     edge of the section title. Delayed 80ms so the title appears
     first, then the arrow reveals. */
  .back-peel-in {
    overflow: hidden;
    transform-origin: left center;
    animation: back-peel 320ms cubic-bezier(0.34, 1.4, 0.64, 1) 80ms both;
  }
  @keyframes back-peel {
    from { width: 0;    margin-right: 0;  opacity: 0; transform: scale(0.4); }
    to   { width: 40px; margin-right: 8px; opacity: 1; transform: scale(1);   }
  }
  .back-peel-out {
    overflow: hidden;
    transform-origin: left center;
    animation: back-peel-reverse 240ms cubic-bezier(0.4, 0, 0.6, 1) both;
  }
  @keyframes back-peel-reverse {
    from { width: 40px; margin-right: 8px; opacity: 1; transform: scale(1);   }
    to   { width: 0;    margin-right: 0;  opacity: 0; transform: scale(0.4); }
  }
  .title-slide-in {
    animation: title-slide 320ms cubic-bezier(0.34, 1.4, 0.64, 1) 80ms both;
  }
  @keyframes title-slide {
    from { opacity: 0; transform: translateX(-16px); }
    to   { opacity: 1; transform: translateX(0);      }
  }
  .title-slide-out {
    animation: title-slide-back 240ms cubic-bezier(0.4, 0, 0.6, 1) both;
  }
  @keyframes title-slide-back {
    from { opacity: 1; transform: translateX(0);      }
    to   { opacity: 0; transform: translateX(-16px); }
  }

  /* Deep-link highlight — brief pulse on the target row after a
     search-driven drill-in scroll. */
  :global(.setting-row.deep-link-highlight) {
    animation: deep-link-pulse 2s cubic-bezier(.2, .8, .2, 1) both;
    border-radius: 8px;
  }
  @keyframes deep-link-pulse {
    0%   { box-shadow: 0 0 0 0 color-mix(in srgb, var(--accent) 0%,  transparent); background-color: transparent; }
    12%  { box-shadow: 0 0 0 6px color-mix(in srgb, var(--accent) 45%, transparent); background-color: color-mix(in srgb, var(--accent) 14%, transparent); }
    100% { box-shadow: 0 0 0 0 color-mix(in srgb, var(--accent) 0%,  transparent); background-color: transparent; }
  }

  /* .group-label is :global — see below */

  /* ── Section framework (collapsible header + body). These are :global so
     extracted per-section sub-components inherit the styling. */
  :global(.section-toggle) {
    display: flex; align-items: center; gap: 12px; width: 100%;
    padding: 14px var(--page-px);
    background: none; border: none;
    border-bottom: 1px solid var(--border);
    color: var(--text-1); font-size: 15px; font-weight: 600;
    cursor: pointer; text-align: left;
    transition: background var(--dur-fast);
    font-family: inherit;
  }
  :global(.section-toggle:hover)  { background: var(--surface-2); }
  :global(.section-toggle:active) { background: var(--surface-3); }
  :global(.section-name) { flex: 1; }
  :global(.si) {
    width: 32px; height: 32px; border-radius: 8px;
    background: var(--accent-dim); color: var(--accent);
    display: flex; align-items: center; justify-content: center;
    flex-shrink: 0;
  }
  :global(.si .material-symbols-rounded) { font-size: 18px; }
  /* Drill-in indicator: chevron always points right (rotate -90deg turns
     the down-arrow into a right-arrow). No expanded state on the index
     anymore since each section drills into its own sub-page. */
  :global(.chevron) { color: var(--text-3); transform: rotate(-90deg); }
  :global(.chevron.rotated) { transform: rotate(-90deg); color: var(--text-3); }

  :global(.section-body) { padding: 12px var(--page-px); display: flex; flex-direction: column; gap: 10px; }

  :global(.card) {
    background: var(--surface-1); border: 1px solid var(--border);
    border-radius: var(--radius-lg);
  }

  :global(.setting-row) {
    display: flex; align-items: center; justify-content: space-between; gap: 12px;
    padding: 14px 16px;
    border-bottom: 1px solid var(--border);
  }
  :global(.setting-row:last-child) { border-bottom: none; }
  :global(.setting-label) { font-size: 14px; color: var(--text-1); }
  :global(.setting-label-group) { display: flex; flex-direction: column; gap: 2px; flex: 1; min-width: 0; }
  :global(.setting-hint) { font-size: 12px; color: var(--text-3); }
  :global(.setting-divider) { height: 1px; background: var(--border); margin: 0 16px; }

  /* Prevent long text/labels from pushing trailing controls (toggles, chevrons,
     icon buttons) off-screen. Direct children that are containers (div / span.setting-label)
     get to grow + shrink with min-width:0 so internal text wraps; everything else
     (toggles, action icons) stays at intrinsic width. */
  :global(.setting-row > *) { flex-shrink: 0; }
  :global(.setting-row > div),
  :global(.setting-row > span.setting-label) {
    flex: 1 1 0;
    min-width: 0;
  }

  .accent-row { flex-wrap: wrap; gap: 12px; }

  .theme-btns { display: flex; gap: 4px; }
  .theme-btn {
    padding: 6px 12px; border-radius: var(--radius-full);
    background: var(--surface-2); border: 1px solid var(--border);
    color: var(--text-2); font-size: 12px; font-weight: 600; cursor: pointer;
    transition: all var(--dur-fast);
  }
  .theme-btn.active { background: var(--accent-dim); border-color: var(--accent); color: var(--accent); }

  .accent-grid { display: flex; gap: 8px; flex-wrap: wrap; }
  .accent-swatch {
    width: 28px; height: 28px; border-radius: 50%;
    border: 2px solid transparent; cursor: pointer;
    transition: transform var(--dur-fast);
    display: flex; align-items: center; justify-content: center;
    position: relative;
  }
  .accent-swatch.active { border-color: var(--text-1); transform: scale(1.15); }
  .accent-swatch:hover { transform: scale(1.08); }
  .swatch-check { font-size: 16px; color: #fff; text-shadow: 0 1px 2px rgba(0,0,0,0.4); }
  .accent-swatch-custom { background: conic-gradient(red, yellow, lime, cyan, blue, magenta, red); }

  :global(.form-select-sm) {
    background: var(--surface-2); border: 1px solid var(--border);
    border-radius: var(--radius-sm); padding: 6px 10px;
    color: var(--text-1); font-size: 13px; font-family: inherit;
  }
  :global(.form-input-sm) {
    background: var(--surface-2); border: 1px solid var(--border);
    border-radius: var(--radius-sm); padding: 6px 10px;
    color: var(--text-1); font-size: 13px; width: 200px; font-family: inherit;
  }
  :global(.btn-sm) { padding: 6px 14px; font-size: 12px; }
  :global(.group-label) {
    font-size: 11px; font-weight: 700; text-transform: uppercase;
    letter-spacing: 0.08em; color: var(--text-3);
    padding: 20px var(--page-px) 8px;
    margin: 0;
  }
  :global(.row-btn) {
    display: flex; align-items: center; justify-content: space-between; gap: 12px;
    padding: 14px 16px; width: 100%;
    background: none; border: none; cursor: pointer; text-align: left;
    color: var(--text-1);
    border-bottom: 1px solid var(--border);
    font-family: inherit; font-size: 14px;
  }
  :global(.row-btn:last-child) { border-bottom: none; }
  :global(.row-btn:hover) { background: var(--surface-2); }
  :global(.row-btn.danger-row:hover) { background: rgba(255,92,92,0.08); }
  :global(.row-btn.danger-row .setting-label) { color: var(--danger); }

  /* .row-btn is :global — see below */

  /* ── About section ──────────────────────────────────────────────────── */
  .about-hero { display: flex; align-items: center; gap: 16px; padding: 16px; }
  .about-icon { width: 56px; height: 56px; border-radius: 12px; }
  .about-name { font-size: 18px; font-weight: 700; color: var(--text-1); }
  .about-version { margin-top: 2px; font-size: 13px; color: var(--text-3); }
  .about-desc { font-size: 13px; color: var(--text-2); line-height: 1.5; padding: 12px 16px; }
  .about-row { display: flex; align-items: center; gap: 12px; padding: 12px 16px; font-size: 14px; color: var(--text-1); }
  .about-feat-icon { font-size: 20px; color: var(--accent); flex-shrink: 0; }
  .form-group { display: flex; flex-direction: column; gap: 6px; }
  .form-label { font-size: 13px; font-weight: 600; color: var(--text-2); }
  .form-input {
    background: var(--surface-2); border: 1px solid var(--border);
    border-radius: var(--radius-md); padding: 10px 14px;
    color: var(--text-1); font-size: 14px; font-family: inherit;
    outline: none; width: 100%; transition: border-color var(--dur-fast);
  }
  .form-input:focus { border-color: var(--accent); }
  .form-input:disabled { opacity: 0.5; cursor: not-allowed; }
  .env-lock-banner {
    display: flex; align-items: center; gap: 8px;
    padding: 10px 14px; margin-bottom: 8px;
    background: color-mix(in srgb, var(--warning) 10%, transparent);
    border: 1px solid color-mix(in srgb, var(--warning) 25%, transparent);
    border-radius: var(--radius-md);
    font-size: 13px; color: var(--warning);
  }
  .btn-icon-toggle {
    background: none; border: none; cursor: pointer; color: var(--text-3);
    padding: 6px; display: flex; border-radius: var(--radius-sm);
  }
  .btn-icon-toggle:hover { color: var(--text-1); background: var(--surface-2); }
  .about-link { color: var(--accent); text-decoration: underline; }
  .about-link:hover { opacity: 0.8; }

  /* ── User management rows ──────────────────────────────────────────── */
  .user-row-mgmt {
    display: flex; align-items: center; gap: 12px;
    padding: 10px 16px;
    border-bottom: 1px solid var(--border);
  }
  .user-row-mgmt:last-child { border-bottom: none; }
  .user-row-avatar {
    width: 36px; height: 36px; border-radius: 50%;
    background: var(--accent-dim); color: var(--accent);
    font-size: 15px; font-weight: 700;
    display: flex; align-items: center; justify-content: center;
    flex-shrink: 0;
  }
  .user-row-info { flex: 1; display: flex; flex-direction: column; gap: 3px; min-width: 0; }
  .user-row-name { font-size: 14px; font-weight: 600; color: var(--text-1); }
  .user-row-meta { font-size: 12px; color: var(--text-3); }
  .user-row-selects { display: flex; gap: 6px; margin-top: 4px; flex-wrap: wrap; }
  .user-role-badge {
    font-size: 11px; font-weight: 600; color: var(--text-3);
    background: var(--surface-2); padding: 3px 8px; border-radius: var(--radius-sm);
    text-transform: capitalize;
  }
  .form-select-xs {
    background: var(--surface-2); border: 1px solid var(--border);
    color: var(--text-1); font-size: 11px; font-family: inherit;
    border-radius: var(--radius-sm); padding: 3px 6px; height: 24px;
    outline: none; cursor: pointer;
  }
  .form-select-xs:focus { border-color: var(--accent); }

  .invite-result {
    display: flex; flex-direction: column; gap: 8px;
    padding: 10px 0 0;
  }
  .invite-link-row { display: flex; gap: 8px; align-items: center; }

  .empty-state {
    text-align: center; color: var(--text-3); font-size: 13px;
    padding: 32px 16px;
  }

  /* ── Exercise source rows ──────────────────────────────────────────── */
  .src-row {
    display: flex; align-items: flex-start; gap: 12px;
    padding: 14px 16px;
    border-bottom: 1px solid var(--border);
  }
  .src-row:last-child { border-bottom: none; }
  .src-info { flex: 1; min-width: 0; }
  .src-head { display: flex; align-items: center; gap: 8px; margin-bottom: 2px; }
  .src-name { font-size: 14px; font-weight: 700; color: var(--text-1); }
  .src-count {
    background: var(--accent-dim); color: var(--accent);
    font-size: 11px; font-weight: 700;
    padding: 1px 8px; border-radius: var(--radius-full);
  }
  .src-desc { font-size: 12px; color: var(--text-3); line-height: 1.4; }
  .src-key { width: 100%; margin-top: 6px; }
  .src-actions { display: flex; flex-direction: column; gap: 6px; flex-shrink: 0; }
  .btn-danger {
    background: rgba(255,92,92,0.12); border: 1px solid rgba(255,92,92,0.3);
    color: var(--danger); font-weight: 600;
    padding: 6px 12px; border-radius: var(--radius-md);
    cursor: pointer; font-size: 12px;
  }
  .btn-danger:hover:not(:disabled) { background: rgba(255,92,92,0.2); }
  .btn-danger:disabled { opacity: 0.5; cursor: not-allowed; }

  /* ── Sub-label (shared, :global so sub-components inherit) ──────── */
  :global(.sub-label) {
    font-size: 11px; font-weight: 700; letter-spacing: 0.06em;
    text-transform: uppercase; color: var(--text-3);
    padding: 12px 2px 4px; margin: 0;
  }
  .setting-desc {
    font-size: 12px; color: var(--text-3); margin-top: 2px; font-weight: 400; line-height: 1.5;
  }

  .btn-primary {
    background: linear-gradient(135deg, var(--accent), var(--accent-2));
    color: var(--accent-text); border: none; border-radius: var(--radius-md);
    padding: 0 14px;
    cursor: pointer; font-weight: 600; display: flex; align-items: center; gap: 6px;
    transition: opacity var(--dur-fast);
  }
  .btn-primary:disabled { opacity: 0.5; cursor: not-allowed; }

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
  .src-clear {
    display: inline-flex; align-items: center; gap: 4px;
    color: var(--danger) !important;
    border-color: color-mix(in srgb, var(--danger) 30%, var(--border)) !important;
  }
  .src-clear:hover:not(:disabled) {
    background: color-mix(in srgb, var(--danger) 12%, var(--surface-2)) !important;
    border-color: var(--danger) !important;
  }

  /* Offline media pre-cache progress */
  .precache-progress { display: flex; align-items: center; gap: 10px; }
  .pp-bar {
    flex: 1; height: 6px;
    background: var(--surface-2); border-radius: var(--radius-full);
    overflow: hidden;
  }
  .pp-fill {
    height: 100%;
    background: linear-gradient(90deg, var(--accent), var(--accent-2));
    border-radius: var(--radius-full);
    transition: width 0.3s ease;
    box-shadow: 0 0 8px var(--accent-dim);
  }
  .pp-text {
    font-size: 12px; font-weight: 600; color: var(--text-2);
    font-variant-numeric: tabular-nums;
    min-width: 80px; text-align: right;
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

  /* ── Danger Zone ────────────────────────────────────────────────────── */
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

  /* ── Custom color picker (NutriTrace pattern) ──────────────────────── */
  .cp-body { display: flex; flex-direction: column; gap: 18px; padding-top: 4px; }
  .cp-preview {
    height: 70px; border-radius: var(--radius-lg);
    display: flex; align-items: flex-end; justify-content: flex-end;
    padding: 8px 12px;
    border: 1px solid rgba(255,255,255,0.12);
  }
  .cp-preview-hex {
    font-size: 11px; font-family: monospace; letter-spacing: 0.06em;
    color: rgba(255,255,255,0.75); text-shadow: 0 1px 3px rgba(0,0,0,0.5);
    font-weight: 600;
  }
  .cp-slider-group { display: flex; flex-direction: column; gap: 8px; }
  .cp-slider-wrap { padding: 4px 0; }
  .cp-slider {
    -webkit-appearance: none; appearance: none;
    width: 100%; height: 16px; border-radius: 8px; outline: none; cursor: pointer;
    border: 1px solid rgba(128,128,128,0.2);
  }
  .cp-hue {
    background: linear-gradient(to right,
      hsl(0,100%,50%), hsl(30,100%,50%), hsl(60,100%,50%), hsl(90,100%,50%),
      hsl(120,100%,50%), hsl(150,100%,50%), hsl(180,100%,50%), hsl(210,100%,50%),
      hsl(240,100%,50%), hsl(270,100%,50%), hsl(300,100%,50%), hsl(330,100%,50%), hsl(360,100%,50%));
  }
  .cp-sat { background: linear-gradient(to right, var(--cp-sat-lo), var(--cp-sat-hi)); }
  .cp-lgt { background: linear-gradient(to right, var(--cp-lgt-lo), var(--cp-lgt-mid), var(--cp-lgt-hi)); }
  .cp-slider::-webkit-slider-thumb {
    -webkit-appearance: none;
    width: 24px; height: 24px; border-radius: 50%;
    background: var(--surface-1); border: 2px solid var(--text-1);
    box-shadow: 0 2px 6px rgba(0,0,0,0.35); cursor: pointer;
  }
  .cp-slider::-moz-range-thumb {
    width: 22px; height: 22px; border-radius: 50%;
    background: var(--surface-1); border: 2px solid var(--text-1);
    box-shadow: 0 2px 6px rgba(0,0,0,0.35); cursor: pointer;
  }
  .cp-rgb-row { display: flex; gap: 10px; }
  .cp-rgb-field { display: flex; flex-direction: column; align-items: center; gap: 4px; flex: 1; }
  .cp-rgb-input { height: 42px; text-align: center; font-size: 16px; font-weight: 600; padding: 0 4px; width: auto; }
  .cp-rgb-label { font-size: 11px; font-weight: 700; letter-spacing: 0.06em; color: var(--text-3); text-transform: uppercase; }
  .cp-hex-row { display: flex; align-items: center; gap: 10px; }
  .cp-hex-dot {
    width: 28px; height: 28px; border-radius: 50%;
    border: 2px solid var(--border); flex-shrink: 0;
  }

  /* ── Merge dialog (shown when connecting to server with existing local data) ── */
  .merge-overlay {
    position: fixed; inset: 0; z-index: 200;
    background: rgba(0,0,0,0.6);
    display: flex; align-items: center; justify-content: center;
    padding: 16px;
  }
  .merge-dialog {
    background: var(--surface-1); border: 1px solid var(--border);
    border-radius: var(--radius-lg, 16px);
    padding: 20px; width: 100%; max-width: 360px;
  }
  .merge-option {
    display: flex;
    align-items: flex-start;
    gap: 10px;
    padding: 12px;
    background: var(--surface-2);
    border: 1px solid var(--border);
    border-radius: var(--radius-md, 12px);
    cursor: pointer;
    text-align: left;
    transition: border-color 0.15s;
  }
  .merge-option:hover { border-color: var(--accent); }
  .merge-option-title { font-size: 14px; font-weight: 600; color: var(--text-1); margin-bottom: 2px; }
  .merge-option-desc  { font-size: 12px; color: var(--text-3); line-height: 1.4; }
  .merge-counts {
    background: var(--surface-2);
    border: 1px solid var(--border);
    border-radius: var(--radius-md);
    padding: 10px 12px;
  }
  .merge-counts-title {
    font-size: 11px;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: var(--text-3);
    margin-bottom: 6px;
  }
  .merge-counts-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(120px, 1fr));
    gap: 4px 12px;
    font-size: 13px;
    color: var(--text-2);
  }
  .merge-counts-grid strong { color: var(--text-1); font-weight: 600; }
  .merge-progress-bar {
    height: 6px;
    background: var(--surface-2);
    border-radius: 3px;
    overflow: hidden;
  }
  .merge-progress-fill {
    height: 100%;
    background: var(--accent);
    transition: width 0.2s ease;
  }

  /* ── Two-pane desktop shell (Unit 1) ─────────────────────────────────
     Mobile default: plain block, rail hidden, .settings-mobile-index
     path is what users see. At >=1024px (unless html.force-mobile-layout
     is set) the rail becomes a sticky 280px sidebar and the pane takes
     the remaining space. Mirrors NutriTrace's Settings shell 1:1 so the
     family stays visually uniform. Rail is desktop-only; on mobile the
     drill-in stack of the pane keeps working exactly as before. */
  .settings-two-pane { display: block; }
  .settings-nav-rail { display: none; }

  /* Mobile-only: hide the search bar once the user drills into a
     sub-page. They just made a choice; a re-filter isn't useful there.
     Desktop keeps it visible so the rail on the left stays filterable. */
  @media (max-width: 1023px) {
    .settings-search-bar.mobile-hide-on-subpage { display: none; }
  }

  @media all {
    :global(html.wide-content) .settings-two-pane {
      display: grid;
      grid-template-columns: 280px minmax(0, 1fr);
      gap: 24px;
      align-items: start;
    }
    /* The pane's first card starts level with the rail's top edge.
       .section-body's 12px top padding (right for the phone's stacked
       view) pushed every section 12px below the rail here. */
    :global(html.wide-content) .settings-pane :global(.section-body) { padding-top: 0; }


    /* Left rail — sticky below the header + search bar, own scroll if
       the section list overflows the viewport. Same offset math NT uses
       (--page-top + header/search combined height). */
    :global(html.wide-content) .settings-nav-rail {
      display: flex;
      flex-direction: column;
      gap: 2px;
      position: sticky;
      /* establishes containing block for the abs-positioned pill */
      isolation: isolate;
      top: calc(var(--page-top, var(--safe-top)) + 130px + var(--hamburger-row, 0px));
      max-height: calc(100vh
        - var(--page-top, var(--safe-top))
        - 150px
        - var(--hamburger-row, 0px)
        - var(--nav-h, 0px)
        - var(--bottom-overlays, 0px)
        - var(--safe-bottom, 0px));
      overflow-y: auto;
      padding: 10px 8px;
      background: var(--surface-1);
      border: 1px solid var(--border);
      border-radius: var(--radius-lg);
      scrollbar-width: thin;
      scrollbar-color: var(--border) transparent;
    }
    /* Rail buttons — compact, no big icons, no chevron (that's the
       accordion affordance from the mobile stack). Focus-visible ring
       for keyboard nav. */
    :global(html.wide-content) .settings-nav-rail .rail-btn {
      background: transparent;
      border: none;
      min-height: 36px;
      padding: 8px 10px;
      border-radius: var(--radius-md);
      font-size: 13px;
      gap: 10px;
      display: flex;
      align-items: center;
      color: var(--text-1);
      cursor: pointer;
      text-align: left;
      width: 100%;
      /* Sit above the sliding pill (z-index:0) so text + icons render
         on top of the highlight background. */
      position: relative;
      z-index: 1;
      transition: color 160ms ease;
    }
    :global(html.wide-content) .settings-nav-rail .rail-btn:hover {
      background: var(--surface-2);
    }
    :global(html.wide-content) .settings-nav-rail .rail-btn.active {
      /* Background comes from .rail-active-pill (slides in from prior
         active item). Only the text/icon color flips here. */
      background: transparent;
      color: var(--accent);
    }
    /* Sliding highlight pill — the shared background element that
       animates its transform + height to the active rail button. */
    :global(html.wide-content) .settings-nav-rail .rail-active-pill {
      position: absolute;
      left: 8px;
      right: 8px;
      top: 0;
      border-radius: var(--radius-md);
      background: color-mix(in srgb, var(--accent) 15%, transparent);
      pointer-events: none;
      opacity: 0;
      z-index: 0;
      will-change: transform, height;
    }
    :global(html.wide-content) .settings-nav-rail .rail-active-pill.visible {
      opacity: 1;
    }
    :global(html.wide-content) .settings-nav-rail .rail-active-pill.ready {
      transition:
        transform 320ms cubic-bezier(0.32, 0.72, 0, 1),
        height 260ms cubic-bezier(0.32, 0.72, 0, 1),
        opacity 180ms ease;
    }
    :global(html.wide-content) .settings-nav-rail .rail-btn:focus-visible {
      outline: 2px solid var(--accent);
      outline-offset: -2px;
      background: var(--surface-2);
    }
    :global(html.wide-content) .settings-nav-rail .rail-btn .si {
      width: 24px;
      height: 24px;
      font-size: 18px;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      color: inherit;
    }
    /* Rail buttons use a subtle "current page" indicator, not a chevron
       (the chevron is the accordion-drill affordance from mobile). */
    :global(html.wide-content) .settings-nav-rail .rail-btn .chevron {
      display: none;
    }
    /* Group labels inside the rail — smaller, tighter, all-caps. */
    :global(html.wide-content) .settings-nav-rail :global(.settings-group-label) {
      margin: 12px 4px 4px;
      font-size: 10px;
      letter-spacing: 0.1em;
      text-transform: uppercase;
      color: var(--text-3);
      font-weight: 700;
    }
    :global(html.wide-content) .settings-nav-rail :global(.settings-group-label:first-child) {
      margin-top: 2px;
    }
    /* Empty-search placeholder inside the rail — replaces the section
       list when every button matches nothing. Clear affordance so the
       user can escape without reaching for the search input. */
    :global(html.wide-content) .settings-nav-rail .settings-nav-empty {
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 6px;
      padding: 24px 12px;
      text-align: center;
      color: var(--text-3);
    }
    :global(html.wide-content) .settings-nav-rail .settings-nav-empty :global(.material-symbols-rounded) {
      font-size: 28px;
      opacity: 0.7;
    }
    :global(html.wide-content) .settings-nav-rail .settings-nav-empty p {
      margin: 0;
      font-size: 12px;
      line-height: 1.4;
    }
    :global(html.wide-content) .settings-nav-rail .settings-nav-clear {
      margin-top: 4px;
      background: var(--surface-2);
      color: var(--accent);
      border: 1px solid var(--border);
      border-radius: var(--radius-sm);
      padding: 4px 10px;
      font-size: 11px;
      font-weight: 600;
      cursor: pointer;
    }
    :global(html.wide-content) .settings-nav-rail .settings-nav-clear:hover {
      background: var(--surface-3);
    }

    /* Redundant on desktop: the section-toggle stack inside the pane
       duplicates what the rail already shows. Hide it on desktop index
       AND when a search query is active but a specific section is being
       previewed. The SettingsX components' own toggle rows are hidden
       via .subpage-view :global(.section-toggle) further above on
       sub-pages; here we handle the desktop-index (no currentSection)
       case where nothing has been drilled into yet. Unit 2 replaces
       the resulting blank pane with a proper welcome hero. */
    :global(html.wide-content) .settings-content:not(.subpage-view) .settings-pane :global(.section-toggle),
    :global(html.wide-content) .settings-content:not(.subpage-view) .settings-pane :global(.group-label) {
      display: none;
    }
    /* Mobile profile-hero is hidden on desktop — the welcome hero above
     * owns that surface (with the inline expandable Profile editor). */
    :global(html.wide-content) .settings-pane .mobile-profile-hero {
      display: none;
    }
    /* Mobile-only inline Profile fallback (for direct /settings/profile
       URL land). Desktop already shows Profile inside the welcome hero
       up above, so hide the mobile fallback here to avoid rendering it
       twice. */
    :global(html.wide-content) .settings-pane .mobile-profile-inline {
      display: none;
    }
    /* On sub-pages, the desktop hero is hidden EXCEPT for /settings/profile
       where it IS the section body. */
    :global(html.wide-content) .settings-content.subpage-view .settings-pane .settings-desktop-hero {
      display: block;
    }
  }

  /* Sub-page cross-fade wrapper (Unit 2C). Only the current section
     mounts inside this div, keyed on currentSection. The .subpage-view
     :global(.section-toggle) rule further above still hides the
     section's own toggle-row so only its body shows. */
  .settings-pane-fade {
    /* No explicit styles needed — the wrapper is transparent, but it
       gives Svelte's fade transition a stable target that swaps in
       and out on every section change. Kept as a class so future
       polish (padding, animation tweaks) has one place to land. */
  }

  /* Desktop welcome hero — profile card + expandable inline editor +
     "Pick a section" prompt. Hidden below 1024px and when force-mobile
     is on; the mobile profile-hero above takes over there. */
  .settings-desktop-hero { display: none; }
  @media all {
    :global(html.wide-content) .settings-desktop-hero {
      display: block;
    }
    :global(html.wide-content) .settings-desktop-hero .profile-hero-expander {
      cursor: pointer;
    }
    :global(html.wide-content) .settings-desktop-hero .profile-hero-chev-toggle {
      transition: transform 0.22s ease;
    }
    :global(html.wide-content) .settings-desktop-hero .profile-hero-chev-open {
      transform: rotate(180deg);
    }
    :global(html.wide-content) .settings-desktop-hero .profile-hero-body {
      margin-top: 12px;
      background: var(--surface-1);
      border: 1px solid var(--border);
      border-radius: var(--radius-lg);
      overflow: hidden;
    }
    :global(html.wide-content) .settings-desktop-prompt {
      margin: 20px 0 0;
      color: var(--text-3);
      font-size: 14px;
      text-align: center;
      padding: 24px 16px;
      background: var(--surface-1);
      border: 1px dashed var(--border);
      border-radius: var(--radius-lg);
    }

    /* Onboarding shortcut cards under the profile hero. Two per row
       on typical desktop widths, one per row when the pane gets
       narrow. Each card is a large tap target with an icon + short
       label + one-line description. Dismiss button lives in the top-
       right corner, revealed on hover to keep the resting state
       clean. */
    :global(html.wide-content) .settings-onboarding {
      margin-top: 24px;
    }
    :global(html.wide-content) .settings-onboarding-heading {
      margin: 0 0 10px;
      font-size: 11px;
      letter-spacing: 0.1em;
      text-transform: uppercase;
      color: var(--text-3);
      font-weight: 700;
    }
    :global(html.wide-content) .settings-onboarding-grid {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(240px, 1fr));
      gap: 10px;
    }
    :global(html.wide-content) .settings-onboarding-card-wrap {
      position: relative;
    }
    :global(html.wide-content) .settings-onboarding-card {
      display: flex;
      align-items: center;
      gap: 12px;
      width: 100%;
      padding: 14px 16px;
      background: var(--surface-1);
      border: 1px solid var(--border);
      border-radius: var(--radius-lg);
      color: var(--text-1);
      cursor: pointer;
      text-align: left;
      transition: background var(--dur-fast, 120ms), border-color var(--dur-fast, 120ms);
    }
    :global(html.wide-content) .settings-onboarding-card:hover {
      background: var(--surface-2);
      border-color: color-mix(in srgb, var(--accent) 40%, var(--border));
    }
    :global(html.wide-content) .settings-onboarding-card:focus-visible {
      outline: 2px solid var(--accent);
      outline-offset: -2px;
    }
    :global(html.wide-content) .settings-onboarding-card :global(.material-symbols-rounded) {
      font-size: 22px;
      color: var(--accent);
      flex-shrink: 0;
    }
    :global(html.wide-content) .settings-onboarding-copy {
      display: flex;
      flex-direction: column;
      gap: 2px;
      min-width: 0;
      flex: 1;
    }
    :global(html.wide-content) .settings-onboarding-label {
      font-size: 14px;
      font-weight: 600;
      color: var(--text-1);
    }
    :global(html.wide-content) .settings-onboarding-desc {
      font-size: 12px;
      color: var(--text-3);
      line-height: 1.35;
    }
    :global(html.wide-content) .settings-onboarding-dismiss {
      position: absolute;
      top: 4px;
      right: 4px;
      background: none;
      border: none;
      color: var(--text-3);
      padding: 6px;
      border-radius: var(--radius-sm);
      cursor: pointer;
      opacity: 0;
      transition: opacity var(--dur-fast, 120ms), color var(--dur-fast, 120ms);
    }
    :global(html.wide-content) .settings-onboarding-card-wrap:hover .settings-onboarding-dismiss,
    :global(html.wide-content) .settings-onboarding-dismiss:focus-visible {
      opacity: 1;
    }
    :global(html.wide-content) .settings-onboarding-dismiss:hover {
      color: var(--text-1);
      background: var(--surface-3);
    }
    :global(html.wide-content) .settings-onboarding-dismiss :global(.material-symbols-rounded) {
      font-size: 14px;
    }
  }

  /* Half open like a book, at any width. The two-pane layout above waits for
     a desktop-sized viewport, which a foldable's inner display never reaches,
     so this turns it on from the crease instead and brings the rail with it.
     Same reasoning as the notes grid and the recipe layout. */
  :global(html.fold-book:not(.force-mobile-layout)) .settings-two-pane.fold-snap {
    display: grid;
    grid-template-columns: var(--rail-w) minmax(0, 1fr);
    gap: var(--hinge);
    align-items: start;
  }
  :global(html.fold-book:not(.force-mobile-layout)) .settings-two-pane.fold-snap .settings-nav-rail {
    display: flex;
    flex-direction: column;
    gap: 2px;
    position: sticky;
    top: calc(var(--page-top, var(--safe-top)) + 12px);
    max-height: calc(100dvh - var(--page-top, var(--safe-top)) - var(--nav-h, 0px) - var(--safe-bottom, 0px) - 24px);
    overflow-y: auto;
    padding: 10px 8px;
    background: var(--surface-1);
    border: 1px solid var(--border);
    border-radius: var(--radius-lg);
    box-sizing: border-box;
  }
  :global(html.fold-book:not(.force-mobile-layout)) .settings-two-pane.fold-snap .settings-mobile-index {
    display: none;
  }
</style>

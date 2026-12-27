<script>
  import { pastedImage } from '../../lib/paste-image.js';
  import AttachImageButton from './AttachImageButton.svelte';
  import { closeOnBack } from '../../lib/back-stack.js';
  import { onMount, onDestroy, tick } from 'svelte';
  import { writable } from 'svelte/store';
  import { fly, fade } from 'svelte/transition';
  import { cubicOut } from 'svelte/easing';
  import { _, locale } from 'svelte-i18n';
  import { dateLocale } from '../../lib/rel-time.js';
  import { portal } from '../../lib/portal.js';
  import { callAI, callAIProxy, AI_DEFAULT_MODELS } from '../../lib/aiChat.js';
  import { TOOLS, runTool, forgetToolReads } from '../../lib/aiTools.js';
  import { splitPrintedCalls, stepFrom, toolWords, traceMarkdown } from '../../lib/trace-turn.js';
  import { aiEnabled, aiEffectivelyEnabled, envLocks, aiProvider, aiApiKey, aiModel, aiBaseUrl, aiAssistantName, dateFormat, weightUnit, weeklyWorkoutGoal, quickLogEnabled, smartLogVoiceLang } from '../../stores/settings.js';

  // Voice input language from Settings; 'auto' means the device locale.
  function _resolveVoiceLang() {
    const v = smartLogVoiceLang.get();
    if (v && v !== 'auto') return v;
    return navigator.language || 'en-US';
  }
  import { currentUser } from '../../stores/auth.js';
  import { DB, localDateStr } from '../../lib/db.js';
  import { trainedDates, shiftDate, hasWorkingSet, exercisesOf } from '../../lib/trained-day.js';
  import { LtApi } from '../../lib/api.js';
  import { currentDate, todayLog, activeProgram, saveWorkout } from '../../stores/workout.js';
  import { isPlaying, currentTrack, getAudioForAnalyser } from '../../stores/player.js';
  import { showError } from '../../stores/toast.js';
  import { createToolsNotice } from '../../lib/tool-support.js';
  import { confirmDialog } from '../../stores/confirmDialog.js';
  import { parseInput as smartParse, matchExercises, mergeIntoWorkout } from '../../lib/smartLogWorkout.js';
  import SmartLogModal from '../diary/SmartLogModal.svelte';
  import TraceFaceMusic from './TraceFaceMusic.svelte';
  // TraceFaceMusic is always mounted; the `playing` prop drives a CSS
  // transition that drops the headphones onto the head when music
  // starts and slips them off when it stops. Gate on both isPlaying
  // and a non-null currentTrack as defense-in-depth, pause flips
  // isPlaying false on its own, but some stop paths only clear
  // currentTrack, so checking both keeps the overlay in sync.
  $: _headphonesOn = $isPlaying && $currentTrack != null;
  // (Component is named "Trace", the AI persona used across TraceApps.
  // Originally shipped as "LiftBot"; renamed for brand cohesion with NutriTrace.)

  let panelOpen = false;
  let messages = [];
  let input = '';
  let sending = false;
  // Says once per conversation that the model can't use tools (TraceApps/nutritrace#259).
  const toolsNotice = createToolsNotice();
  let messagesEl;
  let pendingImages = [];
  let hasUnread = false;

  $: botName = $aiAssistantName || 'Trace';

  // Derive env-lock state from the global envLocks store (populated by
  // App.svelte at startup with the Bearer token attached). Local fetch
  // here didn't carry auth and 401'd on native server mode, leaving
  // serverHasKey=false and the chat refusing to send when AI was
  // configured via env vars. Same pattern as NutriTrace rc.33 fix.
  $: serverHasKey = !!$envLocks.ai;
  // 'oai-compat' provider can run keyless against local endpoints (Ollama
  // default), so it counts as "enabled" once a base URL is configured.
  $: isEnabled = $aiEffectivelyEnabled && ($aiApiKey || serverHasKey || ($aiProvider === 'oai-compat' && $aiBaseUrl));

  onMount(async () => {
    try {
      const res = await fetch('/api/ai/history', { credentials: 'include' });
      if (res.ok) messages = await res.json();
    } catch {}
  });

  // ── Frequency visualizer ring (reacts to currently playing music) ─────────
  // Two paths feed the same `freqBars` store:
  //   1. Web Audio AnalyserNode (music tracks via the audio element)
  //   2. Native LtRadioPlayer FFT events (radio streams on Capacitor ,
  //      audio plays natively via ExoPlayer, the AnalyserNode can't see it)
  // Uses a writable store rather than `let freqBars = …`. Under Svelte 5
  // compat mode, reassigning a `let` array from inside a RAF callback
  // doesn't reliably re-trigger `{#each}`, so the bars rendered as a
  // frozen frame (looks "always at max" because the first non-zero frame
  // sticks). Stores update through `subscribe`, which is the same in
  // both Svelte 4 and 5.
  const VIZ_N = 32;
  const freqBars = writable(new Array(VIZ_N).fill(0));
  let _vizCtx = null;
  let _vizAnalyser = null;
  let _vizData = null;
  let _vizRaf = null;
  let _nativeFftUnsub = null;

  async function _setupViz() {
    // Native ExoPlayer path, radio streams on Capacitor. The audio doesn't
    // pass through the WebView's <audio> element so AnalyserNode sees
    // nothing; instead the LtRadioPlayer plugin emits real FFT data
    // captured by android.media.audiofx.Visualizer attached to the
    // ExoPlayer audio session.
    try {
      const { isAvailable, onFft } = await import('../../lib/native-player.js');
      if (isAvailable() && !_nativeFftUnsub) {
        _nativeFftUnsub = onFft(_onNativeFft);
      }
    } catch {}

    if (_vizAnalyser) {
      if (_vizCtx?.state === 'suspended') _vizCtx.resume().catch(() => {});
      if (!_vizRaf) _tickViz();
      return;
    }
    const a = getAudioForAnalyser();
    if (!a) return;
    try {
      _vizCtx = new (window.AudioContext || window.webkitAudioContext)();
      const node = _vizCtx.createMediaElementSource(a);
      _vizAnalyser = _vizCtx.createAnalyser();
      _vizAnalyser.fftSize = 64;           // 32 frequency bins
      _vizAnalyser.smoothingTimeConstant = 0.75;
      node.connect(_vizAnalyser);
      _vizAnalyser.connect(_vizCtx.destination);
      _vizData = new Uint8Array(_vizAnalyser.frequencyBinCount);
      _tickViz();
    } catch(e) {
      console.warn('[trace-viz] setup failed:', e?.message);
      _vizCtx = null; _vizAnalyser = null;
    }
  }


  function _tickViz() {
    if (!_vizAnalyser || !_vizData) { _vizRaf = null; return; }
    _vizAnalyser.getByteFrequencyData(_vizData);
    freqBars.set(Array.from(_vizData).map(v => v / 255));
    _vizRaf = requestAnimationFrame(_tickViz);
  }

  /**
   * Native FFT capture from FftAudioProcessor. Java side matches
   * Chromium's RealtimeAnalyser (fftSize=64, Blackman + window-gain
   * compensation, 1/N normalization, smoothingTimeConstant=0.75 on
   * linear magnitudes before dB, dB [-100, -30]).
   *
   * The FFT bytes are stored as a TARGET; a separate RAF loop
   * (_renderTick) eases the displayed bars toward the target every
   * frame. This decouples data updates from render updates so the ring
   * stays fluid even when the WebView's SVG render pipeline misses a
   * frame, the bars keep gliding toward the most recent FFT.
   */
  const _targetBars = new Float32Array(VIZ_N);
  const _displayBars = new Float32Array(VIZ_N);
  // RENDER_LERP at 0.08 over-dampened the Android visualizer: the Java
  // side already applies the W3C-spec 0.75 smoothing on linear magnitudes
  // BEFORE dB conversion (FftAudioProcessor.SMOOTHING), so a second lerp
  // layer of 8%/frame meant the displayed bars couldn't catch up to peaks
  // before the source decayed. The PWA path writes data directly to the
  // store with no second-layer smoothing, it relies entirely on
  // AnalyserNode's internal 0.75 STC. 0.35 keeps just enough easing to
  // hide occasional Capacitor-bridge frame drops while letting bars reach
  // ~93% of any peak within five 60Hz frames (~80ms).
  const RENDER_LERP = 0.35;
  let _renderRaf = null;

  function _onNativeFft(bins) {
    if (!bins || !bins.length) return;
    const n = Math.min(VIZ_N, bins.length);
    // bins are already Float32Array of 0..1 magnitudes (decoded by
    // _decodeFft in native-player.js, byte/255). Copy straight in.
    for (let i = 0; i < n; i++) _targetBars[i] = bins[i];
    for (let i = n; i < VIZ_N; i++) _targetBars[i] = 0;
    if (!_renderRaf) _renderTick();
  }

  function _renderTick() {
    // Lerp every bar 30% of the way toward its current target. Bars
    // settle within ~10 frames of any change. Cheaper than re-rendering
    // 32 SVG lines at the raw data rate, smoother than rendering at
    // exactly the data rate.
    const out = new Array(VIZ_N);
    let anyMoving = false;
    for (let i = 0; i < VIZ_N; i++) {
      const delta = _targetBars[i] - _displayBars[i];
      if (Math.abs(delta) > 0.001) {
        _displayBars[i] += delta * RENDER_LERP;
        anyMoving = true;
      } else if (_displayBars[i] !== _targetBars[i]) {
        _displayBars[i] = _targetBars[i];
      }
      out[i] = _displayBars[i];
    }
    freqBars.set(out);
    // Keep the loop alive as long as something's still moving OR data is
    // still arriving. _onNativeFft restarts the loop if it stops between
    // FFT frames.
    _renderRaf = anyMoving ? requestAnimationFrame(_renderTick) : null;
  }

  function _stopViz() {
    if (_vizRaf) { cancelAnimationFrame(_vizRaf); _vizRaf = null; }
    if (_renderRaf) { cancelAnimationFrame(_renderRaf); _renderRaf = null; }
    if (_nativeFftUnsub) { try { _nativeFftUnsub(); } catch {} _nativeFftUnsub = null; }
    _targetBars.fill(0);
    _displayBars.fill(0);
    freqBars.set(new Array(VIZ_N).fill(0));
  }

  $: if ($isPlaying) {
    setTimeout(_setupViz, 150);
  } else {
    _stopViz();
  }

  onDestroy(() => {
    _stopViz();
    try { _vizCtx?.close(); } catch {}
    if (typeof window !== 'undefined') window.removeEventListener('resize', _clampFab);
  });

  // ── Draggable FAB ──────────────────────────────────────────────────────────
  let fabPos = (() => {
    try {
      const pos = JSON.parse(localStorage.getItem('lt:aiFabPos') || 'null');
      if (!pos) return null;
      // Clamp to current viewport so it can't be off-screen
      pos.x = Math.max(0, Math.min(window.innerWidth - 60, pos.x));
      pos.y = Math.max(0, Math.min(window.innerHeight - 60, pos.y));
      return pos;
    } catch { return null; }
  })();

  // Re-clamp on resize
  function _clampFab() {
    if (!fabPos) return;
    fabPos = {
      x: Math.max(0, Math.min(window.innerWidth - 60, fabPos.x)),
      y: Math.max(0, Math.min(window.innerHeight - 60, fabPos.y)),
    };
  }
  if (typeof window !== 'undefined') window.addEventListener('resize', _clampFab);
  let hasDragged = false;

  $: fabStyle = fabPos
    ? `left:${fabPos.x}px; top:${fabPos.y}px; right:auto; bottom:auto;`
    : '';

  // ── Hold-to-record (Smart Log via Trace FAB) ───────────────────────────
  // Press + hold for 700ms → FAB turns red, face morphs to mic, beep +
  // (native) haptic, Web Speech API starts. Release within 100px of the
  // FAB center → commit → parse → open SmartLogModal pre-parsed.
  // Slide > 100px from center → cancel-preview (FAB greys). Release
  // there → abort. Move > 6px before 700ms → drag mode (existing behavior).
  let recordingMode = false;
  let cancelPreview = false;
  let recordingStartedAt = 0;
  const HOLD_THRESHOLD_MS = 700;
  const CANCEL_RADIUS_PX = 100;
  let holdTimer = null;
  let _fabCenterX = 0;
  let _fabCenterY = 0;
  let _commitNextTranscript = false;

  // Smart Log modal state, mounted globally from this component
  let showSmartLog = false;
  let smartLogPreParsed = null;
  let smartLogText = '';

  // Smart Log (hold to record) needs Trace itself and its own switch.
  $: smartLogAvailable = isEnabled && $quickLogEnabled;

  let _audioCtx = null;
  function _beep(frequency, durationMs) {
    try {
      if (!_audioCtx) {
        const Ctx = window.AudioContext || window.webkitAudioContext;
        if (!Ctx) return;
        _audioCtx = new Ctx();
      }
      const ctx = _audioCtx;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.frequency.value = frequency;
      osc.type = 'sine';
      const now = ctx.currentTime;
      gain.gain.setValueAtTime(0, now);
      gain.gain.linearRampToValueAtTime(0.18, now + 0.012);
      gain.gain.linearRampToValueAtTime(0, now + (durationMs / 1000));
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + (durationMs / 1000) + 0.02);
    } catch {}
  }

  function _vibrate(ms) {
    import('../../lib/haptics.js').then(m => m.haptic(ms)).catch(() => {});
  }

  async function _startRecording() {
    if (!smartLogAvailable) return;
    recordingMode = true;
    cancelPreview = false;
    recordingStartedAt = Date.now();
    _commitNextTranscript = true;
    _vibrate(30);
    _beep(1000, 80);

    // PWA: Web Speech API
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) {
      recordingMode = false;
      showError($_('common.errors.voice_unsupported'));
      return;
    }
    try {
      const rec = new SR();
      rec.continuous = false;
      rec.interimResults = false;
      rec.lang = _resolveVoiceLang();
      rec.onresult = async (e) => {
        if (!_commitNextTranscript) return;
        const transcript = e.results[0]?.[0]?.transcript || '';
        if (transcript) await _processTranscript(transcript);
        else showError($_('trace_ai.not_heard'));
      };
      rec.onerror = (e) => {
        if (_commitNextTranscript) showError($_('trace_ai.voice_error', { values: { reason: e.error || $_('trace_ai.voice_unknown') } }));
      };
      window.__traceHoldRec = rec;
      rec.start();
    } catch (e) {
      recordingMode = false;
      showError($_('trace_ai.mic_error', { values: { reason: e.message } }));
    }
  }

  function _stopRecording(commit) {
    if (!recordingMode) return;
    recordingMode = false;
    cancelPreview = false;
    if (!commit) _commitNextTranscript = false;
    _vibrate(15);
    _beep(commit ? 600 : 350, 80);
    if (window.__traceHoldRec) {
      try { commit ? window.__traceHoldRec.stop() : window.__traceHoldRec.abort(); } catch {}
      window.__traceHoldRec = null;
    }
  }

  async function _processTranscript(text) {
    if (!text?.trim()) return;
    smartLogText = text;
    try {
      const parsed = await smartParse(text);
      if (!parsed.exercises?.length) {
        showError($_('trace_ai.no_exercises_in', { values: { text } }));
        return;
      }
      smartLogPreParsed = await matchExercises(parsed);
      showSmartLog = true;
    } catch (e) {
      showError($_('trace_ai.smart_log_failed', { values: { reason: e.message || $_('trace_ai.smart_log_unknown') } }));
    }
  }

  async function handleSmartLogSave(mergedExercises) {
    await saveWorkout($currentDate, { ...($todayLog || {}), exercises: mergedExercises });
    // Reset pre-parsed state so next open reverts to normal modal mode
    smartLogPreParsed = null;
    smartLogText = '';
  }

  function startDrag(e) {
    hasDragged = false;
    const startX = e.clientX;
    const startY = e.clientY;
    const baseX = fabPos ? fabPos.x : window.innerWidth  - 76;
    const baseY = fabPos ? fabPos.y : window.innerHeight - 160;

    // Capture FAB center for cancel-preview distance calc
    const fabEl = e.currentTarget;
    if (fabEl?.getBoundingClientRect) {
      const r = fabEl.getBoundingClientRect();
      _fabCenterX = r.left + r.width / 2;
      _fabCenterY = r.top + r.height / 2;
    }

    // Start hold-to-record timer in parallel with drag detection
    if (smartLogAvailable && !panelOpen) {
      holdTimer = setTimeout(() => {
        if (!hasDragged) _startRecording();
      }, HOLD_THRESHOLD_MS);
    }

    function move(ev) {
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;
      // Enter drag mode only if moved BEFORE recording started
      if (!recordingMode && !hasDragged && (Math.abs(dx) > 6 || Math.abs(dy) > 6)) {
        hasDragged = true;
        if (holdTimer) { clearTimeout(holdTimer); holdTimer = null; }
      }
      if (hasDragged) {
        fabPos = {
          x: Math.max(8, Math.min(window.innerWidth  - 64, baseX + dx)),
          y: Math.max(8, Math.min(window.innerHeight - 64, baseY + dy)),
        };
        return;
      }
      // While recording, check distance from FAB center for cancel preview
      if (recordingMode) {
        const fdx = ev.clientX - _fabCenterX;
        const fdy = ev.clientY - _fabCenterY;
        const dist = Math.sqrt(fdx * fdx + fdy * fdy);
        const shouldCancel = dist > CANCEL_RADIUS_PX;
        if (shouldCancel !== cancelPreview) {
          cancelPreview = shouldCancel;
          if (shouldCancel) _vibrate(10);
        }
      }
    }
    function up() {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', cancel);
      if (holdTimer) { clearTimeout(holdTimer); holdTimer = null; }
      if (hasDragged) {
        localStorage.setItem('lt:aiFabPos', JSON.stringify(fabPos));
      } else if (recordingMode) {
        _stopRecording(!cancelPreview);
      }
    }
    function cancel() {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', cancel);
      if (holdTimer) { clearTimeout(holdTimer); holdTimer = null; }
      if (recordingMode) _stopRecording(false);
    }
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', cancel);
  }

  function handleFabClick() {
    // Tap opens chat. Suppress when a recording gesture just ran.
    if (hasDragged || recordingMode) return;
    panelOpen = !panelOpen;
    if (panelOpen) hasUnread = false;
  }

  // ── Image attachment ───────────────────────────────────────────────────────
  // From the shared attach button: an array of image Files (several from
  // the gallery, so progress shots can be compared).
  async function handleFiles(files) {
    for (const f of files) {
      if (!f.type.startsWith('image/')) continue;
      const dataUrl = await fileToDataUrl(f);
      pendingImages = [...pendingImages, { dataUrl, mediaType: f.type }];
    }
  }
  // A pasted screenshot attaches like the image button (lib/paste-image.js).
  function onPaste(e) {
    if (sending) return;
    const file = pastedImage(e.clipboardData);
    if (!file) return;
    e.preventDefault();
    handleFiles([file]);
  }
  function fileToDataUrl(file) {
    return new Promise((res, rej) => {
      const r = new FileReader();
      r.onload  = () => res(r.result);
      r.onerror = rej;
      r.readAsDataURL(file);
    });
  }
  function removeImage(i) {
    pendingImages = pendingImages.filter((_, idx) => idx !== i);
  }

  // ── Auto-scroll ────────────────────────────────────────────────────────────
  function scrollBottom(instant = false) {
    if (messagesEl) messagesEl.scrollTo({ top: messagesEl.scrollHeight, behavior: instant ? 'instant' : 'smooth' });
  }

  // ── Quick asks ─────────────────────────────────────────────────────────────
  $: QUICK_ASKS = [
    $_('trace_ai.quick.workout'),
    $_('trace_ai.quick.warm_up'),
    $_('trace_ai.quick.overload'),
    $_('trace_ai.quick.plateau'),
  ];
  function quickAsk(q) { input = q; send(); }

  // ── Workout plan extraction ────────────────────────────────────────────────
  // System prompt teaches Trace to format generated workouts as a single
  // `PLAN: ...` line in Smart-Add syntax. After every assistant reply we
  // scan for that line; if present, the message gets an "Use This Workout"
  // button that hands the plan text to the existing Smart-Add parser →
  // matcher → SmartLogModal flow. Zero new modals, just plumbing.
  const PLAN_RX = /^\s*PLAN:\s*(.+)$/im;
  function _extractPlan(content) {
    if (!content) return null;
    const text = typeof content === 'string'
      ? content
      : (Array.isArray(content) ? content.map(p => p?.text || '').join(' ') : '');
    const m = text.match(PLAN_RX);
    return m ? m[1].trim() : null;
  }
  async function useGeneratedPlan(planText) {
    if (!planText) return;
    await _processTranscript(planText);
  }

  // ── Time formatting ────────────────────────────────────────────────────────
  function fmtTime(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    if (isNaN(d)) return '';
    const now = new Date();
    const timeStr = d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
    if (d.toDateString() === now.toDateString()) return timeStr;
    const dateStr = d.toLocaleDateString(dateLocale($locale), { month: 'short', day: 'numeric' });
    return `${dateStr} · ${timeStr}`;
  }

  // ── Send ───────────────────────────────────────────────────────────────────
  /** USER PROFILE block for the system prompt, always-available context
   *  so Trace can answer "what's my name / age / gender" without a tool
   *  round-trip and won't hallucinate substitutes. Pulls from $currentUser
   *  first (server-backed) and falls back to the wizard-written settings
   *  (single-user / native standalone). */
  function buildUserProfile() {
    const u = $currentUser || {};
    const _nick   = (u.nickname || '').trim() || (DB.getSetting('localUserNickname', '') || '').trim();
    const _full   = (u.full_name || '').trim() || (DB.getSetting('localUserName', '') || '').trim();
    const _name   = (_full && _full !== 'Local User') ? _full : '';
    const _dob    = u.birthday || DB.getSetting('dob', '') || '';
    const _gender = u.gender   || DB.getSetting('gender', '') || '';
    let _age = null;
    if (_dob) {
      const ms = Date.now() - new Date(_dob).getTime();
      const a  = Math.floor(ms / (365.25 * 24 * 3600 * 1000));
      if (a > 0 && a < 130) _age = a;
    }
    const bits = [];
    if (_name)              bits.push(`name: ${_name}`);
    if (_nick && _nick !== _name) bits.push(`nickname: ${_nick}`);
    if (_age != null)       bits.push(`age: ${_age}`);
    if (_dob)               bits.push(`dob: ${_dob}`);
    if (_gender)            bits.push(`gender: ${_gender}`);
    return bits.join(', ');
  }

  // Context trimmed 2026-07-27: Trace now uses tool-use for live data (see aiTools.js).
  // Only stable + never-would-fetch-on-demand values stay in the prompt. The full workout
  // history, PRs, body-stat trends, weekly frequency, muscle recovery, and full active-program
  // template that this function used to build are all reachable through tools now, so the
  // model fetches on demand instead of paying tokens per turn.
  async function buildContext() {
    const parts = [];
    if ($activeProgram?.name) parts.push(`Active program: ${$activeProgram.name}`);
    try {
      const wRes = await fetch('/api/workout/recent?limit=14', { credentials: 'include' });
      if (wRes.ok) {
        const recent = await wRes.json();
        // The last seven days, today included, counted by the trained-day
        // rule every screen uses (src/lib/trained-day.js).
        const today = localDateStr();
        const from = shiftDate(today, -6);
        const cardioOn = !!DB.getSetting('cardioEnabled', false);
        const cardio = cardioOn ? await LtApi.listCardio(from, today).catch(() => []) : [];
        const trained = trainedDates({ workouts: recent || [], cardio, cardioOn });
        const daysCovered = [...trained].filter(d => d >= from && d <= today).length;
        const withWork = (recent || []).filter(r => hasWorkingSet(exercisesOf(r)));
        let line = `Trained on ${daysCovered} of the last 7 days.`;
        // Excused days in the same window (issue #121), with their reasons,
        // so a week off for an injury isn't read as a lapse.
        const excused = (await LtApi.listExcusedDays().catch(() => []))
          .filter(e => e.date >= from && e.date <= today && !trained.has(e.date));
        if (excused.length) line += ` Excused (couldn't train): ${excused.length} of them (${[...new Set(excused.map(e => e.reason))].join(', ')}).`;
        const last = withWork[0];
        if (last) {
          const lastDate = new Date(last.date + 'T12:00:00');
          const ref = new Date($currentDate + 'T12:00:00');
          const daysAgo = Math.max(0, Math.round((ref - lastDate) / (24 * 3600 * 1000)));
          const when = daysAgo === 0 ? 'today' : daysAgo === 1 ? 'yesterday' : `${daysAgo} days ago`;
          const name = last.name ? ` (${last.name})` : '';
          line += ` Last session: ${when}${name}.`;
        } else {
          line += ' No completed sets in the window.';
        }
        parts.push(line);
      }
    } catch {}
    return parts.length ? '\n' + parts.join('\n') : '';
  }

  async function send() {
    if ((!input.trim() && pendingImages.length === 0) || sending) return;
    const text = input.trim();
    input = '';

    let content;
    if (pendingImages.length > 0) {
      content = [
        ...pendingImages.map(img => ({ type: 'image', dataUrl: img.dataUrl })),
        ...(text ? [{ type: 'text', text }] : [{ type: 'text', text: 'Please look at this.' }]),
      ];
    } else {
      content = text;
    }

    const userMsg = { role: 'user', content, time: new Date().toISOString() };
    messages = [...messages, userMsg];
    pendingImages = [];
    sending = true;
    await tick();
    scrollBottom();

    fetch('/api/ai/history', {
      method: 'POST', credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(userMsg),
    }).catch(() => {});

    // Each tool this turn ran, shown under the reply (from cooktrace#115).
    const steps = [];
    try {
      const ctx = await buildContext();
      const profile = buildUserProfile();
      // Context trimmed 2026-07-27: Trace now uses tool-use for live data (see aiTools.js).
      // Only stable + never-would-fetch-on-demand values stay in the prompt.
      // The real date, not the date the diary happens to be showing (issue #92):
      // telling the model "today" is a browsed-to day last month is exactly
      // how it ends up querying the wrong period.
      const _realNow = new Date();
      const _realToday = _realNow.toLocaleDateString('sv-SE');
      const _realDow = _realNow.toLocaleDateString(undefined, { weekday: 'long' });
      const systemPrompt = `You are ${botName}, an AI weightlifting coach inside LiftTrace.

Style: concise, practical, encouraging. Simple language. Give specific cues on form questions. Keep replies under 200 words unless the user asks for more detail. The user tracks weight in ${$weightUnit}. Weekly workout goal: ${$weeklyWorkoutGoal}/week.

Today is ${_realDow}, ${_realToday}.${$currentDate !== _realToday ? ` The diary is currently open on ${$currentDate}; use that date when the user says "this workout" or "log this".` : ''}

Dates: only pass date_from, date_to or date when the user named a specific date or period. Otherwise leave them out so the tool defaults apply. Never guess a year. If a tool result carries a note saying your dates found nothing, believe the note and use its results; do not tell the user the data is missing.

USER PROFILE (facts about the user, not numbers to hallucinate around; when asked "what's my name / age / gender", answer directly from this block; don't say you don't know):
${profile || '(no profile data set yet; if the user asks about their name, age, or gender, politely tell them to fill it in via Settings, My Profile)'}
${ctx}

You have live tools for everything else. Prefer a tool call over guessing:
- Reads: get_workouts, get_workout, get_exercises, get_exercise, get_programs, get_program, get_active_program, get_prs, get_body_stats, get_progress_photos, get_cardio, get_stats_overview, get_coach_prescription.
- Writes: log_workout, add_exercise_to_diary, log_set, log_body_stat, log_cardio, start_workout_from_template, set_active_program, add_coach_prescription (coaches only).
To go through a long stretch of training (every workout this year, all PRs), page through get_workouts or get_prs with offset until complete is true, and say whether you covered everything.

Before generating a workout, fetch what matters: get_coach_prescription (a trainer may have set today's session; when its status is "pending" the user hasn't accepted it yet, so say they can Accept or Decline it on the Diary and don't load it for them), get_active_program if the user has one, and get_workouts for the last few days if you need recovery context. Prescribe weights at about 70-80% of the user's recent top sets for that lift; default to "BW" for bodyweight movements they've used before.

Timed exercises (plank, wall sit, dead hang) are logged by duration, not reps: tool results show them with duration_sec, and log_set / log_workout take duration_sec in seconds instead of reps. A hold timed per side (side plank) carries duration_l_sec and duration_r_sec, and duration_sec is then the shorter side. Distance exercises (rower, SkiErg, sled, carries, runs) are logged by distance_m in meters and calorie exercises (air bikes) by calories, the same way; convert km, miles or yards to meters before sending, and say distances back in the unit the user used. Never report a hold's seconds, a distance or calories as reps.

Cardio is logged in its own table and does NOT appear in get_workouts (get_stats_overview counts a cardio day as a day trained while cardio is on, but has no sessions). Call get_cardio before commenting on weekly training load, conditioning or recovery, and use log_cardio (not log_workout) for runs, rides, rows and walks.

The user can mark a day excused when they couldn't train (injury, illness, appointment, other). Each excused day comes off that week's goal, so never call an excused day or week missed or a lapse; call get_excused_days before judging a gap, and be supportive about the reason.

get_progress_photos returns dates, counts and the weight logged that day, never image content. You cannot see a user's progress photos. If they want your eyes on one, ask them to attach it to a message.

Data annotations you may see in tool results: "225lbs×5 @8" carries an RPE 6-10 suffix (higher = closer to failure); rising RPE on the same load across sessions signals accumulating fatigue and suggests a deload. Warm-up sets are already excluded from volume and PR counts.

Workout format: after any workout you prescribe, add ONE plain text line beginning with the literal token "PLAN:" (no markdown, no code fences, no asterisks) in comma-separated Smart-Add syntax:
  PLAN: <exercise> <sets>x<reps> @ <weight><unit>, <exercise> <sets>x<reps> @ <weight><unit>, ...
Examples:
  PLAN: bench press 3x5 @ 185lbs, OHP 3x8 @ 95lbs, dips 3x10 @ BW, tricep pushdown 3x12 @ 50lbs
  PLAN: squat 5x5 @ 225lbs, RDL 3x8 @ 185lbs, leg press 3x12 @ 270lbs, calf raise 4x15 @ BW
  PLAN: deadlift 3x5 @ 315lbs, plank 3x60s @ BW, farmer carry 3x40s @ 70lbs
Timed exercises (planks, holds, carries) take a duration with an "s" suffix in place of reps, as in the last example.

Follow the PLAN line with a SHORT rationale (1-3 sentences) explaining the choices. The app surfaces a one-tap "Use This Workout" button under any reply containing a PLAN line, so the line MUST be parseable Smart-Add syntax. For general questions (form, recovery, programming theory) DO NOT include a PLAN line; only emit one when the user is actually asking for a session to perform.

To act, call the tool. Never write a tool call or tool syntax into your reply as text: nothing runs that way. If something can't be done with your tools, say so plainly.`;

      const apiMessages = messages
        .filter(m => m.role === 'user' || m.role === 'assistant')
        .slice(-20);

      let reply;
      // OpenAI-compatible endpoints (Ollama etc.) can run keyless, gate on
      // either an API key OR an oai-compat config. Otherwise fall through
      // to the server-proxy path (env-locked install).
      const hasClientConfig = $aiApiKey || ($aiProvider === 'oai-compat' && $aiBaseUrl);
      // The model can't use tools and answered without them: a note in the
      // conversation says so, once (TraceApps/nutritrace#259). routed: the
      // gateway picked a model for this request that can't, another may.
      let toolsNote = null;
      const onToolsUnsupported = ({ routed } = {}) => {
        toolsNote = routed ? 'trace_ai.tools_unsupported_routed'
          : hasClientConfig ? 'trace_ai.tools_unsupported' : 'trace_ai.tools_unsupported_server';
      };
      forgetToolReads();
      const runAndNote = async (name, args) => {
        try { const r = await runTool(name, args); steps.push(stepFrom(name, r)); return r; }
        catch (e) { steps.push(stepFrom(name, { error: e?.message || String(e) })); throw e; }
      };
      if (hasClientConfig) {
        reply = await callAI({
          provider: $aiProvider,
          apiKey: $aiApiKey,
          model: $aiModel || AI_DEFAULT_MODELS[$aiProvider],
          baseUrl: $aiBaseUrl || undefined,
          messages: apiMessages,
          systemPrompt,
          tools: TOOLS,
          onToolCall: runAndNote,
          onToolsUnsupported,
        });
      } else {
        reply = await callAIProxy({
          messages: apiMessages,
          systemPrompt,
          tools: TOOLS,
          onToolCall: runAndNote,
          onToolsUnsupported,
        });
      }

      // No words: said as an error, never shown or saved as a blank answer
      // (TraceApps/nutritrace#286).
      if (!String(reply ?? '').trim()) throw new Error($_('trace_reply.stopped_empty'));
      // A tool call the model wrote out as text ran nothing: taken out, and
      // a reply that was only that says so.
      const { text: said, printed } = splitPrintedCalls(String(reply), TOOLS.map(t => t.name));
      const aMsg = { role: 'assistant', content: said || $_('trace_turn.printed_only'), time: new Date().toISOString() };
      const shown = { ...aMsg, steps, printed: printed.length ? printed : null, printedOnly: !said };
      messages = [...messages, shown];
      if (toolsNote) messages = toolsNotice.add(messages, $_(toolsNote));

      if (!panelOpen) hasUnread = true;

      fetch('/api/ai/history', {
        method: 'POST', credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(aMsg),
      }).catch(() => {});
    } catch(e) {
      // Steps it took before failing (writes included) stay visible with the error.
      messages = [...messages, { role: 'assistant', content: $_('trace_ai.sorry', { values: { error: e.message } }), time: new Date().toISOString(), steps, printedOnly: true }];
    }

    sending = false;
    await tick();
    scrollBottom();
  }

  async function clearHistory() {
    if (!await confirmDialog({
      title: $_('trace.clear_confirm_title'),
      message: $_('trace.clear_confirm_message'),
      confirmText: $_('trace.clear_confirm_ok'),
      dangerous: true,
    })) return;
    messages = [];
    toolsNotice.reset();
    fetch('/api/ai/history', { method: 'DELETE', credentials: 'include' }).catch(() => {});
  }

  function onKey(e) {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); }
  }

  // Render helpers
  // markdown-it loads lazily (own chunk via dynamic import) the first time
  // the open panel has an assistant message to show; users who never open
  // Trace don't pay the bundle cost. Until it resolves, assistant bubbles
  // fall back to the plain-text branch below, then re-render when `md` lands.
  // html: false keeps model output from injecting markup through {@html};
  // breaks: true keeps single newlines as line breaks, like pre-wrap did.
  let md = null;
  let mdLoading = null;
  function loadMd() {
    if (mdLoading) return;
    mdLoading = import('markdown-it').then(mod => {
      md = traceMarkdown(mod.default);
    }).catch(() => { mdLoading = null; }); // chunk fetch failed; retry on next trigger
  }
  $: if (panelOpen && messages.some(m => m.role === 'assistant' && getText(m.content))) loadMd();
  function getText(content) {
    if (typeof content === 'string') return content;
    return content.filter(p => p.type === 'text').map(p => p.text).join('\n');
  }
  function getImages(content) {
    if (typeof content === 'string') return [];
    return content.filter(p => p.type === 'image');
  }
</script>

{#if isEnabled}
  <div use:portal>
    <!-- ── FAB ────────────────────────────────────────────────────────────── -->
    <!-- svelte-ignore a11y-no-static-element-interactions -->
    <div
      class="lb-fab"
      class:panel-open={panelOpen}
      class:has-unread={hasUnread}
      class:recording={recordingMode}
      class:cancel-preview={cancelPreview}
      style={fabStyle}
      on:pointerdown={startDrag}
      data-no-pull-sync
      on:click={handleFabClick}
      on:keydown={e => e.key === 'Enter' && handleFabClick()}
      role="button"
      tabindex="0"
      aria-label={$_('trace.fab_label')}
      title={$_('trace.fab_tooltip')}
    >
      {#if $isPlaying && !recordingMode}
        <svg class="lb-viz-ring" viewBox="0 0 128 128" aria-hidden="true" transition:fade={{ duration: 400 }}>
          <defs>
            <filter id="lb-viz-glow" x="-60%" y="-60%" width="220%" height="220%">
              <feGaussianBlur in="SourceGraphic" stdDeviation="1.8" result="blur" />
              <feMerge><feMergeNode in="blur" /><feMergeNode in="SourceGraphic" /></feMerge>
            </filter>
          </defs>
          <g filter="url(#lb-viz-glow)">
            {#each $freqBars as v, i}
              {@const angle = (i / VIZ_N) * Math.PI * 2 - Math.PI / 2}
              {@const r1 = 34}
              {@const barLen = v * 20}
              {#if barLen > 0.5}
                <line
                  x1={64 + r1 * Math.cos(angle)}
                  y1={64 + r1 * Math.sin(angle)}
                  x2={64 + (r1 + barLen) * Math.cos(angle)}
                  y2={64 + (r1 + barLen) * Math.sin(angle)}
                  stroke="currentColor"
                  stroke-width="2.5"
                  stroke-linecap="round"
                  opacity={0.3 + v * 0.7}
                />
              {/if}
            {/each}
          </g>
        </svg>
      {/if}
      {#if recordingMode}
        <span class="material-symbols-rounded" style="font-size:30px;color:#fff;position:relative;z-index:1">mic</span>
      {:else if panelOpen}
        <span class="material-symbols-rounded" style="font-size:26px;position:relative;z-index:1">close</span>
      {:else}
        <div class="fab-robot-wrap"><TraceFaceMusic size={38} playing={_headphonesOn} /></div>
      {/if}
      {#if hasUnread && !panelOpen && !recordingMode}
        <div class="lb-badge" transition:fade={{ duration: 120 }}></div>
      {/if}
    </div>

    {#if recordingMode}
      <div class="lb-record-hint" transition:fade={{ duration: 140 }}>
        {cancelPreview ? $_('trace_ai.release_cancel') : $_('trace_ai.release_log')}
      </div>
    {/if}

    <!-- ── Panel ──────────────────────────────────────────────────────────── -->
    {#if panelOpen}
      <!-- svelte-ignore a11y-no-static-element-interactions -->
      <div class="lb-backdrop" transition:fade={{ duration: 200 }} on:click={() => panelOpen = false} use:closeOnBack={() => panelOpen = false}></div>
      <aside
        class="lb-panel"
        transition:fly={{ y: 600, duration: 320, easing: cubicOut }}
      >
        <div class="lb-drag-handle"></div>

        <div class="lb-header">
          <div class="lb-header-brand">
            <div class="lb-avatar">
              <TraceFaceMusic size={28} playing={_headphonesOn} />
            </div>
            <div>
              <div class="lb-header-name">{botName}</div>
              <div class="lb-header-sub">{$_('trace_ai.ai_coach')}</div>
            </div>
          </div>
          <div class="lb-header-actions">
            <button class="lb-hdr-btn" on:click={clearHistory} title={$_('trace.clear_conversation')}>
              <span class="material-symbols-rounded">delete_sweep</span>
            </button>
            <button class="lb-hdr-btn" on:click={() => panelOpen = false} title={$_('common.close')}>
              <span class="material-symbols-rounded">close</span>
            </button>
          </div>
        </div>

        <div class="lb-messages" bind:this={messagesEl}>
          {#if messages.length === 0}
            <div class="lb-welcome">
              <div class="lb-welcome-avatar">
                <TraceFaceMusic size={52} playing={_headphonesOn} />
              </div>
              <div class="lb-welcome-name">{botName}</div>
              <p class="lb-welcome-desc">{$_('trace_ai.welcome')}</p>
              <div class="lb-chips">
                {#each QUICK_ASKS as q}
                  <button class="lb-chip" on:click={() => quickAsk(q)}>{q}</button>
                {/each}
              </div>
            </div>
          {/if}

          {#each messages as msg}
            {@const plan = msg.role === 'assistant' ? _extractPlan(msg.content) : null}
            {#if msg.role === 'note'}
              <div class="lb-note" role="status">
                <span class="material-symbols-rounded">info</span>
                <span>{msg.content}</span>
              </div>
            {:else}
            <div class="lb-msg" class:user={msg.role === 'user'}>
              {#if msg.role === 'assistant'}
                <div class="lb-msg-avatar">
                  <TraceFaceMusic size={22} playing={_headphonesOn} />
                </div>
              {/if}
              <div class="lb-msg-body">
                <!-- No spaces between the parts: the bubble is pre-wrap, so they would show. -->
                <div class="lb-bubble">{#each getImages(msg.content) as img}<img class="lb-msg-img" src={img.dataUrl} alt={$_('trace_ai.attachment_alt')} />{/each}{#if getText(msg.content)}{#if msg.role === 'assistant' && md && !msg.printedOnly}<div class="lb-md">{@html md.render(getText(msg.content))}</div>{:else}{getText(msg.content)}{/if}{/if}</div>
                {#if msg.role === 'assistant' && (msg.steps?.length || (msg.printed && !msg.printedOnly))}
                  <!-- The steps this reply took (from cooktrace#115), each with how it went. -->
                  <ul class="turn-steps">
                    {#each msg.steps || [] as st}
                      <li class="turn-step" class:failed={!st.ok} title={st.error || ''}>
                        <span class="material-symbols-rounded" aria-hidden="true">{st.ok ? 'check_circle' : 'error'}</span>
                        <span>{$_(`trace_steps.${st.name}`, { default: toolWords(st.name) })}{#if st.ok && st.count != null && st.count > 0}{' · '}{$_('trace_turn.count', { values: { count: st.count } })}{/if}{#if st.failed}{' · '}{$_('trace_turn.some_failed', { values: { count: st.failed } })}{/if}{#if !st.ok}{' · '}{$_('trace_turn.failed')}{/if}</span>
                      </li>
                    {/each}
                    {#if msg.printed && !msg.printedOnly}
                      <li class="turn-step printed"><span class="material-symbols-rounded" aria-hidden="true">info</span><span>{$_('trace_turn.printed_some')}</span></li>
                    {/if}
                  </ul>
                {/if}
                {#if plan}
                  <button class="lb-plan-apply" on:click={() => useGeneratedPlan(plan)}>
                    <span class="material-symbols-rounded">fitness_center</span>
                    {$_('trace_ai.use_workout')}
                  </button>
                {/if}
                {#if msg.time}
                  <span class="lb-time">{fmtTime(msg.time)}</span>
                {/if}
              </div>
            </div>
            {/if}
          {/each}

          {#if sending}
            <div class="lb-msg">
              <div class="lb-msg-avatar">
                <TraceFaceMusic size={22} playing={_headphonesOn} />
              </div>
              <div class="lb-msg-body">
                <div class="lb-bubble lb-typing">
                  <span class="lb-dot"></span>
                  <span class="lb-dot"></span>
                  <span class="lb-dot"></span>
                </div>
              </div>
            </div>
          {/if}
        </div>

        {#if pendingImages.length > 0}
          <div class="lb-img-preview">
            {#each pendingImages as img, i}
              <div class="lb-preview-thumb">
                <img src={img.dataUrl} alt="" />
                <button class="lb-img-remove" on:click={() => removeImage(i)}>
                  <span class="material-symbols-rounded" style="font-size:14px">close</span>
                </button>
              </div>
            {/each}
          </div>
        {/if}

        <div class="lb-input-bar">
          <AttachImageButton multiple title={$_('trace.attach_image')}
            on:files={e => handleFiles(e.detail)} />
          <textarea
            class="lb-textarea"
            rows="1"
            bind:value={input}
            on:keydown={onKey}
            on:paste={onPaste}
            placeholder={$_('trace.ask_placeholder')}
            disabled={sending}
          ></textarea>
          <button
            class="lb-send-btn"
            on:click={send}
            disabled={sending || (!input.trim() && pendingImages.length === 0)}
          >
            <span class="material-symbols-rounded" style="font-size:20px">send</span>
          </button>
        </div>
      </aside>
    {/if}
  </div>
{/if}

<!-- Smart Log modal, opens when a hold-to-record gesture produces parsed items -->
<SmartLogModal
  bind:open={showSmartLog}
  date={$currentDate}
  existingLog={$todayLog}
  preParsedMatches={smartLogPreParsed}
  preParsedSourceText={smartLogText}
  onSave={handleSmartLogSave}
/>

<style>
  /* ═══ FAB ═══════════════════════════════════════════════════════════════ */
  .lb-fab {
    position: fixed;
    right: 20px;
    bottom: calc(var(--nav-h) + var(--safe-bottom, 0px) + 20px);
    width: 60px; height: 60px;
    border-radius: 50%;
    background: linear-gradient(135deg, var(--accent), var(--accent-2, var(--accent)));
    background-size: 300% 300%;
    animation: lb-gradient-shift 8s ease infinite, lb-ring-pulse 2.6s ease-in-out infinite;
    color: var(--accent-text, #fff);
    border: 1px solid rgba(255,255,255,0.25);
    cursor: pointer;
    /* Below the lowest sheet (99) and above the bottom bar (50), so the
       button never draws over an open sheet or dialog. Same as NutriTrace #233. */
    z-index: 80;
    display: flex; align-items: center; justify-content: center;
    box-shadow: 0 8px 32px rgba(0,0,0,0.35);
    backdrop-filter: blur(12px);
    transition: transform 0.18s ease, box-shadow 0.18s ease;
    touch-action: none;
    user-select: none;
    -webkit-user-select: none;
  }
  /* Glass highlight */
  .lb-fab::before {
    content: '';
    position: absolute; inset: 0;
    border-radius: 50%;
    background: radial-gradient(circle at 30% 25%, rgba(255,255,255,0.28), transparent 55%);
    pointer-events: none;
  }
  .lb-fab:hover {
    transform: scale(1.08);
    box-shadow: 0 8px 32px rgba(0,0,0,0.45), 0 0 0 8px var(--accent-dim);
  }
  .lb-fab:active    { transform: scale(0.94); }
  .lb-fab.panel-open { animation: lb-gradient-shift 8s ease infinite; }
  .lb-fab.recording {
    background: var(--danger, #FF5C5C);
    animation: lb-record-pulse 1.2s ease-in-out infinite;
    box-shadow: 0 0 24px color-mix(in srgb, var(--danger) 70%, transparent);
  }
  .lb-fab.recording.cancel-preview {
    background: var(--text-3);
    animation: none;
    opacity: 0.6;
    box-shadow: none;
  }
  @keyframes lb-record-pulse {
    0%, 100% { transform: scale(1); }
    50%      { transform: scale(1.08); }
  }
  .lb-record-hint {
    position: fixed;
    right: 20px;
    bottom: calc(var(--nav-h) + var(--safe-bottom, 0px) + 88px);
    padding: 8px 14px;
    background: var(--surface-1);
    border: 1px solid var(--border);
    border-radius: var(--radius-full);
    font-size: 12px; font-weight: 600; color: var(--text-1);
    box-shadow: 0 4px 16px rgba(0,0,0,0.3);
    pointer-events: none;
    z-index: 99;
    white-space: nowrap;
  }

  @keyframes lb-gradient-shift {
    0%   { background-position: 0% 50%; }
    50%  { background-position: 100% 50%; }
    100% { background-position: 0% 50%; }
  }
  @keyframes lb-ring-pulse {
    0%   { box-shadow: 0 8px 32px rgba(0,0,0,0.35), 0 0 0 0   transparent; }
    50%  { box-shadow: 0 8px 32px rgba(0,0,0,0.35), 0 0 0 16px var(--accent-dim); }
    100% { box-shadow: 0 8px 32px rgba(0,0,0,0.35), 0 0 0 0   transparent; }
  }

  /* Frequency visualizer ring, radiates outward from the FAB edge */
  .lb-viz-ring {
    position: absolute;
    top: -34px; left: -34px; right: -34px; bottom: -34px;
    pointer-events: none;
    z-index: 0;
    overflow: visible;
    color: var(--accent);
  }

  /* FAB robot wrapper */
  .fab-robot-wrap { display: flex; align-items: center; justify-content: center; position: relative; z-index: 1; }

  /* Unread badge */
  .lb-badge {
    position: absolute; top: 3px; right: 3px;
    width: 13px; height: 13px;
    border-radius: 50%;
    background: var(--danger);
    border: 2px solid var(--bg);
    animation: lb-badge-pulse 2s ease-in-out infinite;
  }
  @keyframes lb-badge-pulse { 0%, 100% { transform: scale(1); } 50% { transform: scale(1.2); } }

  @media (prefers-reduced-motion: reduce) {
    .lb-fab, .lb-arm, .lb-eye, .lb-badge { animation: none !important; transform: none !important; }
  }

  /* ═══ Backdrop ══════════════════════════════════════════════════════════ */
  .lb-backdrop {
    position: fixed; inset: 0;
    background: rgba(0,0,0,0.5);
    backdrop-filter: blur(4px);
    z-index: 440;
  }
  @media (min-width: 769px) {
    .lb-backdrop { display: none; }
  }

  /* ═══ Panel ═════════════════════════════════════════════════════════════ */
  .lb-panel {
    position: fixed;
    bottom: 0; left: 0; right: 0;
    height: 88vh;
    background: var(--surface-1);
    border-top: 1px solid var(--border);
    border-radius: 20px 20px 0 0;
    z-index: 450;
    display: flex; flex-direction: column;
    box-shadow: 0 -8px 40px rgba(0,0,0,0.4);
    padding-bottom: var(--safe-bottom, 0px);
    overflow: hidden;
  }
  @media (min-width: 769px) {
    .lb-panel {
      position: fixed;
      right: 24px;
      bottom: calc(var(--nav-h, 0px) + var(--safe-bottom, 0px) + 96px);
      left: auto; top: auto;
      width: 420px;
      height: min(640px, 80vh);
      border: 1px solid var(--border);
      border-radius: 16px;
      box-shadow: 0 12px 48px rgba(0,0,0,0.45);
      padding-bottom: 0;
    }
  }

  .lb-drag-handle {
    width: 40px; height: 4px;
    border-radius: 2px;
    background: var(--text-3);
    opacity: 0.4;
    margin: 8px auto 4px;
  }
  @media (min-width: 769px) {
    .lb-drag-handle { display: none; }
  }

  /* ── Header ─────────────────────────────────────────────────────────── */
  .lb-header {
    display: flex; align-items: center; justify-content: space-between;
    padding: 14px 16px;
    background: linear-gradient(135deg, var(--accent-dim), transparent);
    border-bottom: 1px solid var(--border);
    flex-shrink: 0;
  }
  .lb-header-brand { display: flex; align-items: center; gap: 12px; }
  .lb-avatar {
    width: 40px; height: 40px; border-radius: 50%;
    background: var(--accent-dim);
    color: var(--accent);
    display: flex; align-items: center; justify-content: center;
    flex-shrink: 0;
  }
  .lb-header-name { font-size: 15px; font-weight: 700; color: var(--text-1); }
  .lb-header-sub  { font-size: 11px; color: var(--text-3); margin-top: 1px; }
  .lb-header-actions { display: flex; gap: 4px; }
  .lb-hdr-btn {
    width: 36px; height: 36px; border-radius: 50%;
    background: none; border: none; cursor: pointer;
    color: var(--text-3); display: flex; align-items: center; justify-content: center;
    transition: all var(--dur-fast);
  }
  .lb-hdr-btn:hover { color: var(--text-1); background: var(--surface-2); }

  /* ── Messages ───────────────────────────────────────────────────────── */
  .lb-messages {
    flex: 1;
    overflow-y: auto;
    padding: 16px;
    display: flex; flex-direction: column; gap: 12px;
    overscroll-behavior: contain;
  }

  /* Welcome */
  .lb-welcome {
    display: flex; flex-direction: column; align-items: center;
    text-align: center; padding: 32px 24px;
    margin: auto 0;
  }
  .lb-welcome-avatar {
    width: 80px; height: 80px; border-radius: 50%;
    background: var(--accent-dim);
    color: var(--accent);
    display: flex; align-items: center; justify-content: center;
    margin-bottom: 8px;
  }
  .lb-welcome-name { font-size: 18px; font-weight: 700; color: var(--text-1); }
  .lb-welcome-desc {
    font-size: 13px; color: var(--text-2); line-height: 1.6;
    max-width: 280px; margin: 4px 0 16px;
  }
  .lb-chips { display: flex; flex-wrap: wrap; gap: 8px; justify-content: center; }
  .lb-chip {
    padding: 7px 14px; border-radius: var(--radius-full);
    border: 1px solid var(--border);
    background: var(--surface-2); color: var(--text-2);
    font-size: 12px; font-weight: 500;
    cursor: pointer; transition: all var(--dur-fast);
  }
  .lb-chip:hover { background: var(--accent-dim); color: var(--accent); border-color: var(--accent); }

  /* Messages */
  .lb-msg {
    display: flex; align-items: flex-end; gap: 8px;
    max-width: 100%;
  }
  .lb-msg.user {
    flex-direction: row-reverse;
  }
  .lb-msg-avatar {
    width: 32px; height: 32px; border-radius: 50%;
    background: var(--accent-dim);
    color: var(--accent);
    display: flex; align-items: center; justify-content: center;
    flex-shrink: 0;
  }
  .lb-msg-body {
    display: flex; flex-direction: column; gap: 3px;
    max-width: calc(100% - 40px);
  }
  .lb-msg.user .lb-msg-body { align-items: flex-end; }

  .lb-bubble {
    padding: 10px 14px;
    border-radius: 18px;
    font-size: 14px; line-height: 1.5;
    white-space: pre-wrap; word-break: break-word;
  }
  /* Assistant bubble */
  .lb-msg:not(.user) .lb-bubble {
    background: var(--surface-2); color: var(--text-1);
    border-bottom-left-radius: 6px;
  }
  /* User bubble */
  .lb-msg.user .lb-bubble {
    background: linear-gradient(135deg, var(--accent), var(--accent-2, var(--accent)));
    color: var(--accent-text, #fff);
    border-bottom-right-radius: 6px;
  }
  .lb-time {
    font-size: 10px; color: var(--text-3);
    padding: 0 4px;
  }
  /* Markdown body in assistant bubbles. The HTML comes from {@html}, so the
     selectors need :global(); white-space resets the bubble's pre-wrap because
     the rendered HTML carries its own block structure. */
  .lb-md { white-space: normal; }
  .lb-md :global(p),
  .lb-md :global(ul), .lb-md :global(ol),
  .lb-md :global(pre), .lb-md :global(blockquote),
  .lb-md :global(table) { margin: 0 0 8px; }
  .lb-md :global(:last-child) { margin-bottom: 0; }
  .lb-md :global(ul), .lb-md :global(ol) { padding-left: 20px; }
  .lb-md :global(h1), .lb-md :global(h2), .lb-md :global(h3),
  .lb-md :global(h4) { font-size: 14px; margin: 10px 0 6px; }
  .lb-md :global(code) {
    font-size: 12.5px; background: var(--surface-3);
    padding: 1px 5px; border-radius: 6px;
  }
  .lb-md :global(pre) {
    background: var(--surface-3); padding: 8px 10px;
    border-radius: 10px; overflow-x: auto;
  }
  .lb-md :global(pre code) { background: none; padding: 0; }
  .lb-md :global(a) { color: var(--accent); }
  .lb-md :global(blockquote) {
    border-left: 3px solid var(--border);
    padding-left: 10px; color: var(--text-2);
  }
  .lb-md :global(table) { border-collapse: collapse; }
  .lb-md :global(th), .lb-md :global(td) {
    border: 1px solid var(--border); padding: 4px 8px; text-align: left;
  }

  /* "Use This Workout", appears under any assistant reply whose text
     contains a PLAN: line. Tapping pipes the plan through the existing
     Smart Add modal so the user can review + edit before saving. */
  /* A note from the app in the conversation, such as a model that can't
     use tools (TraceApps/nutritrace#259). */
  .lb-note {
    display: flex; align-items: flex-start; gap: 6px;
    margin-left: 40px;
    padding: 10px 14px;
    background: var(--surface-2);
    border: 1px solid var(--border);
    border-radius: var(--radius-md);
    font-size: 13px; line-height: 1.4; color: var(--text-2);
  }
  .lb-note .material-symbols-rounded { font-size: 18px; color: var(--accent); flex-shrink: 0; }
  .lb-plan-apply {
    align-self: flex-start;
    display: inline-flex; align-items: center; gap: 6px;
    margin-top: 6px;
    padding: 7px 12px;
    border-radius: var(--radius-full);
    background: var(--accent-dim);
    border: 1px solid var(--accent);
    color: var(--accent);
    font-size: 12px; font-weight: 600;
    cursor: pointer; font-family: inherit;
    transition: all var(--dur-fast);
  }
  .lb-plan-apply:hover { background: var(--accent); color: var(--accent-text, #fff); }
  .lb-plan-apply .material-symbols-rounded { font-size: 16px; }

  .lb-msg-img {
    max-width: 200px; max-height: 150px;
    border-radius: var(--radius-lg);
    margin-bottom: 4px; object-fit: cover;
  }

  /* Typing dots */
  .lb-typing {
    display: flex; align-items: center; gap: 5px;
    padding: 12px 16px; min-width: 60px;
  }
  .lb-dot {
    width: 7px; height: 7px;
    border-radius: 50%;
    background: var(--text-3);
    animation: lb-bounce 1.4s ease-in-out infinite;
  }
  .lb-dot:nth-child(2) { animation-delay: 0.2s; }
  .lb-dot:nth-child(3) { animation-delay: 0.4s; }
  @keyframes lb-bounce {
    0%, 60%, 100% { transform: translateY(0);    opacity: 0.4; }
    30%            { transform: translateY(-6px); opacity: 1;   }
  }

  /* ── Image preview strip ────────────────────────────────────────────── */
  .lb-img-preview {
    display: flex; gap: 8px; padding: 8px 16px 0;
    flex-shrink: 0; overflow-x: auto;
  }
  .lb-preview-thumb {
    position: relative; flex-shrink: 0;
  }
  .lb-preview-thumb img {
    max-height: 120px; max-width: 100%;
    border-radius: var(--radius-lg);
    object-fit: cover;
  }
  .lb-img-remove {
    position: absolute; top: 4px; right: 4px;
    width: 22px; height: 22px;
    border-radius: 50%; background: rgba(0,0,0,0.6); color: #fff;
    border: none; cursor: pointer;
    display: flex; align-items: center; justify-content: center;
  }

  /* ── Input bar ──────────────────────────────────────────────────────── */
  .lb-input-bar {
    display: flex; align-items: flex-end; gap: 8px;
    padding: 12px 16px;
    border-top: 1px solid var(--border);
    background: var(--surface-1);
    flex-shrink: 0;
  }
  .lb-textarea {
    flex: 1; resize: none;
    background: var(--surface-2);
    border: 1px solid var(--border);
    border-radius: var(--radius-lg);
    padding: 10px 14px;
    font-size: 14px; font-family: inherit;
    color: var(--text-1); line-height: 1.5;
    max-height: 120px; overflow-y: auto;
    outline: none;
    transition: border-color var(--dur-fast);
  }
  .lb-textarea:focus { border-color: var(--accent); }
  .lb-textarea::placeholder { color: var(--text-3); }

  .lb-send-btn {
    width: 40px; height: 40px;
    border-radius: 50%;
    background: linear-gradient(135deg, var(--accent), var(--accent-2, var(--accent)));
    color: var(--accent-text, #fff);
    border: none; cursor: pointer;
    display: flex; align-items: center; justify-content: center;
    flex-shrink: 0;
    transition: transform var(--dur-fast), opacity var(--dur-fast);
  }
  .lb-send-btn:disabled { opacity: 0.4; cursor: default; }
  .lb-send-btn:not(:disabled):hover  { transform: scale(1.08); }
  .lb-send-btn:not(:disabled):active { transform: scale(0.94); }

  /* The steps a reply took (from cooktrace#115). */
  .turn-steps { list-style: none; margin: 4px 0 2px; padding: 0; display: flex; flex-direction: column; gap: 2px; }
  .turn-step { display: flex; align-items: center; gap: 5px; font-size: 12px; color: var(--text-3); }
  .turn-step .material-symbols-rounded { font-size: 14px; color: var(--accent); }
  .turn-step.failed .material-symbols-rounded { color: var(--danger, #d33); }
  .turn-step.printed .material-symbols-rounded { color: var(--text-3); }
</style>

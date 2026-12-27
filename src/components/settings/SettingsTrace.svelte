<script>
  import { slide } from 'svelte/transition';
  import { _ } from 'svelte-i18n';
  import Toggle from './Toggle.svelte';
  import ConnectionStatus from './ConnectionStatus.svelte';
  import { aiEnabled, aiProvider, aiApiKey, aiModel, aiBaseUrl, aiAssistantName, aiKeyVerified, quickLogEnabled, smartLogVoiceLang, envLocks as envLocksStore } from '../../stores/settings.js';
  import { isNative, getServerUrl } from '../../lib/platform.js';
  import { AI_MODELS, AI_DEFAULT_MODELS, modelLabel, renamedModel, callAI, callAIProxy } from '../../lib/aiChat.js';
  import { showSuccess, showError } from '../../stores/toast.js';

  export let expanded = false;
  export let visible = true;
  export let onToggle = () => {};

  // Subscribe to the global envLocks store (populated by App.svelte at
  // startup from /api/app-config/env-locks). When env-locked, the
  // displayed enabled state comes from the operator's AI_ENABLED env var,
  // not the per-user setting (which stays empty since user_settings sync
  // doesn't run server-wide env values into per-user rows). Without this
  // short-circuit the toggle was stuck OFF + disabled even with
  // AI_ENABLED=true. Mirrors NutriTrace #36.
  $: envLocks = $envLocksStore;
  $: _displayedAiEnabled = envLocks.ai ? !!envLocks.ai_enabled : $aiEnabled;

  let aiKeyVal = $aiApiKey || '';
  let aiBaseUrlVal = $aiBaseUrl || '';
  let aiShowKey = false;
  let testing = false;
  let testError = '';

  $: providerModels = AI_MODELS[$aiProvider] || [];

  // Smart Log voice-input language options, the same list as NutriTrace.
  // 'auto' uses the device locale.
  const VOICE_LANG_CODES = ['auto', 'en-US', 'en-GB', 'it-IT', 'es-ES', 'es-MX', 'fr-FR', 'de-DE', 'pt-BR', 'pt-PT',
    'nl-NL', 'pl-PL', 'ru-RU', 'sv-SE', 'da-DK', 'nb-NO', 'fi-FI', 'cs-CZ', 'tr-TR', 'ja-JP', 'ko-KR', 'zh-CN', 'zh-TW', 'hi-IN', 'ar-SA'];
  $: VOICE_LANGS = VOICE_LANG_CODES.map(value => ({ value, label: $_(`settings_trace.voice_langs.${value.replace('-', '_')}`) }));

  // Branded providers render a <select>. To let users pick a model outside
  // the hardcoded list (e.g. after a vendor renames), the select has a
  // 'Custom…' option that reveals a free-text input.
  //   aiModelSelectVal — the select's current option ('__custom__' or preset id)
  //   aiCustomModelVal — the free-text input's value (only meaningful in custom mode)
  //   $aiModel         — source-of-truth persisted to the store
  let aiModelSelectVal;
  let aiCustomModelVal = '';
  {
    // A model saved under a name that has since changed shows (and is kept)
    // under its new name. Not for OpenAI Compatible: its names are the
    // server's own.
    if ($aiProvider !== 'oai-compat' && $aiModel && renamedModel($aiModel) !== $aiModel) {
      aiModel.set(renamedModel($aiModel));
    }
    const saved = $aiModel;
    const isPreset = AI_MODELS[$aiProvider]?.some(m => m.value === saved && m.value !== '__custom__');
    if (saved && !isPreset && $aiProvider !== 'oai-compat') {
      aiModelSelectVal = '__custom__';
      aiCustomModelVal = saved;
    } else {
      aiModelSelectVal = saved || AI_DEFAULT_MODELS[$aiProvider] || '';
    }
  }

  function _syncModelFromSelect() {
    if ($aiProvider === 'oai-compat') return;
    const next = (aiModelSelectVal === '__custom__')
      ? aiCustomModelVal.trim()
      : (aiModelSelectVal || '');
    _shownModel = next;
    $aiModel = next;
    _invalidate();
  }
  function _onProviderChange() {
    if ($aiProvider === 'oai-compat') return;
    const isPreset = AI_MODELS[$aiProvider]?.some(m => m.value === $aiModel && m.value !== '__custom__');
    if (!$aiModel || !isPreset) {
      aiModelSelectVal = AI_DEFAULT_MODELS[$aiProvider] || '';
      aiCustomModelVal = '';
      _shownModel = aiModelSelectVal;
      _shownProvider = $aiProvider;
      $aiModel = aiModelSelectVal;
    } else {
      aiModelSelectVal = $aiModel;
    }
  }

  // Any change to provider/model/key/baseUrl clears the prior verification —
  // saving the field (or Test Connection) tests again.
  function _invalidate() {
    if ($aiKeyVerified) aiKeyVerified.set(false);
    testError = '';
  }

  // Reactive invalidation when provider changes.
  $: { $aiProvider; _invalidate(); }

  // The key and base URL save when the field loses focus (or on Enter),
  // with no Save button: on a phone in portrait an inline button beside the
  // field ran off the edge of the screen (issue #94). The connection is
  // tested only when the value actually changed, so tabbing through does
  // not spend API quota; Test Connection re-tests on demand.
  let aiKeyFocused = false;
  let aiBaseUrlFocused = false;

  async function saveAiKey() {
    aiKeyFocused = false;
    if (aiKeyVal === ($aiApiKey || '')) return;
    aiApiKey.set(aiKeyVal);
    _invalidate();
    await _autoTest();
  }

  async function saveAiBaseUrl() {
    aiBaseUrlFocused = false;
    const trimmed = aiBaseUrlVal.trim();
    aiBaseUrlVal = trimmed;
    if (trimmed === ($aiBaseUrl || '')) return;
    aiBaseUrl.set(trimmed);
    _invalidate();
    await _autoTest();
  }

  function blurOnEnter(e) { if (e.key === 'Enter') e.currentTarget.blur(); }

  // Follow values that change underneath this screen (a sync from another
  // device, or the startup settings load), except while the user is typing
  // in that field.
  $: if (!aiKeyFocused) aiKeyVal = $aiApiKey || '';
  $: if (!aiBaseUrlFocused) aiBaseUrlVal = $aiBaseUrl || '';
  let _shownModel = $aiModel;
  let _shownProvider = $aiProvider;
  $: if ($aiModel !== _shownModel || $aiProvider !== _shownProvider) _followModel($aiModel, $aiProvider);
  function _followModel(model, provider) {
    _shownModel = model;
    _shownProvider = provider;
    if (provider === 'oai-compat') return;
    // A renamed model that arrives later (a sync, the startup load) shows
    // under its new name too; chat sends it under that name either way.
    model = renamedModel(model);
    const isPreset = AI_MODELS[provider]?.some(m => m.value === model && m.value !== '__custom__');
    if (model && !isPreset) {
      aiModelSelectVal = '__custom__';
      aiCustomModelVal = model;
    } else {
      aiModelSelectVal = model || AI_DEFAULT_MODELS[provider] || '';
    }
  }

  // Required fields for a meaningful test. A function, read when a field is
  // saved, rather than a $: value that may not have caught up yet. An
  // OpenAI-compatible server may need no key (Ollama, LM Studio), as in chat;
  // a cloud provider with no model chosen uses its default, as chat does
  // (TraceApps/notetrace#18).
  const _canTest = () => !envLocks.ai && ($aiProvider === 'oai-compat'
    ? !!aiBaseUrlVal?.trim() && !!$aiModel?.trim()
    : !!aiKeyVal?.trim());

  // A saved field tests once everything it needs is filled in, whichever
  // field comes last (the model, with no key). Until then it waits quietly;
  // Test says what's missing. An OpenAI-compatible server is tried before
  // its key (the field below) is in, as it may need none: a failure then
  // shows in the banner only, rather than a pop-up about a key still coming.
  async function _autoTest() {
    if (!_canTest()) return;
    const keyMayFollow = $aiProvider === 'oai-compat' && !aiKeyVal?.trim();
    await testConnection({ quietFail: keyMayFollow });
  }

  // "Effectively connected" — green banner when the user has all the
  // required pieces in place, even before they go through Save (covers
  // upgrades from a pre-banner release whose AI was working).
  // Env-locked + AI_ENABLED=true short-circuits the field checks (operator
  // supplied them server-side; the client doesn't see the API key). Without
  // this the connection-status banner stays blank in env-lock.
  $: _hasAll = envLocks.ai
    ? !!envLocks.ai_enabled
    : ($aiEnabled
        && !!$aiModel?.trim()
        // An OpenAI-compatible server may need no key (Ollama, LM Studio).
        && ($aiProvider === 'oai-compat' ? !!$aiBaseUrl?.trim() : !!$aiApiKey?.trim()));
  $: testStatus = testing
    ? 'testing'
    : testError
      ? 'fail'
      : ($aiKeyVerified || _hasAll ? 'ok' : '');

  // What a test was run with. A result only counts for the settings it
  // tested: a field changed while it ran makes it stale, and it goes. What
  // changed it tests on its own once saved (a field left, a model picked),
  // waiting its turn; a provider switch doesn't, so the old provider's key
  // isn't sent to the new one.
  const _testedKey = () => JSON.stringify([envLocks.ai, $aiProvider, $aiApiKey, $aiModel, $aiBaseUrl]);
  let _testAgain = null;

  async function testConnection({ quietFail = false } = {}) {
    if (testing) {
      // A test someone asked for outranks a quiet automatic one.
      _testAgain = { quietFail: quietFail && (_testAgain?.quietFail ?? true) };
      return;
    }
    if (!_canTest() && !envLocks.ai) {
      testError = $_($aiProvider === 'oai-compat' ? 'settings_trace.toast.fill_required_custom' : 'settings_trace.toast.fill_required');
      return;
    }
    testing   = true;
    testError = '';
    const tested = _testedKey();
    const stale = () => {
      if (_testedKey() === tested) return false;
      return true;
    };
    try {
      const messages     = [{ role: 'user', content: 'Say "hi" in one word.' }];
      const systemPrompt = 'You are a test bot. Reply with exactly one short word.';
      let text;
      if (envLocks.ai) {
        text = await callAIProxy({ messages, systemPrompt });
      } else {
        text = await callAI({
          provider: $aiProvider,
          apiKey:   $aiApiKey,
          model:    $aiModel,
          baseUrl:  $aiBaseUrl,
          messages,
          systemPrompt,
        });
      }
      if (!text || typeof text !== 'string') throw new Error($_('settings_trace.toast.empty_response'));
      if (stale()) return;
      aiKeyVerified.set(true);
      showSuccess($_('settings_trace.toast.connected'));
    } catch (e) {
      if (stale()) return;
      testError = e.message || $_('settings_trace.toast.test_failed');
      aiKeyVerified.set(false);
      if (!quietFail) showError(testError);
    } finally {
      testing = false;
      if (_testAgain) {
        const again = _testAgain;
        _testAgain = null;
        if (_canTest() || envLocks.ai) testConnection(again);
      }
    }
  }

  $: _providerLabel = envLocks.ai
    ? $_('settings_trace.provider_env_locked')
    : ({
        claude:       $_('settings_trace.provider_claude'),
        openai:       $_('settings_trace.provider_openai'),
        gemini:       $_('settings_trace.provider_gemini'),
        'oai-compat': $_('settings_trace.provider_oai_compat'),
      }[$aiProvider] || $aiProvider || '');
</script>

{#if visible}
  <button class="section-toggle" on:click={onToggle}>
    <span class="si"><span class="material-symbols-rounded">smart_toy</span></span>
    <span class="section-name">{$_('settings.trace.section')}</span>
    <span class="material-symbols-rounded chevron" class:rotated={expanded}>expand_more</span>
  </button>
  {#if expanded}
    <div class="section-body" transition:slide={{ duration: 180 }}>
      {#if envLocks.ai}
        <div class="env-lock-banner">
          <span class="material-symbols-rounded">lock</span>
          {$_('settings_trace.env_lock_banner')}
        </div>
      {/if}
      <div class="card">
        {#if _displayedAiEnabled}
          <ConnectionStatus
            status={testStatus}
            connectedAs={_providerLabel}
            error={testError}
          />
        {/if}
        <div class="setting-row">
          <div class="setting-label-group">
            <span class="setting-label">{$_('settings_trace.labels.enable')}</span>
            <span class="setting-hint">{$_('settings_trace.labels.enable_desc')}</span>
          </div>
          <Toggle checked={_displayedAiEnabled} on:change={e => { if (!envLocks.ai) aiEnabled.set(e.detail); }} disabled={envLocks.ai} />
        </div>
        {#if _displayedAiEnabled}
          <div class="setting-row">
            <span class="setting-label">{$_('settings_trace.labels.provider')}</span>
            <select class="form-select-sm" bind:value={$aiProvider} on:change={_onProviderChange} disabled={envLocks.ai}>
              <option value="claude">{$_('settings_trace.provider_claude')}</option>
              <option value="openai">{$_('settings_trace.provider_openai')}</option>
              <option value="gemini">{$_('settings_trace.provider_gemini')}</option>
              <option value="oai-compat">{$_('settings_trace.provider_oai_compat')}</option>
            </select>
          </div>

          {#if $aiProvider === 'oai-compat'}
            <div class="setting-row" style="flex-wrap:wrap;gap:8px">
              <div class="setting-label-group" style="width:100%">
                <span class="setting-label">{$_('settings_trace.labels.base_url')}</span>
                <span class="setting-hint">{$_('settings_trace.labels.base_url_desc')}</span>
              </div>
              <input class="form-input-sm" style="width:100%;min-width:0" type="url"
                placeholder={$_('settings_trace.labels.base_url_ph')}
                bind:value={aiBaseUrlVal} autocomplete="off" disabled={envLocks.ai}
                on:focus={() => aiBaseUrlFocused = true}
                on:blur={saveAiBaseUrl} on:keydown={blurOnEnter} />
            </div>
            <div class="setting-row">
              <span class="setting-label">{$_('settings_trace.labels.model')}</span>
              <input class="form-input-sm" type="text" bind:value={$aiModel} on:change={_autoTest} placeholder={$_('settings_trace.labels.model_ph')} disabled={envLocks.ai} />
            </div>
            <div style="padding:10px 16px;display:flex;gap:8px;align-items:flex-start;background:color-mix(in srgb,#f59e0b 8%, transparent);border-left:3px solid #f59e0b;border-radius:6px">
              <span class="material-symbols-rounded" style="font-size:18px;color:#f59e0b;flex-shrink:0">info</span>
              <div class="setting-hint" style="margin:0;line-height:1.5">
                <strong>{$_('settings_trace.labels.reliability_title')}</strong> {$_('settings_trace.labels.reliability_body')}
              </div>
            </div>
          {:else}
            <div class="setting-row">
              <span class="setting-label">{$_('settings_trace.labels.model')}</span>
              <select class="form-select-sm" bind:value={aiModelSelectVal} on:change={() => { _syncModelFromSelect(); _autoTest(); }} disabled={envLocks.ai}>
                {#each providerModels as m}
                  <option value={m.value}>{modelLabel(m, $_)}</option>
                {/each}
              </select>
            </div>
            {#if aiModelSelectVal === '__custom__'}
              <div class="setting-row">
                <span class="setting-label">{$_('settings_trace.labels.custom_model_id')}</span>
                <input class="form-input-sm" type="text"
                  placeholder={$aiProvider === 'gemini' ? 'gemini-3.8-flash' : $aiProvider === 'claude' ? 'claude-sonnet-5-5' : 'gpt-5.6-terra'}
                  bind:value={aiCustomModelVal} on:input={_syncModelFromSelect} on:change={_autoTest} disabled={envLocks.ai} />
              </div>
              <div style="padding:8px 16px 12px;display:flex;gap:8px;align-items:flex-start">
                <span class="material-symbols-rounded" style="font-size:16px;color:var(--muted);flex-shrink:0;margin-top:2px">info</span>
                <div class="setting-hint" style="margin:0;line-height:1.5">
                  {$_('settings_trace.labels.custom_hint')}
                </div>
              </div>
            {/if}
          {/if}

          {#if !envLocks.ai}
          <div class="setting-row" style="flex-wrap:wrap;gap:8px">
            <div class="setting-label-group" style="width:100%">
              <span class="setting-label">
                {$_('settings_trace.labels.api_key')}{$aiProvider === 'oai-compat' ? $_('settings_trace.labels.api_key_optional') : ''}
              </span>
              <span class="setting-hint">
                {#if $aiProvider === 'claude'}
                  {$_('settings_trace.labels.key_hint_claude')} <a href="https://console.anthropic.com" target="_blank" rel="noopener" class="about-link">console.anthropic.com</a>
                {:else if $aiProvider === 'openai'}
                  {$_('settings_trace.labels.key_hint_openai')} <a href="https://platform.openai.com/api-keys" target="_blank" rel="noopener" class="about-link">platform.openai.com</a>
                {:else if $aiProvider === 'gemini'}
                  {$_('settings_trace.labels.key_hint_gemini')} <a href="https://aistudio.google.com/app/apikey" target="_blank" rel="noopener" class="about-link">aistudio.google.com</a>
                {:else if $aiProvider === 'oai-compat'}
                  {$_('settings_trace.labels.key_hint_oai')}
                {/if}
                {#if isNative && !getServerUrl()}
                  {$_('settings_trace.labels.key_stored_device')}
                {:else}
                  {$_('settings_trace.labels.key_stored_server')}
                {/if}
              </span>
            </div>
            <div style="display:flex;gap:8px;align-items:center;flex:1;min-width:0;width:100%">
              <!-- One input whose type flips, so showing or hiding the key
                   mid-edit keeps focus and still saves on blur. -->
              <input class="form-input-sm" style="flex:1;min-width:0" type={aiShowKey ? 'text' : 'password'}
                value={aiKeyVal} on:input={e => aiKeyVal = e.currentTarget.value}
                placeholder={$aiProvider === 'oai-compat' ? $_('settings_trace.labels.key_ph_local') : $_('settings_trace.labels.key_ph_cloud')} autocomplete="off"
                on:focus={() => aiKeyFocused = true} on:blur={saveAiKey} on:keydown={blurOnEnter} />
              <button class="btn-icon-toggle" on:mousedown|preventDefault on:click={() => aiShowKey = !aiShowKey} title={aiShowKey ? $_('settings_trace.labels.hide') : $_('settings_trace.labels.show')}>
                <span class="material-symbols-rounded">{aiShowKey ? 'visibility_off' : 'visibility'}</span>
              </button>
            </div>
          </div>
          {/if}
          <!-- Always here, not only in the status banner, which shows nothing
               until every setting is filled in (TraceApps/notetrace#18). -->
          <div class="setting-row">
            <div class="setting-label-group">
              <span class="setting-label">{$_('settings_trace.labels.test_connection')}</span>
              <span class="setting-hint">{$_(envLocks.ai ? 'settings_trace.labels.test_connection_desc_locked' : 'settings_trace.labels.test_connection_desc')}</span>
            </div>
            <button type="button" class="btn btn-secondary" on:click={() => testConnection()} disabled={testing}>
              {testing ? $_('settings_trace.labels.testing') : $_('settings_trace.labels.test')}
            </button>
          </div>
          <div class="setting-row">
            <span class="setting-label">{$_('settings_trace.labels.assistant_name')}</span>
            <input class="form-input-sm" type="text" bind:value={$aiAssistantName} placeholder={$_('settings_trace.labels.assistant_name_ph')} />
          </div>
          <div class="setting-row">
            <div class="setting-label-group">
              <span class="setting-label">{$_('settings_trace.labels.smart_log')}</span>
              <span class="setting-hint">{$_('settings_trace.labels.smart_log_desc')}</span>
            </div>
            <Toggle checked={$quickLogEnabled} on:change={e => quickLogEnabled.set(e.detail)} />
          </div>
          {#if $quickLogEnabled}
            <div class="setting-row">
              <div class="setting-label-group">
                <span class="setting-label">{$_('settings_trace.labels.voice_lang')}</span>
                <span class="setting-hint">{$_('settings_trace.labels.voice_lang_desc')}</span>
              </div>
              <select class="form-select-sm" value={$smartLogVoiceLang} on:change={e => smartLogVoiceLang.set(e.currentTarget.value)}>
                {#each VOICE_LANGS as opt}
                  <option value={opt.value}>{opt.label}</option>
                {/each}
              </select>
            </div>
          {/if}
        {/if}
      </div>
    </div>
  {/if}
{/if}

<style>
  .btn-icon-toggle {
    background: none; border: 1px solid var(--border); cursor: pointer;
    color: var(--text-3); padding: 6px 8px;
    border-radius: var(--radius-sm);
    display: flex; align-items: center;
    transition: color var(--dur-fast), background var(--dur-fast);
  }
  .btn-icon-toggle:hover { color: var(--text-1); background: var(--surface-2); }
  .about-link { color: var(--accent); text-decoration: underline; }
  /* Same look as NutriTrace's Trace settings. */
  .env-lock-banner {
    display: flex; align-items: center; gap: 8px;
    padding: 10px 14px;
    background: var(--surface-2);
    border: 1px solid var(--border);
    border-radius: var(--radius-lg);
    font-size: 13px; color: var(--text-3);
  }
  .env-lock-banner .material-symbols-rounded { font-size: 16px; color: var(--accent); flex-shrink: 0; }
  .setting-desc { font-size: 12px; color: var(--text-3); padding: 0 16px; }
</style>

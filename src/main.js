import { APP_VERSION } from './lib/version.js';
if (typeof window !== 'undefined') window.__APP_VERSION__ = APP_VERSION;

// Diagnostic log capture MUST be the first import so its console.* wrappers
// install before any other module logs. See src/lib/log-capture.js.
import './lib/log-capture.js';

import './styles/tokens.css';
import './styles/base.css';
import './styles/typography.css';
import './styles/animations.css';
import './styles/buttons.css';
import './styles/forms.css';
// Last, so its rules win over the layouts they move off a crease.
import './styles/fold.css';
import './lib/bar-theme.js';
import App from './App.svelte';
import { DB } from './lib/db.js';
import { installApiFetch } from './lib/apiFetch.js';
import { initI18n } from './i18n/index.js';
import { addMessages, waitLocale, locale } from 'svelte-i18n';
import { installPlainHttpGuard } from './lib/plain-http-guard.js';
import { mediaPolicy } from './lib/plain-http.js';
import { shareServerMediaOrigins } from './lib/server-media.js';

// Initialise i18n with the user's SAVED language (falling through to the
// browser locale via pickInitialLocale() only when nothing's saved). Passing
// the saved locale up-front lets svelte-i18n load that dictionary before
// App mounts, so the language-store subscription doesn't flip locales mid-
// mount to a dict that hasn't loaded yet. Prior behavior — initI18n() with
// no arg — threw '[svelte-i18n] Cannot format a message without first
// setting the initial locale' inside `new App(...)` when the saved language
// differed from the navigator, propagated out of DB.init().then(...), and
// landed on the Database Error screen. See #55.
// DB.getSetting is pure localStorage, safe before DB.init().
initI18n(DB.getSetting('language'));

// Android app: plain http:// only to a confirmed server on your own network
// (lib/plain-http.js, from TraceApps/nutritrace#194). The fetch and
// XMLHttpRequest guard goes first, so the interceptor below calls through it;
// images and media get the same rule as a Content-Security-Policy.
if (Capacitor.isNativePlatform()) {
  installPlainHttpGuard();
  const csp = document.createElement('meta');
  csp.httpEquiv = 'Content-Security-Policy';
  csp.content = mediaPolicy();
  document.head.prepend(csp);
  shareServerMediaOrigins();
}

// Install the Capacitor fetch interceptor BEFORE any code calls fetch('/api/...').
// On web this is a no-op; on native it routes /api/... URLs to either the
// configured server (server mode) or the local SQLite handler (standalone).
installApiFetch();

// SplashScreen is configured via capacitor.config.ts to auto-hide after 1.2s;
// calling hide() explicitly here as belt-and-suspenders.
import { Capacitor } from '@capacitor/core';
import { purgeLegacyPhotoCache } from './lib/photo-blobs.js';
import { purgePagesKeptAsPictures } from './lib/uploads-cache.js';
import { say } from './lib/say.js';
if (Capacitor.isNativePlatform()) {
  (async () => {
    try {
      const { SplashScreen } = await import('@capacitor/splash-screen');
      await SplashScreen.hide();
    } catch {}
  })();
}

// The system's light or dark is followed only when the choice saved for this
// account is System (DB.getSetting, as the settings store reads it). The
// browser bar keeps the accent's color, as applyAppearance leaves it; only
// before an accent is set does it take the theme's own.
function followSystemTheme(e) {
  if (DB.getSetting('appearance', 'system') !== 'system') return;
  document.documentElement.setAttribute('data-theme', e.matches ? 'dark' : 'light');
  const meta = document.getElementById('theme-color-meta');
  if (meta && ['#0A0B0F', '#F5F7FA'].includes(meta.content)) meta.content = e.matches ? '#0A0B0F' : '#F5F7FA';
}
window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', followSystemTheme);

DB.init()
  .then(async () => {
    // The texts load in a file of their own; drawn before it's in, the app
    // showed their names (routes.diary.title). None holds the app up for
    // long, and one that can't load falls back to English, put in by hand:
    // svelte-i18n counts a file still on its way as loaded, so waiting for
    // 'en' there would return too soon.
    const english = async () => { addMessages('en', (await import('./i18n/en.json')).default); await locale.set('en'); };
    const texts = waitLocale().catch(english).catch(() => {});
    await Promise.race([texts, new Promise(r => setTimeout(r, 5000))]);
    new App({ target: document.getElementById('app') });
  })
  .catch(err => {
    console.error('DB init failed:', err);
    document.getElementById('app').innerHTML = `
      <div style="display:flex;flex-direction:column;align-items:center;justify-content:center;
                  height:100dvh;padding:32px;text-align:center;gap:16px;font-family:sans-serif;">
        <span style="font-size:48px">⚠️</span>
        <h2 style="color:#F0F2F8">${say('common.errors.db_title', 'Database Error')}</h2>
        <p style="color:rgba(240,242,248,0.6);max-width:300px">
          ${say('common.errors.db_body', 'Could not open the local database. Try closing other tabs or clearing site data.')}
        </p>
        <button onclick="location.reload()"
          style="padding:12px 24px;border-radius:12px;background:#FF7433;
                 color:#0A0B0F;font-weight:600;border:none;cursor:pointer;font-size:15px;">
          ${say('statistics.retry', 'Retry')}
        </button>
      </div>`;
  });


// See purgeLegacyPhotoCache: clears photo bytes cached by the service
// worker back when /uploads served them publicly. Runs once per install.
// Then, also once, purgePagesKeptAsPictures: pages (a login proxy's sign-in,
// the app's own) left in that cache in place of pictures.
purgeLegacyPhotoCache().then(purgePagesKeptAsPictures);

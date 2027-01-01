import 'dotenv/config';
import { rememberAdminOrigin } from './lib/public-url.js';
import { corsOrigin } from './lib/cors.js';
import { framingHeaders, parseFrameAncestors } from './lib/frame-ancestors.js';
import { crossSiteGuard } from './lib/cross-site.js';
// Every outbound fetch goes through undici 8, which doesn't crash
// when a site closes the connection early (cooktrace#96), and
// forward-proxy support (#177) when HTTP_PROXY / HTTPS_PROXY /
// NO_PROXY (or lowercase equivalents) are set. Must import right
// after dotenv/config so any module-init outbound fetch uses it.
import './lib/proxy-agent.js';
import express from 'express';
import cookieParser from 'cookie-parser';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';

import proxyRoutes       from './routes/proxy.js';
import authRoutes        from './routes/auth.js';
import twoStepRoutes from './routes/two-step.js';
import exercisesRoutes   from './routes/exercises.js';
import programsRoutes    from './routes/programs.js';
import templatesRoutes   from './routes/templates.js';
import workoutRoutes     from './routes/workout.js';
import statsRoutes       from './routes/stats.js';
import bodyStatsRoutes   from './routes/body-stats.js';
import updatesRoutes    from './routes/updates.js';
import cardioRoutes      from './routes/cardio.js';
import excusedDaysRoutes from './routes/excused-days.js';
import uploadRoutes      from './routes/upload.js';
import settingsRoutes    from './routes/settings.js';
import appConfigRoutes   from './routes/app-config.js';
import aiRoutes          from './routes/ai.js';
import fullBackupRoutes  from './routes/full-backup.js';
import subsonicProxy     from './routes/subsonic-proxy.js';
import radioProxy        from './routes/radio-proxy.js';
import workoutImport     from './routes/workout-import.js';
import exerciseImport    from './routes/exercise-import.js';
import notifyRoutes      from './routes/notify.js';
import ntFederation      from './routes/nt-federation.js';
import trainerRoutes     from './routes/trainer.js';
import coachingRoutes    from './routes/coaching.js';
import prescriptionRoutes from './routes/prescriptions.js';
import coachFeedbackRoutes from './routes/coach-feedback.js';
import syncRoutes         from './routes/sync.js';
import oidcRoutes        from './routes/oidc.js';
import oidcAdminRoutes   from './routes/oidc-admin.js';
import apiTokensRoutes   from './routes/api-tokens.js';
import setMediaRoutes    from './routes/set-media.js';
import mcpRoutes         from './routes/mcp.js';
import { privateFieldsOut } from './lib/private-fields.js';
import publicApiRoutes   from './routes/public-api.js';
import webhooksRoutes    from './routes/webhooks.js';
import { logger }        from './logger.js';
import { authenticate }  from './middleware/auth.js';
import { isPrivateUploadPath, UPLOAD_RESPONSE_HEADERS } from './lib/upload-paths.js';
import { seedSmtpFromEnv } from './email.js';
import { seedAiFromEnv }   from './ai.js';
import { initUpdateCheckSetting } from './lib/update-check.js';
import { seedOidcFromEnv } from './lib/oidc-env.js';
import { autoSeed }        from './exercise-sources/index.js';
import { seedPrograms }    from './seed-templates.js';
import { startScheduler }  from './lib/scheduler.js';
import { adoptExistingPairings } from './lib/coaching.js';
import { createMetrics, metricsMiddleware, startMetricsServer, metricsEnabled, metricsPort } from './lib/metrics.js';

// Initialise DB (runs schema)
import db from './db.js';
import { sealStoredSecrets } from './lib/secret-settings.js';

// Seed config from env vars
seedSmtpFromEnv();
seedAiFromEnv();
seedOidcFromEnv();

// Coaching from before consent stays as it was: a client who already has a
// trainer keeps them, accepted, with nothing to answer.
try { adoptExistingPairings(); } catch (e) { logger.warn(`[coaching] keeping existing pairings failed: ${e?.message || e}`); }

// Seed built-in programs (Monumental Valley, Shredville) on first startup
seedPrograms();

// Auto-seed exercises from wger (non-blocking)
autoSeed().catch(e => logger.warn('[seed] Auto-seed failed:', e.message));

// Stored keys and tokens that a public secret locked get this server's own (lib/relock-stored.js).
import('./lib/relock-stored.js').then(({ relockStored }) => { relockStored(db); })
  .catch(e => logger.warn(`[secrets] not locked again: ${e.message}`));

// Secrets people saved in their settings before TraceApps/cooktrace#92 are stored encrypted.
try {
  const n = sealStoredSecrets(db);
  if (n) logger.info(`[secrets] encrypted ${n} saved secret(s) in user settings`);
} catch (e) { logger.warn(`[secrets] not sealed: ${e.message}`); }

// Start notification scheduler (15-min tick)
startScheduler();

// Update checks: existing instances keep checking, fresh ones wait for setup to ask.
initUpdateCheckSetting();

const app  = express();
const PORT = process.env.PORT || 3002;
const __dirname = path.dirname(fileURLToPath(import.meta.url));

// ── Reverse-proxy / subpath support ───────────────────────────────────────
// BASE_URL lets users mount LiftTrace at a path other than root, e.g. for
// `https://example.com/lifttrace/` set BASE_URL=/lifttrace. Empty string
// (default) keeps current root-mounted behavior — no migration needed for
// existing installs.
const BASE_URL = (process.env.BASE_URL || '').replace(/\/$/, '');
if (BASE_URL && !BASE_URL.startsWith('/')) {
  console.error(`[server] BASE_URL must start with '/' — got: ${BASE_URL}`);
  process.exit(1);
}
// Everything route-related goes on this router, mounted at BASE_URL or '/'.
const router = express.Router();

// Only LiftTrace itself, and the addresses in FRAME_ANCESTORS, may show it
// in a frame (lib/frame-ancestors.js), so no other site can frame it to
// trick a click. First, so every answer has it, a refused body included.
const FRAMING = framingHeaders(process.env.FRAME_ANCESTORS);
for (const w of parseFrameAncestors(process.env.FRAME_ANCESTORS).warnings) console.warn(`[lifttrace] FRAME_ANCESTORS: ${w}`);
router.use((req, res, next) => { res.set(FRAMING); next(); });

// Global JSON body limit defaults to 1 MB. The handful of routes that
// legitimately accept large bodies (full-backup restore, exercise import)
// use multer's multipart/file uploads with their own per-route caps, so
// they don't need the global JSON limit relaxed.
//
// The exception is a picture taken with no connection: there is nowhere to
// upload it to, so it travels inside the row it belongs to and is turned
// into a file on arrival. The web app keeps those well under a megabyte,
// and these few routes allow enough headroom that one is never refused for
// its size after the person has already been told it was saved.
const EMBEDDED_PHOTO_LIMIT = '6mb';
for (const path of ['/api/body-stats/photos', '/api/exercises', '/api/auth/profile']) {
  router.use(path, express.json({ limit: EMBEDDED_PHOTO_LIMIT }));
}
// A coaching message can carry one photo (scaled down by the app first).
router.use('/api/coaching', express.json({ limit: '5mb' }));
router.use(express.json({ limit: '1mb' }));
router.use(cookieParser());

// The server's clock on every answer: an app offline puts the time of each
// edit it queues on this clock, so the newer edit wins (lib/newer-wins.js).
router.use((req, res, next) => { res.set('X-Server-Time', new Date().toISOString()); next(); });

// CORS: the Android app's WebView (https://app.lifttrace.local, see
// capacitor.config.ts, and https://localhost from versions before it) and
// PUBLIC_URL, each compared exactly (lib/cors.js). The web app calls its own
// address and needs none. The answer depends on Origin, so caches are told.
router.use((req, res, next) => {
  res.vary('Origin');
  if (req.headers.origin) {
    const origin = corsOrigin(req, { appOrigins: ['https://app.lifttrace.local', 'https://localhost'] });
    if (origin) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
      // Plus what an edit says about itself (lib/newer-wins.js): Trace's
      // workout saves send X-Changed-Fields from the WebView, and without it
      // here the preflight failed, so each save waited in the queue instead.
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Changed-Fields, X-Edited-At, X-Field-Edits');
      // The Android app reads this from an answer (another origin).
      res.setHeader('Access-Control-Expose-Headers', 'X-LT-Coaching');
    }
  }
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

// A change (anything but GET, HEAD, OPTIONS) from a page on another site
// is refused (lib/cross-site.js). The browser says where a request comes
// from; the web app on its own address, the WebView origins above and
// PUBLIC_URL pass, and so does anything that isn't a browser page (the
// Android app's native code, the watch, MCP, scripts, other servers).
// Without it, a page on any site could make the browser of someone using
// a server with no accounts send a backup restore or an upload, and a
// page on the same site could do it with the sign-in cookie.
router.use(crossSiteGuard({ appOrigins: ['https://app.lifttrace.local', 'https://localhost'], warn: (m) => logger.warn(m) }));

router.use(authenticate);
// Remember the address an admin uses, so emailed links (password reset,
// invite, sharing) go there instead of to whatever Host a request claims.
router.use((req, res, next) => {
  if (req.user?.role === 'admin') rememberAdminOrigin(req);
  next();
});

// Optional Prometheus metrics (METRICS_ENABLED=true), served on their own
// port so they never go through the public app port. See lib/metrics.js.
const METRICS_ENABLED = metricsEnabled(process.env.METRICS_ENABLED);
const appMetrics = METRICS_ENABLED ? createMetrics() : null;
if (appMetrics) router.use(metricsMiddleware(appMetrics));

// Request logging
router.use((req, res, next) => {
  const start = Date.now();
  res.on('finish', () => {
    const ms = Date.now() - start;
    const lvl = res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warn' : 'info';
    logger[lvl](`${req.method} ${req.path} → ${res.statusCode} (${ms}ms)`);
  });
  next();
});

// Static uploads — kept BEFORE auth so images are publicly readable
// (Android WebView can't send Authorization headers on <img src> requests).
const uploadsPath = process.env.UPLOADS_PATH || './uploads';
// Progress photos are never public. They stay under UPLOADS_PATH so full
// backup (which walks the whole tree) keeps picking them up, but the only
// way to read one is GET /api/body-stats/photos/:id/file, which runs behind
// requireAuth and checks the row's owner before streaming bytes.
//
// The guard tests the RESOLVED path rather than the URL text. A prefix
// route on '/uploads/body-stats' looks equivalent and is not: express.static
// percent-decodes before opening the file while the router matches the raw
// path, so `/uploads/%62ody-stats/x.jpg`, `/uploads/body%2Dstats/x.jpg` and
// `/uploads//body-stats/x.jpg` all read straight through it. Verified by
// probe, not assumed.
//
// A flat 404 rather than a 401, so the response says nothing about whether
// a given filename exists.
router.use('/uploads', (req, res, next) => {
  if (isPrivateUploadPath(req.path)) return res.status(404).json({ error: 'Not found' });
  next();
});

router.use('/uploads', express.static(uploadsPath, {
  setHeaders(res) { res.set('Cache-Control', 'public, max-age=3600'); res.set(UPLOAD_RESPONSE_HEADERS); }
}));

// No-cache API responses
router.use('/api', (req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
// No answer carries when each field of a row changed (lib/private-fields.js).
router.use('/api', privateFieldsOut);

// Older docs gave the OIDC callback as /api/oidc/callback. An IdP set up from
// them sends people here; forward to the real callback (which finds the
// provider from the sign-in state) instead of letting the SPA fallback show
// a blank page. Before the setup gate so OIDC-first installs work too.
router.get('/api/oidc/callback', (req, res) => {
  const q = req.originalUrl.indexOf('?');
  res.redirect(307, `${BASE_URL}/api/auth/oidc/callback${q >= 0 ? req.originalUrl.slice(q) : ''}`);
});

// API routes
router.use('/api/auth/oidc',    oidcRoutes);
router.use('/api/admin/oidc',   oidcAdminRoutes);
// Two-step sign-in (nutritrace#222): before authRoutes, under /api/auth like sign-in.
router.use('/api/auth/two-step', twoStepRoutes);
router.use('/api/auth',         authRoutes);
router.use('/api/proxy',        proxyRoutes);
router.use('/api/exercises',    exercisesRoutes);
router.use('/api/programs',     programsRoutes);
router.use('/api/templates',    templatesRoutes);
router.use('/api/workout',      workoutRoutes);
router.use('/api/stats',        statsRoutes);
router.use('/api/body-stats',   bodyStatsRoutes);
router.use('/api/updates',     updatesRoutes);
router.use('/api/cardio',       cardioRoutes);
router.use('/api/excused-days', excusedDaysRoutes);
router.use('/api/upload',       uploadRoutes);
router.use('/api/settings',     settingsRoutes);
router.use('/api/app-config',   appConfigRoutes);
router.use('/api/ai',           aiRoutes);
router.use('/api/full-backup',  fullBackupRoutes);
router.use('/api/subsonic',     subsonicProxy);
router.use('/api/radio-proxy',  radioProxy);
router.use('/api/workout-import', workoutImport);
router.use('/api/exercise-import', exerciseImport);
router.use('/api/notify',       notifyRoutes);
router.use('/api/nt',           ntFederation);
router.use('/api/trainer',      trainerRoutes);
router.use('/api/coaching',     coachingRoutes);
router.use('/api/prescriptions', prescriptionRoutes);
router.use('/api/coach-feedback', coachFeedbackRoutes);
router.use('/api/sync',          syncRoutes);
// Any signed-in user's own tokens; /api/admin/api-tokens stays for older
// Android builds.
router.use('/api/tokens', apiTokensRoutes);
router.use('/api/admin/api-tokens', apiTokensRoutes);
router.use('/api/set-media', setMediaRoutes);
router.use('/api/webhooks', webhooksRoutes);
// Model Context Protocol endpoint — Bearer-token auth, scope 'mcp:read'.
// 404s (not just an empty tool list) when the endpoint isn't reachable
// unless MCP_ENABLED=1 in the server env. See server/routes/mcp.js and
// server/lib/mcp/ for the tool implementations. Issue #78.
router.use('/api/mcp', mcpRoutes);
// Versioned public REST API, off by default, shares the same bearer
// token + mcp:* scopes as MCP. Serves scripts/automations that just
// want a plain JSON HTTP endpoint rather than the MCP protocol. Issue #77.
router.use('/api/v1', publicApiRoutes);
router.get('/api/health', (req, res) => res.json({ ok: true }));

// Serve Svelte frontend (production build) — anything except index.html.
// Templated index.html (with __LT_CONFIG__ injected) handles the SPA fallback.
router.use(express.static(path.join(__dirname, 'dist'), {
  index: false,
  setHeaders(res, filePath) {
    if (filePath.includes('/assets/')) {
      res.set('Cache-Control', 'public, max-age=31536000, immutable');
    } else {
      res.set('Cache-Control', 'no-cache');
    }
  }
}));

// Pre-template dist/index.html at startup, injecting window.__LT_CONFIG__ so
// the client knows its base path at runtime. Empty BASE_URL → empty basePath
// → behaviorally identical to a deploy without this feature.
const _indexHtmlPath = path.join(__dirname, 'dist', 'index.html');
let _indexHtmlTemplated = '';
try {
  const raw = fs.readFileSync(_indexHtmlPath, 'utf8');
  _indexHtmlTemplated = raw.replace(
    '</head>',
    `<script>window.__LT_CONFIG__ = { basePath: ${JSON.stringify(BASE_URL)} };</script></head>`
  );
} catch (e) {
  logger.warn(`[server] could not pre-template dist/index.html: ${e.message}`);
}

// SPA fallback — serves the templated index.html for any route under BASE_URL.
// Express 5 / path-to-regexp v8: unnamed `*` is no longer accepted; use a
// named splat.
router.get('/{*splat}', (req, res) => {
  res.set('Cache-Control', 'no-cache');
  if (_indexHtmlTemplated) {
    res.set('Content-Type', 'text/html').send(_indexHtmlTemplated);
  } else {
    res.sendFile(_indexHtmlPath);
  }
});

// Mount the router at BASE_URL (or root if unset).
app.use(BASE_URL || '/', router);

// Global error handler
app.use((err, req, res, next) => {
  logger.error(`${req.method} ${req.path} — ${err.stack || err.message}`);
  if (!res.headersSent) {
    res.status(err.status || 500).json({ error: err.message || 'Internal server error' });
  }
});

process.on('unhandledRejection', (reason) => {
  logger.error('Unhandled promise rejection:', reason instanceof Error ? reason.stack : reason);
});
process.on('uncaughtException', (err) => {
  logger.error('Uncaught exception:', err.stack || err.message);
  process.exit(1);
});

app.listen(PORT, async () => {
  logger.info(`LiftTrace running on port ${PORT}`);
  if (appMetrics) {
    const port = metricsPort(process.env.METRICS_PORT);
    startMetricsServer(appMetrics, { port }).once('listening', () => logger.info(`Metrics on port ${port} at /metrics`));
  }

  // Pictures stored inline as data URLs become files (lib/img-url-migration.js).
  // Not awaited: it runs alongside requests, and retries what fails next startup.
  import('./lib/img-url-migration.js').then(({ migrateDataUrlImages }) => migrateDataUrlImages()).catch(e => {
    logger.warn(`[img-url-migration] failed to start: ${e.message}`);
  });

  // One-time repair for instances that enabled user management on a build
  // where the handover was incomplete (TraceApps/docs#2). No-op once clean.
  try {
    const { repairOrphanedData } = await import('./lib/claim-anonymous-data.js');
    const r = repairOrphanedData();
    if (r.ambiguous) {
      logger.warn(`[claim] ${r.rows} row(s) from single-user mode are unowned, but this instance has more than one account so they cannot be attributed automatically. See https://traceapps.github.io/docs/auth/local-users/`);
    } else if (r.rows) {
      logger.info(`[claim] adopted ${r.rows} row(s) left over from single-user mode into user ${r.repaired}`);
    }
  } catch (e) {
    logger.warn(`[claim] orphan repair skipped: ${e.message}`);
  }

  // Without accounts, a program followed from before its start was kept
  // gets one, so a calendar program moves (lib/solo-program.js, issue
  // #121). Idempotent; a read of it does the same.
  try {
    const { migrateSoloStart } = await import('./lib/solo-program.js');
    const start = migrateSoloStart();
    if (start) logger.info(`[programs] the program followed without accounts counts its weeks from ${start}`);
  } catch (e) {
    logger.warn(`[programs] program start migration skipped: ${e.message}`);
  }
});

import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import db from '../db.js';
import { sessionVersion, checkSession } from '../lib/session-version.js';
import { endSession, sessionEnded } from '../lib/ended-sessions.js';
import { resolveSessionSecret, isWeakTokenKey, isWeakRecoveryToken } from '../lib/session-secret.js';

// In production, refuse to start without an explicit JWT_SECRET.
if (process.env.NODE_ENV === 'production' && !process.env.JWT_SECRET) {
  console.error('[FATAL] JWT_SECRET is required in production. Generate one with: openssl rand -base64 48');
  process.exit(1);
}
// The secret sessions are signed with: JWT_SECRET, or one of this server's
// own kept next to the database. Never a value anyone can read in the source
// code or the docs (lib/session-secret.js).
export const SESSION_SECRET = resolveSessionSecret();
export const JWT_SECRET = SESSION_SECRET.secret;
if (SESSION_SECRET.replaced) {
  console.warn('[WARN] JWT_SECRET is set to a value from the examples, which anyone can read, so it is not used. Set your own (openssl rand -base64 48).');
}
if (SESSION_SECRET.source === 'env' && JWT_SECRET.trim().length < 32) {
  console.warn('[WARN] JWT_SECRET is short, so it could be guessed. Use a long random one (openssl rand -base64 48).');
}
if (isWeakTokenKey(process.env.TOKEN_ENC_KEY)) {
  console.warn('[WARN] TOKEN_ENC_KEY is set to a value from the examples, which anyone can read, so it is not used. Set your own (openssl rand -base64 48) or remove it.');
}
if (isWeakRecoveryToken(process.env.RECOVERY_TOKEN)) {
  console.warn('[WARN] RECOVERY_TOKEN is set to a value from the examples, which anyone can read, so Locked Out? is off. Set your own (openssl rand -base64 32).');
}
if (SESSION_SECRET.source === 'file') {
  console.warn(`[WARN] JWT_SECRET is not set: sessions are signed with this server's own secret, kept in ${SESSION_SECRET.file}. Sessions signed before it existed no longer work, so people sign in once more.`);
} else if (SESSION_SECRET.source === 'memory') {
  console.warn(`[WARN] JWT_SECRET is not set and ${SESSION_SECRET.file} can't be read or written: sessions last until the server restarts, and keys or tokens saved meanwhile won't open after it. Make the data folder writable, or set JWT_SECRET (openssl rand -base64 48).`);
}

// Sessions cap at 1 year regardless of session_hours setting (a "0" used to
// mean ~100 years which is pretty much forever — bad incident-recovery posture).
// Override via MAX_SESSION_HOURS env var if you absolutely need a longer session.
const MAX_SESSION_HOURS = parseInt(process.env.MAX_SESSION_HOURS || '8760', 10); // 1 year
// Default raised from 720h (30 days) to 8760h (1 year) on 2026-06-09 after
// users with biometric sign-in hit the silent 30-day token expiry. With
// biometric on, the JWT is essentially a refresh proxy — the actual auth
// gate is fingerprint/face on app open — so a 30-day expiry forces a
// password re-login every month without any security benefit. Admins who
// want shorter sessions still set Settings, Users, Session Duration.
function _resolveSessionHours() {
  const cfg = db.prepare("SELECT value FROM app_config WHERE key = 'session_hours'").get();
  const raw = cfg?.value != null && cfg.value !== '' ? parseInt(cfg.value) : 8760;
  if (!Number.isFinite(raw) || raw <= 0) return MAX_SESSION_HOURS;
  return Math.min(raw, MAX_SESSION_HOURS);
}

export function userMgmtActive() {
  return db.prepare('SELECT 1 FROM users LIMIT 1').get() != null;
}

/**
 * A session for a user row. `sv` is the account's session number
 * (lib/session-version.js). `authTime`: when the person last signed in, for
 * a session given again without a sign-in (a password change, Sign Out
 * Everywhere), so it never counts as a fresh sign-in (lib/link-grant.js).
 * `jti`: a random id, so two sign-ins of one account in the same second are
 * two sessions, and Sign Out on one device (lib/ended-sessions.js) never
 * ends the other.
 */
export function signToken(user, { authTime = null } = {}) {
  const hours = _resolveSessionHours();
  const claims = { id: user.id, username: user.username, role: user.role, sv: sessionVersion(user.id), jti: crypto.randomBytes(16).toString('hex') };
  if (Number.isFinite(authTime)) claims.auth_time = authTime;
  return jwt.sign(claims, JWT_SECRET, { expiresIn: `${hours}h` });
}

export function sessionMaxAge() {
  return _resolveSessionHours() * 60 * 60 * 1000;
}

// A session is a token signToken() made. Anything else signed with our
// secret that carries a `typ` (a two-step sign-in pending token is signed
// with a key of its own, so this is a second lock) is no session
// (nutritrace#222). Nor is one whose account signed every session out
// since it was made (lib/session-version.js), whichever way it came (the
// header, the cookie, or an image address's _lt_t), or one that Sign Out
// ended (`token` is listed in lib/ended-sessions.js): `_ended` notes that,
// so the answer can say so.
let _ended = false;
function _session(payload, token) {
  if (!(payload && typeof payload === 'object' && payload.typ == null)) return null;
  const { session, ended } = checkSession(payload);
  if (ended) _ended = true;
  if (session && sessionEnded(token)) { _ended = true; return null; }
  return session;
}

/** One of this server's sessions: the signature checks out with our secret
 *  (expired or not yet valid still counts as ours). */
function _ours(token) {
  try { jwt.verify(token, JWT_SECRET); return true; }
  catch (e) { return e?.name === 'TokenExpiredError' || e?.name === 'NotBeforeError'; }
}

export function authenticate(req, res, next) {
  // Accept token from cookie OR Authorization: Bearer header. Browser builds
  // (PWA) ride on the cookie; native Capacitor builds use the Bearer header
  // because the patched fetch in src/lib/apiFetch.js calls origFetch with
  // credentials:'omit' (Capacitor's WebView doesn't reliably persist
  // cross-launch cookies).
  //
  // The header, when it carries one of this server's sessions, is the
  // session: it is set on purpose for each request. The cookie rides along
  // with whatever the client's cookie jar still holds: on Android,
  // CapacitorHttp sends the jar too, and a sign-in stored there could be
  // another account's. Read first, it answered every request as that
  // account. One of ours that has expired is no session at all, never a
  // fall-back to the cookie. A header that isn't one of ours (a reverse
  // proxy's own Authorization, oauth2-proxy and the like, or an API token,
  // which its own routes check) is left alone, and the cookie decides as
  // it always did.
  //
  // req.authVia says which one decided ('bearer' | 'cookie' | 'image' | null), for any
  // check that a cookie-borne session needs and a header-borne one doesn't.
  // (This server has no CSRF middleware. The cookie is SameSite=Lax, so a
  // page on another site can't send it with a write, and CORS (lib/cors.js)
  // lets only the app's own addresses set a header or read an answer. A page
  // on the same site, such as a subdomain, still sends the cookie with a
  // plain form post: CORS never stops a request that needs no preflight.)
  // req.sessionEnded: the session was ours and good, but the account signed
  // it out since (a password change, Sign Out Everywhere).
  _ended = false;
  const auth = req.headers.authorization;
  const bearer = auth?.startsWith('Bearer ') ? auth.slice(7) : null;
  if (bearer && _ours(bearer)) {
    req.authVia = 'bearer';
    try { req.user = _session(jwt.verify(bearer, JWT_SECRET), bearer); } catch { req.user = null; }
    req.sessionEnded = _ended;
    return next();
  }
  let token = req.cookies?.lt_token;
  req.authVia = token ? 'cookie' : null;
  // Query-param fallback for asset URLs that go through the WebView's image
  // loader (<img src=...>) on native. Such requests can't carry a Bearer
  // header AND Capacitor's WebView doesn't reliably persist the cookie
  // across launches, so the only token channel left is the query string.
  // Only used for GET — POST/PUT requests must use cookie or Bearer.
  if (!token && req.method === 'GET' && req.query?._lt_t) {
    token = String(req.query._lt_t);
    // Said apart from the cookie and the header, for checks that take only
    // those (a fresh check before linking a provider, nutritrace#222).
    req.authVia = 'image';
  }
  if (!token) { req.user = null; req.sessionEnded = false; return next(); }
  try {
    req.user = _session(jwt.verify(token, JWT_SECRET), token);
  } catch {
    req.user = null;
  }
  req.sessionEnded = _ended;
  next();
}

/**
 * Sign Out: ends the session this request came with at the server
 * (lib/ended-sessions.js), in the header (the Android app, the watch) and
 * in the cookie (a browser) alike; the Android app's HTTP layer can carry
 * both. Only a session of ours that is still good is listed: anything else
 * (no token, someone else's, one that ran out) is left alone, and Sign Out
 * answers ok all the same.
 */
export function endRequestSession(req) {
  const auth = req.headers.authorization;
  for (const token of [auth?.startsWith('Bearer ') ? auth.slice(7) : null, req.cookies?.lt_token]) {
    if (!token) continue;
    let payload = null;
    try { payload = jwt.verify(token, JWT_SECRET); } catch { continue; }
    if (!(payload && typeof payload === 'object' && payload.typ == null)) continue;
    try { endSession(token, payload); } catch (e) { console.warn('[sessions] Sign Out could not end the session at the server:', e?.message || e); }
  }
}

/** What a request whose session was signed out is told, beside the 401. */
export const SESSION_ENDED = {
  error: 'You were signed out on this device. Sign in again.',
  session_ended: true,
};

export function requireAuth(req, res, next) {
  if (!userMgmtActive()) return next();
  if (!req.user) return res.status(401).json(req.sessionEnded ? SESSION_ENDED : { error: 'Not authenticated' });
  next();
}

export function requireAdmin(req, res, next) {
  if (!userMgmtActive()) return next();  // single-user mode = effectively admin
  if (!req.user || req.user.role !== 'admin') return res.status(403).json({ error: 'Admin only' });
  next();
}

export function requireTrainerOrAdmin(req, res, next) {
  if (!userMgmtActive()) return next();
  if (!req.user) return res.status(401).json(req.sessionEnded ? SESSION_ENDED : { error: 'Not authenticated' });
  if (req.user.role !== 'admin' && req.user.role !== 'trainer') {
    return res.status(403).json({ error: 'Trainer or admin access required' });
  }
  next();
}

/** Get user_id for DB queries: null in single-user, req.user.id in multi-user */
export function uid(req) {
  return userMgmtActive() ? req.user?.id ?? null : null;
}

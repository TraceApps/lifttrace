import { Router } from 'express';
import db from '../db.js';
import { wrap } from '../logger.js';
import { requireAuth, userMgmtActive, uid } from '../middleware/auth.js';
import { writeSoloKeys } from '../lib/solo-program.js';
import { STARTER_NAMES } from '../seed-templates.js';
import { decide } from '../lib/newer-wins.js';
import { resetWins } from '../lib/deleted-rows.js';
import { pushNotify } from '../lib/push-notify.js';
import { deleteMediaForUser } from '../lib/body-stat-media.js';
import { deleteMediaForUser as deleteSetMediaForUser } from '../lib/set-media.js';
import { fetchChecked, serviceBase } from '../lib/ssrf-guard.js';
import { clientSetting, readSettingRaw, settingToStore } from '../lib/secret-settings.js';

// Push services usually live on the home network, so that's allowed for
// every account; the address is still checked, and a redirect only
// followed on the same server.
async function _sendPush(url, init) {
  const res = await fetchChecked(url, init, { allowPrivate: true, maxRedirects: 3, sameOrigin: true });
  if (res.ok) { try { await res.body?.cancel(); } catch {} }
  return res;
}

// The service's own short error ("unauthorized"), never its raw reply.
async function _pushErrorMessage(resp) {
  const raw = await resp.text().catch(() => '');
  try {
    const j = JSON.parse(raw);
    for (const v of [j?.errorDescription, j?.error?.message, j?.error, j?.message]) {
      if (typeof v === 'string' && v) return `: ${v.slice(0, 100)}`;
    }
  } catch {}
  return '';
}

const router = Router();
router.use(requireAuth);

router.get('/', wrap((req, res) => {
  if (!userMgmtActive() || !req.user) return res.json({});
  const rows = db.prepare('SELECT key, value FROM user_settings WHERE user_id = ?').all(req.user.id);
  const out = {};
  for (const { key, value } of rows) {
    let v; try { v = JSON.parse(value); } catch { v = value; }
    // A secret only the server uses is said to be set, never sent (TraceApps/cooktrace#92).
    out[key] = clientSetting(key, v);
  }
  res.json(out);
}));

router.put('/', wrap((req, res) => {
  if (!userMgmtActive() || !req.user) return res.json({ ok: true });
  const { key, value } = req.body;
  if (!key) return res.status(400).json({ error: 'key required' });
  // The newer edit of a setting stays (lib/newer-wins.js). Losing, the row
  // is still written (as it is), so its change time moves and the device
  // gets the value that stays with its next pull.
  const existing = db.prepare('SELECT * FROM user_settings WHERE user_id = ? AND key = ?').get(req.user.id, key);
  // Reset (Clear All Settings) after this change was made: it stays reset,
  // and the device that sent it goes back to the default with its next pull.
  if (!existing && resetWins(req, req.user.id, key)) return res.json({ ok: true, value: null, reset: true });
  // A secret is stored encrypted, and the placeholder sent back for one
  // leaves it be (TraceApps/cooktrace#92).
  const sent = value === undefined ? undefined : settingToStore(key, value, existing?.value ?? null);
  if (value !== undefined && sent === undefined) return res.json({ ok: true, value: clientSetting(key, readSettingRaw(key, existing?.value ?? 'null')) });
  // Compared as stored (JSON text): an object sent is the same setting as
  // the same object kept.
  const { keep, times } = decide(req, existing, { value: sent }, { fields: ['value'] });
  const stays = existing && keep.has('value') ? existing.value : sent;
  db.prepare('INSERT OR REPLACE INTO user_settings (user_id, key, value, field_times) VALUES (?, ?, ?, ?)')
    .run(req.user.id, key, stays, times);
  res.json({ ok: true, value: clientSetting(key, readSettingRaw(key, stays ?? 'null')) });
}));

router.delete('/', wrap((req, res) => {
  if (userMgmtActive() && req.user) {
    db.prepare('DELETE FROM user_settings WHERE user_id = ?').run(req.user.id);
  }
  res.json({ ok: true });
}));

// Clear all workout data for the current user (keeps exercises, settings,
// account). `IS`: without accounts the owner is NULL, which `= ?` never matches.
router.delete('/clear-data', wrap((req, res) => {
  const userId = uid(req);
  db.transaction(() => {
    for (const t of ['workout_log', 'cardio_log', 'body_stats_log', 'excused_days', 'ai_chat_history']) {
      db.prepare(`DELETE FROM ${t} WHERE user_id IS ?`).run(userId);
    }
    // The user's own programs and their days; the starter ones stay.
    const mine = db.prepare('SELECT id, name, visibility FROM programs WHERE created_by IS ?').all(userId)
      .filter(p => userId != null || p.visibility !== 'shared' || !STARTER_NAMES.includes(p.name));
    for (const p of mine) {
      db.prepare('DELETE FROM workout_templates WHERE program_id = ?').run(p.id);
      db.prepare('DELETE FROM programs WHERE id = ?').run(p.id);
    }
    db.prepare('DELETE FROM program_assignments WHERE assigned_to IS ?').run(userId);
    // The program followed without accounts (an assignment with them).
    if (userId == null) writeSoloKeys({ id: null });
  })();
  // Progress photos and set videos own files on disk, so they need the
  // file-aware helpers rather than a plain row delete, or those are orphaned.
  deleteMediaForUser(userId);
  deleteSetMediaForUser(userId);
  res.json({ ok: true });
}));

// Push test — sends a test notification via the specified push service
router.post('/push-test', wrap(async (req, res) => {
  const { service, title, message, priority } = req.body;
  const userId = uid(req);

  // Read user's stored push config
  function getSetting(key) {
    if (!userId) return null;
    const row = db.prepare('SELECT value FROM user_settings WHERE user_id = ? AND key = ?').get(userId, key);
    if (!row) return null;
    return readSettingRaw(key, row.value);
  }

  const svc = service || getSetting('notifPushService') || 'none';
  const t = title || 'LiftTrace';
  const m = message || 'Test notification — push service connected!';
  const p = priority || 5;

  try {
    if (svc === 'gotify') {
      const url = getSetting('gotifyUrl');
      const token = getSetting('gotifyToken');
      if (!url || !token) throw new Error('Gotify URL and token required');
      const r = await _sendPush(`${serviceBase(url) ?? url}/message?token=${encodeURIComponent(token)}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: t, message: m, priority: p }),
      });
      if (!r.ok) throw new Error(`Gotify returned ${r.status}${await _pushErrorMessage(r)}`);
    } else if (svc === 'ntfy') {
      const url = getSetting('ntfyUrl') || 'https://ntfy.sh';
      const topic = getSetting('ntfyTopic');
      const token = getSetting('ntfyToken');
      if (!topic) throw new Error('ntfy topic required');
      const headers = { Title: t, Priority: String(Math.min(5, Math.ceil(p / 2))) };
      if (token) headers.Authorization = `Bearer ${token}`;
      const r = await _sendPush(`${serviceBase(url) ?? url}/${encodeURIComponent(topic)}`, { method: 'POST', headers, body: m });
      if (!r.ok) throw new Error(`ntfy returned ${r.status}${await _pushErrorMessage(r)}`);
    } else if (svc === 'apprise') {
      const url = getSetting('appriseUrl');
      const tag = getSetting('appriseTag');
      if (!url) throw new Error('Apprise URL required');
      const payload = { title: t, body: m, type: 'info' };
      if (tag) payload.tag = tag;
      const r = await _sendPush(`${serviceBase(url) ?? url}/notify`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (!r.ok) throw new Error(`Apprise returned ${r.status}${await _pushErrorMessage(r)}`);
    } else {
      throw new Error('No push service configured');
    }
    res.json({ ok: true });
  } catch(e) {
    res.status(400).json({ error: e.message });
  }
}));

export default router;

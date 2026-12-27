/**
 * local-backup.js — JSON snapshot of the local SQLite database + local
 * uploaded media, produced entirely on-device.
 *
 * Used in Capacitor standalone mode where the server-driven full backup
 * (ZIP of server DB + uploads) isn't reachable. The user gets:
 *   - exportBackup() → write JSON file to Documents + Share sheet
 *   - importBackup(json) → restore from a previously-exported JSON
 *
 * Format (schemaVersion 2, current):
 *   {
 *     version: 2,
 *     app: 'lifttrace',
 *     exportedAt: ISO timestamp,
 *     schemaVersion: 2,
 *     tables: { name: rows[] },
 *     settings: { key: value },   (backups before v1.5.0-dev06 have none)
 *     uploads: { 'lifttrace-uploads/<file>': '<base64>' }
 *   }
 *
 * Format (schemaVersion 1, legacy): same shape without the `uploads`
 * field. `importBackup()` reads either — v1 restores DB tables only and
 * leaves the local uploads directory untouched, matching the app's
 * pre-rc.8 behaviour so backups taken on older builds still restore.
 */

import { Filesystem, Directory, Encoding } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';
import { isNative } from './platform.js';
import { dbQuery, dbExec, getSyncMeta } from './db-native.js';
import { DB } from './db.js';
import { WRITE_ONLY_SETTINGS, ENCRYPTED_SETTINGS } from '../../server/lib/secret-setting-keys.js';
import { say } from './say.js';

const BACKUP_DIR  = 'lifttrace-backups';
const UPLOADS_DIR = 'lifttrace-uploads';
const SCHEMA_VERSION = 2;

const TABLES = [
  'users',
  'user_settings',
  'app_config',
  'ai_chat_history',
  'exercises',
  'programs',
  'workout_templates',
  'program_assignments',
  'workout_log',
  'body_stats_log',
  // Excused days (issue #121). A backup from before them has none, and a
  // restore replaces everything, so it restores none.
  'excused_days',
  'coach_prescriptions',
  'cardio_log',
  // What was deleted inside a workout: one made after the backup would take
  // a restored set away again on the next save, so they go with the rest.
  'workout_tombstones',
  // Which server rows the phone's own came from (after Disconnect), by id:
  // only true together with the rows above.
  'row_origin',
];

// The app reads its settings from its own storage; the ones a server would
// keep are in user_settings as well. Left out of both: keys and passwords
// (the file is in the open, in Documents), and this phone's backup schedule.
const _backedUp = (key) => !WRITE_ONLY_SETTINGS.has(key) && !ENCRYPTED_SETTINGS.has(key)
  && !key.startsWith('localBackup') && !/^u\d+_/.test(key);
const _settings = () => Object.fromEntries(Object.entries(DB.getAllSettings()).filter(([k]) => _backedUp(k)));

async function _ensureDir(path) {
  try { await Filesystem.mkdir({ path, directory: Directory.Data, recursive: true }); } catch {}
}

/** Read every file in Directory.Data/lifttrace-uploads and return them
 *  as a `{ 'lifttrace-uploads/<name>': '<base64>' }` map. Missing dir
 *  or unreadable files are silently skipped. */
async function _readUploads() {
  const uploads = {};
  let entries;
  try {
    const list = await Filesystem.readdir({ path: UPLOADS_DIR, directory: Directory.Data });
    entries = list?.files || [];
  } catch {
    return uploads;
  }
  for (const f of entries) {
    // Older Capacitor plugin versions return string names; newer ones
    // return { name, type, size, mtime } objects. Handle both.
    const name = typeof f === 'string' ? f : (f?.name || '');
    if (!name) continue;
    try {
      const data = await Filesystem.readFile({
        path: `${UPLOADS_DIR}/${name}`,
        directory: Directory.Data,
      });
      const b64 = typeof data?.data === 'string' ? data.data : '';
      if (b64) uploads[`${UPLOADS_DIR}/${name}`] = b64;
    } catch {}
  }
  return uploads;
}

/**
 * Dump every table + optionally every local upload to a single JSON
 * document.
 *
 * @param {object} [opts]
 * @param {boolean} [opts.includeUploads=true] base64-inline every file
 *   in Directory.Data/lifttrace-uploads. Disable for a smaller,
 *   metadata-only dump (custom-exercise images will restore as broken
 *   references, matching the pre-rc.8 behaviour).
 */
export async function buildBackup(opts = {}) {
  const includeUploads = opts.includeUploads !== false;
  const out = {
    version: SCHEMA_VERSION,
    app: 'lifttrace',
    exportedAt: new Date().toISOString(),
    schemaVersion: SCHEMA_VERSION,
    tables: {},
  };
  for (const t of TABLES) {
    out.tables[t] = await dbQuery(`SELECT * FROM ${t}`, []);
  }
  out.tables.user_settings = out.tables.user_settings.filter(r => _backedUp(r.key));
  out.settings = _settings();
  if (includeUploads) {
    out.uploads = await _readUploads();
  }
  return out;
}

/**
 * Write a backup to Documents, next to the scheduled ones, and (optionally)
 * open the system Share sheet so the user can save it elsewhere. Set `opts.includeUploads = false` to produce a much
 * smaller metadata-only JSON.
 */
export async function exportBackup({ share = true, includeUploads = true } = {}) {
  if (!isNative) throw new Error('Local backup is Capacitor-only');
  try { await Filesystem.mkdir({ path: BACKUP_DIR, directory: Directory.Documents, recursive: true }); } catch {}
  const data = await buildBackup({ includeUploads });
  const json = JSON.stringify(data);
  // Named in this device's own time (TraceApps/notetrace#44).
  const { localFileStamp } = await import('./file-stamp.js');
  const name = `${BACKUP_DIR}/lifttrace-${localFileStamp()}.json`;
  const write = (directory) => Filesystem.writeFile({ path: name, data: json, directory, encoding: Encoding.UTF8, recursive: true });
  let writeRes, saved = true;
  try { writeRes = await write(Directory.Documents); }
  catch (e) {
    // Documents can't be written (the storage permission refused on Android 10
    // and older): the share sheet still saves it.
    if (!share) throw e;
    saved = false;
    writeRes = await write(Directory.Cache);
  }
  if (share) {
    try {
      await Share.share({
        title: say('settings_backup.share_title', 'LiftTrace backup'),
        text: say('settings_backup.share_text', `Backup exported ${data.exportedAt}`, { date: data.exportedAt }),
        url: writeRes?.uri,
        dialogTitle: say('settings_backup.share_save', 'Save LiftTrace backup'),
      });
    } catch (e) { if (!saved) throw e; } // user cancelled — file is still written
  }
  return { name, path: writeRes?.uri, sizeBytes: json.length };
}

/**
 * Restore from a previously-exported JSON object. Replaces local data
 * entirely, or (anything wrong with the file, storage full) changes none of
 * it. Caller should confirm with the user first.
 *
 * v1 backups (rc.7 and earlier) have no uploads: the uploads directory is
 * left as it is, so restoring one doesn't wipe media the user has kept.
 */
export async function importBackup(jsonOrText) {
  if (!isNative) throw new Error('Local backup is Capacitor-only');
  let data = jsonOrText;
  if (typeof data === 'string') { try { data = JSON.parse(data); } catch { data = null; } }
  if (data?.app !== 'lifttrace' || !Array.isArray(data.tables?.workout_log)) {
    throw Object.assign(new Error(say('settings_backup.not_a_backup', 'Not a LiftTrace backup file')), { code: 'NOT_A_BACKUP' });
  }

  // The keys and passwords on this phone stay, and none come from the file
  // (scheduled backups had them before v1.5.0-dev06).
  const secret = [...WRITE_ONLY_SETTINGS, ...ENCRYPTED_SETTINGS];
  const statements = TABLES.map(t => (t === 'user_settings'
    ? { statement: `DELETE FROM user_settings WHERE key NOT IN (${secret.map(() => '?').join(', ')})`, values: secret }
    : { statement: `DELETE FROM ${t}`, values: [] }));
  let block = Number(await getSyncMeta('id_block')) || 0;
  for (const t of TABLES) {
    // Only this version's columns: a backup from another version may have others.
    const known = new Set((await dbQuery(`PRAGMA table_info(${t})`, [])).map(c => c.name));
    for (const row of data.tables[t] || []) {
      const cols = Object.keys(row).filter(c => known.has(c));
      if (!cols.length || (t === 'user_settings' && !_backedUp(row.key))) continue;
      // Ids given at a Disconnect (sync.js _ownId): the next ones start after.
      if (Number(row.id) <= -5e15) block = Math.max(block, Math.floor((-Number(row.id) - 5e15) / 1e12));
      statements.push({
        statement: `INSERT OR REPLACE INTO ${t} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`,
        values: cols.map(c => (row[c] !== null && typeof row[c] === 'object' ? JSON.stringify(row[c]) : row[c])),
      });
    }
  }

  // v2+: write uploads back so custom-exercise / avatar images round-trip.
  // Before the data: a full phone stops here, with nothing replaced.
  let restoredUploads = 0;
  if (data.uploads && typeof data.uploads === 'object') {
    await _ensureDir(UPLOADS_DIR);
    for (const [key, b64] of Object.entries(data.uploads)) {
      // Only paths inside our uploads directory: a tampered backup can't
      // write files anywhere else.
      if (!key.startsWith(`${UPLOADS_DIR}/`) || key.includes('..')) continue;
      if (typeof b64 !== 'string' || !b64) continue;
      await Filesystem.writeFile({ path: key, data: b64, directory: Directory.Data });
      restoredUploads++;
    }
  }

  statements.push({ statement: `INSERT OR REPLACE INTO sync_meta (key, value) VALUES ('id_block', ?)`, values: [String(block)] });

  await dbExec(statements);

  if (!data.settings) {
    // Before v1.5.0-dev06 a backup had only the table's.
    for (const { key, value } of data.tables.user_settings || []) {
      if (!_backedUp(key)) continue;
      try { DB.setSetting(key, JSON.parse(value)); } catch { DB.setSetting(key, value); }
    }
  } else {
    // One not in the backup wasn't set then.
    for (const key of Object.keys(_settings())) if (!(key in data.settings)) DB.removeSetting(key);
    for (const [key, value] of Object.entries(data.settings)) if (_backedUp(key)) DB.setSetting(key, value);
  }
  return { ok: true, tables: TABLES.length, uploads: restoredUploads };
}

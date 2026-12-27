/**
 * exerciseShare.js — single-exercise JSON export + import (file or URL).
 *
 * Format (v1):
 *   {
 *     format: 'lifttrace-exercise',
 *     version: 1,
 *     exportedAt: ISO timestamp,
 *     exercise: {
 *       name, category, primary_muscles[], secondary_muscles[], equipment[],
 *       instructions, tips, img_url, gif_url, video_url, load_type
 *     }
 *   }
 *
 * Notes:
 *   - id, source, created_by, is_global, favorite are stripped on export —
 *     they're local-to-the-instance.
 *   - Media is referenced by URL (not inlined). Recipients fetch the assets
 *     on-demand. Keeps shared files tiny and link-able from a community repo
 *     of plain .json files.
 *   - The importer creates a fresh custom exercise on the recipient side
 *     (source='custom', is_global=0). Existing exercises with the same name
 *     get a numeric suffix.
 */

import { isNative } from './platform.js';
import { LtApi } from './api.js';
import { say } from './say.js';

const FORMAT = 'lifttrace-exercise';
const VERSION = 1;

// Fields preserved across export → import. Anything outside this list
// is dropped so installation-specific identifiers don't leak.
const PORTABLE_FIELDS = [
  'name', 'category',
  'primary_muscles', 'secondary_muscles', 'equipment',
  'instructions', 'tips',
  'img_url', 'gif_url', 'video_url',
  'load_type',
  'set_type',
];

function _toPortable(exercise) {
  const out = {};
  for (const k of PORTABLE_FIELDS) {
    if (exercise[k] != null) out[k] = exercise[k];
  }
  return out;
}

/**
 * Build the shareable payload + a filename derived from the exercise name.
 */
export function buildExerciseShare(exercise) {
  const payload = {
    format: FORMAT,
    version: VERSION,
    exportedAt: new Date().toISOString(),
    exercise: _toPortable(exercise),
  };
  const safeName = (exercise.name || 'exercise')
    .replace(/[^a-z0-9_-]+/gi, '-')
    .replace(/^-+|-+$/g, '')
    .toLowerCase() || 'exercise';
  const filename = `${safeName}.lifttrace-exercise.json`;
  return { payload, filename, json: JSON.stringify(payload, null, 2) };
}

/**
 * Deliver the exercise JSON to the user — direct download on PWA,
 * write-to-device + Share intent on Android.
 */
export async function exportExercise(exercise) {
  const { json, filename } = buildExerciseShare(exercise);

  if (isNative) {
    const { Filesystem, Directory, Encoding } = await import('@capacitor/filesystem');
    const { Share } = await import('@capacitor/share');
    const dir = 'lifttrace-exports';
    try { await Filesystem.mkdir({ path: dir, directory: Directory.Cache, recursive: true }); } catch {}
    const path = `${dir}/${filename}`;
    const writeRes = await Filesystem.writeFile({
      path,
      data: json,
      directory: Directory.Cache,
      encoding: Encoding.UTF8,
    });
    try {
      await Share.share({
        title: say('exercise_share.title', 'LiftTrace exercise'),
        text: exercise.name || filename,
        url: writeRes?.uri,
        dialogTitle: say('exercise_share.dialog', 'Share exercise'),
      });
    } catch { /* user dismissed; file is still on device */ }
    return;
  }

  const blob = new Blob([json], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename;
  document.body.appendChild(a); a.click(); document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * Validate a parsed payload + return just the portable exercise fields
 * ready to send to POST /api/exercises. Throws a clear Error on any issue
 * the caller can surface in a toast.
 */
export function parseSharePayload(raw) {
  let obj;
  if (typeof raw === 'string') {
    try { obj = JSON.parse(raw); }
    catch { throw new Error(say('exercise_share.invalid_json', 'File is not valid JSON')); }
  } else {
    obj = raw;
  }
  if (!obj || typeof obj !== 'object') throw new Error(say('exercise_share.empty', 'File is empty or not an object'));
  if (obj.format !== FORMAT) throw new Error(say('exercise_share.wrong_format', 'File is not a LiftTrace exercise export'));
  if (obj.version !== VERSION) throw new Error(say('exercise_share.version', `Unsupported format version ${obj.version}`, { version: String(obj.version) }));
  if (!obj.exercise || typeof obj.exercise !== 'object') throw new Error(say('exercise_share.no_data', 'Missing exercise data'));
  if (!obj.exercise.name || typeof obj.exercise.name !== 'string') throw new Error(say('exercise_share.no_name', 'Exercise has no name'));
  // Drop everything outside the allowlist — defends against future-version
  // payloads that smuggle in fields like id / created_by / source.
  return _toPortable(obj.exercise);
}

/** Read a File from a picker, parse + validate, return the importable exercise. */
export async function readSharedExerciseFile(file) {
  const text = await file.text();
  return parseSharePayload(text);
}

/**
 * Fetch a community-repo URL and return the importable exercise. Accepts
 * direct .json links (e.g. `https://raw.githubusercontent.com/.../foo.json`)
 * or github.com blob URLs (auto-rewritten to raw).
 */
export async function fetchSharedExerciseUrl(rawUrl) {
  let url = (rawUrl || '').trim();
  if (!url) throw new Error(say('exercise_share.url_required', 'URL required'));
  if (!/^https?:\/\//i.test(url)) throw new Error(say('exercise_share.url_scheme', 'URL must start with http:// or https://'));
  // github.com/<user>/<repo>/blob/<ref>/<path> → raw.githubusercontent.com
  const ghBlob = url.match(/^https?:\/\/github\.com\/([^/]+)\/([^/]+)\/blob\/(.+)$/i);
  if (ghBlob) {
    url = `https://raw.githubusercontent.com/${ghBlob[1]}/${ghBlob[2]}/${ghBlob[3]}`;
  }
  let res;
  try { res = await fetch(url, { redirect: 'follow' }); }
  catch (e) {
    const reason = e.message || say('exercise_share.fetch_failed', 'fetch failed');
    throw new Error(say('exercise_share.unreachable', `Could not reach URL: ${reason}`, { reason }));
  }
  if (!res.ok) throw new Error(say('exercise_share.url_status', `URL returned ${res.status} ${res.statusText}`, { status: String(res.status), text: res.statusText }));
  const text = await res.text();
  return parseSharePayload(text);
}

/** Send a parsed payload through LtApi.createExercise. */
export async function importSharedExercise(payload) {
  return LtApi.createExercise(payload);
}

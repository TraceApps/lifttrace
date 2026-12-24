/**
 * Progress photos and set videos, which the on-device API doesn't have (the
 * Android app keeps them on a server only). Same answers as
 * server/routes/body-stats.js and set-media.js; the files are data URLs.
 */
import { dbQuery, dbRun } from '../src/lib/db-native.js';

const table = () => dbRun(`CREATE TABLE IF NOT EXISTS demo_media (
  id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT, date TEXT, url TEXT, workout_id INTEGER, exercise_uuid TEXT,
  set_uuid TEXT, mime TEXT, duration_sec REAL, size_bytes INTEGER, created_at TEXT DEFAULT (datetime('now')))`);

const video = r => ({
  id: r.id, workout_id: r.workout_id, date: r.date, exercise_uuid: r.exercise_uuid, set_uuid: r.set_uuid,
  duration_sec: r.duration_sec, size_bytes: r.size_bytes, mime: r.mime, created_at: r.created_at, file_url: r.url,
});

/** Resolves to undefined when the path isn't one of these. */
export async function answerMedia(method, path, query, body) {
  const [, photos, id, file] = path.match(/^\/api\/(body-stats\/photos|set-media)(?:\/([^/]+))?(\/file)?$/) || [];
  if (!photos) return undefined;
  await table();
  const kind = photos === 'set-media' ? 'video' : 'photo';
  if (method === 'DELETE') { await dbRun('DELETE FROM demo_media WHERE id = ?', [Number(id)]); return { ok: true }; }
  if (method === 'POST' && id === 'cleanup') {
    const old = await dbQuery(`SELECT id FROM demo_media WHERE kind = 'video' AND date < ?`, [body.before]);
    await dbRun(`DELETE FROM demo_media WHERE kind = 'video' AND date < ?`, [body.before]);
    return { deleted: old.length };
  }
  if (method === 'POST') {
    const date = kind === 'photo' ? body.date : (await dbQuery('SELECT date FROM workout_log WHERE id = ?', [body.workout_id]))[0]?.date;
    const { lastId } = await dbRun(
      `INSERT INTO demo_media (kind, date, url, workout_id, exercise_uuid, set_uuid, mime, duration_sec, size_bytes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [kind, date, body.url, body.workout_id ?? null, body.exercise_uuid ?? null, body.set_uuid ?? null, body.mime ?? null, body.duration_sec ?? null, body.size_bytes ?? null]);
    const row = (await dbQuery('SELECT * FROM demo_media WHERE id = ?', [lastId]))[0];
    return kind === 'photo' ? { photo: row } : video(row);
  }
  if (file) return { file: (await dbQuery('SELECT url FROM demo_media WHERE id = ?', [Number(id)]))[0]?.url };
  if (id === 'usage') return (await dbQuery(`SELECT COUNT(*) AS clips, COALESCE(SUM(size_bytes), 0) AS bytes, MIN(date) AS oldest FROM demo_media WHERE kind = 'video'`))[0];
  if (kind === 'video') {
    const [column, value] = query.workout_id ? ['workout_id', Number(query.workout_id)] : ['date', query.date];
    return { media: (await dbQuery(`SELECT * FROM demo_media WHERE kind = 'video' AND ${column} = ?`, [value])).map(video) };
  }
  const rows = await dbQuery(`SELECT * FROM demo_media WHERE kind = 'photo' AND date BETWEEN ? AND ? ORDER BY date DESC, id DESC`, [query.start || '0', query.end || '9']);
  return { start: query.start, end: query.end, count: rows.length, photos: rows };
}

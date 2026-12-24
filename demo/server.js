/**
 * Answers the app's requests to its server. There is no server: the Android
 * app's on-device API (src/lib/api-native.js) answers from the database in
 * this browser. Nothing under /api or /uploads ever leaves the page.
 */
import { LtApiNative } from '../src/lib/api-native.js';
import { APP_VERSION } from '../src/lib/version.js';
import { dataUrl } from './files.js';
import { answerMedia } from './media.js';

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const refused = () => json({ error: 'Not available in the demo' }, 403);

// A server with no accounts.
const ANSWERS = {
  'GET /api/auth/status': { active: false, setup_required: false },
  'GET /api/auth/me': { user: null },
  'GET /api/health': { ok: true, version: APP_VERSION },
  'GET /api/app-config/defaults': {},
};
// These would fetch from other sites, or need keys or other people.
const REFUSED = /^\/api\/(exercises\/(sources\/import|sync-wger)|radio-proxy|proxy|subsonic|full-backup|ai\/chat|notify)(\/|$)/;

async function answer(method, path, query, init, real) {
  const fixed = ANSWERS[`${method} ${path}`];
  if (fixed) return json(fixed);
  if (REFUSED.test(path) || path.startsWith('/uploads/')) return refused();
  let body = init.body ?? null;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch { /* as it is */ } }
  if (/^\/api\/upload(\/|$)/.test(path)) {
    const file = body?.get?.('file');
    if (!file) return json({ error: 'No file' }, 400);
    const kind = file.type.startsWith('video/') ? 'video' : file.type === 'image/gif' ? 'gif' : 'img';
    try { return json({ url: await dataUrl(file), kind, mimeType: file.type, size: file.size }); }
    catch (e) { return json({ error: e.message }, 413); }
  }
  try {
    const media = await answerMedia(method, path, query, body);
    if (media) return media.file ? real(media.file) : json(media);
    return json((await LtApiNative.handle(method, path, body, query)) ?? (method === 'GET' ? null : {}));
  } catch (e) {
    return e instanceof LtApiNative._Unsupported ? refused() : json({ error: e.message || 'Failed' }, 500);
  }
}

export function installDemoServer(basePath) {
  const real = window.fetch.bind(window);
  window.fetch = async (input, init = {}) => {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url, location.href);
    const path = url.pathname.startsWith(`${basePath}/`) ? url.pathname.slice(basePath.length) : url.pathname;
    if (url.origin !== location.origin || !/^\/(api|uploads)\//.test(path)) return real(input, init);
    return answer((init.method || input.method || 'GET').toUpperCase(), path, Object.fromEntries(url.searchParams), init, real);
  };
}

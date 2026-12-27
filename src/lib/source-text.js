/**
 * Texts the server sends in English, in the app's language. An exercise
 * source, token scope or webhook event this app doesn't know keeps the words
 * it came with.
 */
const KEYS = {
  wger: 'settings_catalog.sources.wger',
  'free-db': 'settings_catalog.sources.free_db',
  exercisedb: 'settings_catalog.sources.exercisedb',
  'exercisedb-oss': 'settings_catalog.sources.exercisedb_oss',
};

export function sourceDescription(src, t) {
  // Without a server this one can't be imported, and says so.
  if (src.id === 'exercisedb' && /standalone/.test(src.description || '')) return t('settings_catalog.sources.exercisedb_local');
  return Object.hasOwn(KEYS, src.id) ? t(KEYS[src.id]) : src.description;
}

const SCOPES = {
  'mcp:read': 'settings_api_tokens.scopes.mcp_read',
  'mcp:write': 'settings_api_tokens.scopes.mcp_write',
  'mcp:destroy': 'settings_api_tokens.scopes.mcp_destroy',
};
const EVENTS = {
  'workout.completed': 'settings_webhooks.events.workout_completed',
  'body_stat.logged': 'settings_webhooks.events.body_stat_logged',
  'progress_photo.logged': 'settings_webhooks.events.progress_photo_logged',
  'pr.set': 'settings_webhooks.events.pr_set',
  'program.advanced': 'settings_webhooks.events.program_advanced',
  'cardio.logged': 'settings_webhooks.events.cardio_logged',
};

/** What an API token's scope allows; one this app doesn't know keeps the server's words. */
export const scopeDescription = (scope, sent, t) => (Object.hasOwn(SCOPES, scope) ? t(SCOPES[scope]) : sent || '');

/** What a webhook event is; the same for one this app doesn't know. */
export const eventDescription = (event, sent, t) => (Object.hasOwn(EVENTS, event) ? t(EVENTS[event]) : sent || '');

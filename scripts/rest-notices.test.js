/**
 * The rest's notifications follow the app's own settings (#182). With every
 * notification off in Settings, Notifications, "Rest complete" still came,
 * and Android listed Rest timer twice: the app made a channel of its own
 * beside the phone's. Now Device Notifications and a Rest Timer switch decide
 * whether the rest shows anything; the rest still runs, rings and reaches the
 * watch. Device Notifications covers the scheduled reminders too, and those
 * have a Reminders channel of their own instead of the plugin's default.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const store = read('../src/stores/restTimer.js');
const notif = read('../src/lib/notifications.js');
const J = '../android/app/src/main/java/com/lifttrace/app/';

test('one Rest timer channel: the phone\'s own, and the app\'s old one deleted', () => {
  assert.match(store, /const REST_TIMER_CHANNEL_FINISH = 'rest-timer-finish';/);
  assert.match(read(J + 'RestShade.java'), /static final String CHANNEL_ID = "rest-timer-finish";/);
  assert.match(read(J + 'RestTimerCueReceiver.java'), /CHANNEL_ID = "rest-timer-finish";/);
  const stale = store.slice(store.indexOf('const stale = ['), store.indexOf('];', store.indexOf('const stale = [')));
  assert.match(stale, /'lifttrace_rest_v6_finish'/, 'the second Rest timer is deleted where it was made');
  // Both makers name and describe it the same way.
  assert.match(store, /name:\s+say\('rest_bar\.channel', 'Rest timer'\),\s*\n\s*description: say\('rest_bar\.channel_desc', 'When a rest between sets is over'\),/);
  assert.match(read(J + 'RestShade.java'), /CHANNEL_ID, "Rest timer", NotificationManager\.IMPORTANCE_DEFAULT\);\s*\n\s*channel\.setDescription\("When a rest between sets is over"\);/);
});

test('Device Notifications and Rest Timer decide whether the rest shows anything', () => {
  assert.match(store, /function _restNotices\(\) \{\s*return !!get\(notifLocalEnabled\) && !!get\(notifRestTimer\);/);
  // Rest complete: no words, so the phone posts nothing (and the buzz still comes).
  assert.match(store, /title: _restNotices\(\) \? say\('rest_bar\.complete', 'Rest complete'\) : '', body,/);
  assert.match(read(J + 'RestTimerCueReceiver.java'), /if \(title == null \|\| title\.isEmpty\(\)\) return;/);
  // The fallback message without the cue plugin.
  assert.match(store, /if \(!_restNotices\(\)\) return;\s*\n\s*console\.log\(`\[restTimer\] scheduling finish notification/);
  // The countdown: quiet, kept and told to the watch, not shown.
  assert.match(store, /quiet: !_restNotices\(\),/);
  assert.match(read(J + 'RestTimerCuePlugin.java'), /r\.quiet = Boolean\.TRUE\.equals\(call\.getBoolean\("quiet", false\)\);/);
  const shade = read(J + 'RestShade.java');
  assert.match(shade, /r\.quiet = o\.optBoolean\("quiet"\);/);
  assert.match(shade, /o\.put\("quiet", r\.quiet\);/);
  assert.match(shade, /if \(r\.quiet\) \{ cancelNote\(ctx\); return; \}/);
  // Flipped mid-rest: the notification follows at once.
  assert.match(store, /for \(const setting of \[notifLocalEnabled, notifRestTimer\]\)/);
});

test('the Rest Timer switch is in Settings, Notifications, synced and searchable', () => {
  const settings = read('../src/stores/settings.js');
  assert.match(settings, /'notifWorkoutComplete', 'notifPRCelebrations', 'notifRestTimer',/);
  assert.match(settings, /export const notifRestTimer\s+= createSettingStore\('notifRestTimer',\s+true\);/);
  assert.match(read('../src/components/settings/SettingsNotifications.svelte'), /<Toggle bind:checked=\{\$notifRestTimer\} \/>/);
  const en = JSON.parse(read('../src/i18n/en.json'));
  assert.equal(en.settings_notifications.alerts.rest_timer, 'Rest Timer');
  assert.ok(en.settings_notifications.alerts.rest_timer_desc);
  assert.match(read('../src/routes/Settings.svelte'), /'rest timer','rest complete'/);
});

test('Device Notifications off: no scheduled reminder; reminders on a Reminders channel', () => {
  assert.match(notif, /const device = DB\.getSetting\('notifLocalEnabled', true\) !== false;/);
  for (const k of ['workout', 'streak', 'rest']) assert.match(notif, new RegExp(`${k}: +device && !!DB\\.getSetting`), k);
  assert.match(notif, /if \(weekly && device && DB\.getSetting\('notifWeeklySummary', false\)\)/);
  assert.match(notif, /const REMINDER_CHANNEL = 'lifttrace_reminders';/);
  assert.match(notif, /name: say\('notify\.reminders_channel', 'Reminders'\),/);
  assert.equal((notif.match(/channelId: REMINDER_CHANNEL/g) || []).length, 2, 'day reminders and the weekly summary');
  assert.match(read(J + 'ReminderWorker.java'), /CHANNEL_ID, "Reminders",/);
});

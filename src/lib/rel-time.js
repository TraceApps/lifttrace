// "3d ago" wording and date locales for the training screens, in the app's
// language. `t` is svelte-i18n's $_ (or anything with the same signature).

const DAY = 86400000;

/** The locale for formatting dates: the app's language, keeping the device's
 *  own region when it's the same language (en-GB stays en-GB). */
export function dateLocale(appLocale, device = globalThis.navigator?.language) {
  if (!appLocale) return undefined;
  const base = (tag) => String(tag || '').toLowerCase().split('-')[0];
  return base(device) === base(appLocale) ? device : appLocale;
}

const daysAgo = (days, t) => {
  if (days < 7) return t('coaching.time.days', { values: { n: days } });
  if (days < 30) return t('coaching.time.weeks', { values: { n: Math.round(days / 7) } });
  if (days < 365) return t('training.time.months', { values: { n: Math.round(days / 30) } });
  return t('training.time.years', { values: { n: Math.round(days / 365) } });
};

/** A calendar day (YYYY-MM-DD) against today: "today", "yesterday", "3d ago". */
export function relDay(dateStr, t, now = new Date()) {
  if (!dateStr) return '';
  const day = new Date(dateStr + 'T12:00:00');
  const today = new Date(now); today.setHours(12, 0, 0, 0);
  const diff = Math.round((today - day) / DAY);
  if (diff <= 0) return t('coaching.time.today');
  if (diff === 1) return t('coaching.time.yesterday');
  return daysAgo(diff, t);
}

/** A moment: "just now", "5m ago", "3h ago", "2d ago", then the date. */
export function relMoment(when, t, appLocale, now = Date.now()) {
  if (!when) return '';
  const mins = Math.round((now - new Date(when).getTime()) / 60000);
  if (mins <= 1) return t('coaching.time.just_now');
  if (mins < 60) return t('coaching.time.minutes', { values: { n: mins } });
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return t('coaching.time.hours', { values: { n: hrs } });
  const days = Math.round(hrs / 24);
  if (days < 7) return daysAgo(days, t);
  return new Date(when).toLocaleDateString(dateLocale(appLocale));
}

/** Short names, Sunday first, of the week's days, and of the months. */
export function weekdayNames(appLocale) {
  const f = new Intl.DateTimeFormat(dateLocale(appLocale), { weekday: 'short' });
  return Array.from({ length: 7 }, (_, i) => f.format(new Date(2023, 0, 1 + i)).replace(/\.$/, '').slice(0, 2));
}
export function monthNames(appLocale) {
  const f = new Intl.DateTimeFormat(dateLocale(appLocale), { month: 'short' });
  return Array.from({ length: 12 }, (_, i) => f.format(new Date(2023, i, 1)));
}

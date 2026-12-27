/**
 * A text in the app's language for code outside a component. `english` is
 * what it says when i18n isn't started: tests and very early boot.
 */
import { get } from 'svelte/store';
import { _ } from 'svelte-i18n';

export function say(key, english, values) {
  try {
    const said = get(_)(key, values ? { values } : undefined);
    if (said && said !== key) return said;
  } catch { /* i18n not started */ }
  return english;
}

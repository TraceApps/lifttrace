/**
 * Program actions shared by the Programs list and the program detail page.
 *
 * The preview pane on a wide screen needs the same actions the detail page
 * offers, and a second copy of them is how the Load Type chooser ended up
 * with three implementations. These are the pieces with no UI of their own,
 * so both callers can own their own menus and dialogs.
 */
import { LtApi } from './api.js';
import { say } from './say.js';

const _copy = (name, n) => (n
  ? say('programs.copy_name_n', `${name} (Copy ${n})`, { name, n: String(n) })
  : say('programs.copy_name', `${name} (Copy)`, { name }));

/** A copy's name without "(Copy)" or "(Copy 2)", in English or the app's language. */
function _withoutCopy(name) {
  const english = name.replace(/\s*\(Copy(?:\s+\d+)?\)\s*$/, '');
  if (english !== name) return english;
  const plain = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  for (const said of [_copy('<name>'), _copy('<name>', '<n>')]) {
    const m = new RegExp(`^${plain(said).replace('<name>', '(.+)').replace('<n>', '\\d+')}$`).exec(name.trim());
    if (m) return m[1];
  }
  return name;
}

/** "Push / Pull / Legs" to "Push / Pull / Legs (Copy 2)", skipping taken names. */
export function nextCopyName(sourceName, existingNames) {
  const base = _withoutCopy(String(sourceName || '')).trim() || say('coaching.program_label', 'Program');
  const taken = new Set(existingNames);
  if (!taken.has(_copy(base))) return _copy(base);
  let n = 2;
  while (taken.has(_copy(base, n))) n++;
  return _copy(base, n);
}

/**
 * Copy a program and every workout in it. `program` needs its templates
 * loaded; the caller fetches them, because the list page already has them
 * from the preview and the detail page from its own load.
 * Resolves to the new program.
 */
export async function duplicateProgram(program) {
  let existingNames = [];
  try { existingNames = (await LtApi.getPrograms()).map(p => p.name); } catch { /* names are a nicety */ }
  const copy = await LtApi.createProgram({
    name: nextCopyName(program.name, existingNames),
    description: program.description,
    goal: program.goal,
    duration_weeks: program.duration_weeks,
    advance_mode: program.advance_mode,
    on_complete: program.on_complete,
  });
  for (const t of program.templates || []) {
    await LtApi.createTemplate({
      program_id: copy.id,
      name: t.name,
      day_label: t.day_label,
      exercises: t.exercises,
    });
  }
  return copy;
}

/** Make this the active program, or clear whichever is active. */
export const setActive   = (id) => LtApi.setActiveProgram(id);
export const clearActive = ()   => LtApi.deactivateProgram();

/** Rename, returning whatever the server says the program now is. */
export async function renameProgram(id, name, current = {}) {
  const updated = await LtApi.updateProgram(id, { name });
  return updated?.id ? { ...current, ...updated } : { ...current, name };
}

/**
 * rest-length.js: how long to rest before an exercise's next set.
 *
 * The program's own rest first, then the length chosen for that exercise in
 * its Diary menu (Rest Time, the `restPerExercise` setting), then Rest
 * Duration in Settings. The watch picks the same way (Session.kt restFor).
 */

/** The lengths offered in Settings and in an exercise's Rest Time menu. */
export const REST_LENGTHS = [30, 45, 60, 75, 90, 120, 150, 180, 240, 300];

/** The rest chosen for this exercise, in seconds, or 0 when it has none. */
export function ownRest(exerciseId, perExercise) {
  const sec = exerciseId == null ? 0 : Number(perExercise?.[exerciseId]);
  return sec > 0 ? sec : 0;
}

export function restLength(ex, perExercise, fallback) {
  const planned = Number(ex?.rest_sec);
  return planned > 0 ? planned : (ownRest(ex?.exercise_id, perExercise) || fallback);
}

/** The setting with this exercise's rest set to `sec`; 0 puts it back to the default. */
export function withOwnRest(perExercise, exerciseId, sec) {
  const next = { ...(perExercise || {}) };
  if (sec > 0) next[exerciseId] = sec;
  else delete next[exerciseId];
  return next;
}

/** "1:30", or `short(45)` under a minute. */
export function restLengthLabel(sec, short) {
  return sec >= 60 ? `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}` : short(sec);
}

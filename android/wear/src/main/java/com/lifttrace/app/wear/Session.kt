package com.lifttrace.app.wear

import org.json.JSONArray
import org.json.JSONObject
import java.util.UUID

/**
 * A session as the watch understands it, and the few decisions it has to make:
 * which set you are on, what to fill in for it, and what to send back.
 *
 * Everything here is plain data in, plain data out, so it can be tested
 * without a watch (src/test). LiftApi does the talking, WearStore holds the
 * state, MainActivity draws it.
 *
 * The shape is the server's own (`GET /api/workout/<date>`): a workout with
 * exercises, each with sets. A set is reps and weight, or a hold in seconds,
 * or reps recorded per side, exactly as the phone records them, and the watch
 * writes back the same fields the phone writes rather than a shape of its own.
 * The whole day goes back on every save, the way every other client sends it,
 * so the merge on the server is the one already in use.
 */
object Session {

    const val TYPE_REPS = "reps"
    const val TYPE_TIME = "time"
    /** Distance in meters, and calories off a machine (issue #119). */
    const val TYPE_DISTANCE = "distance"
    const val TYPE_CALORIES = "calories"
    private val SET_TYPES = setOf(TYPE_REPS, TYPE_TIME, TYPE_DISTANCE, TYPE_CALORIES)
    /** Meters in each unit a distance exercise can be shown in. */
    val DISTANCE_UNITS = mapOf("m" to 1.0, "km" to 1000.0, "yd" to 0.9144, "mi" to 1609.344)
    const val LOAD_BILATERAL = "bilateral"
    const val LOAD_UNILATERAL = "unilateral"
    const val LOAD_PAIRED = "paired"

    /**
     * Reps split per side count at the weaker side, as the phone and server
     * count them (setReps in workout.js and volume.js): records, PR badges
     * and every reader that knows only `reps` read the weaker side. A side
     * not given is left out; null for neither.
     */
    fun sideReps(left: Int?, right: Int?): Int? = listOfNotNull(left, right).minOrNull()

    data class Set(
        val uuid: String,
        val reps: Int,
        /** Reps recorded per side. Null unless the phone split this set. */
        val repsLeft: Int?,
        val repsRight: Int?,
        val weight: Double,
        val durationSec: Int,
        val completed: Boolean,
        val warmup: Boolean,
        /** The plan's own numbering, when a set carries one. */
        val number: Int?,
        val distanceM: Double = 0.0,
        val calories: Int = 0,
        /**
         * A hold the phone timed per side (issue #143). durationSec is the
         * shorter side, which is what the watch times and writes; the sides
         * ride along untouched in the set the server keeps.
         */
        val durationLeft: Int? = null,
        val durationRight: Int? = null,
    ) {
        /** A set the phone is recording per side, as it does for alternating work. */
        val split: Boolean get() = repsLeft != null || repsRight != null

        /** The reps the set counts as: the weaker side when it is split. */
        val countedReps: Int get() = sideReps(repsLeft, repsRight) ?: reps

        /**
         * Timed per side, and still what the sides say: a hold changed to one
         * time since (here, or by an older phone) reads as that time, as the
         * phone reads it (holdSides in workout.js).
         */
        val holdSides: Boolean
            get() = (durationLeft != null || durationRight != null) &&
                durationSec == (listOfNotNull(durationLeft, durationRight).filter { it > 0 }.minOrNull() ?: 0)

        /** Has anything been put on this set, by you or by the plan? */
        val hasNumbers: Boolean
            get() = weight > 0 || reps > 0 || durationSec > 0 || distanceM > 0 || calories > 0 ||
                (repsLeft ?: 0) > 0 || (repsRight ?: 0) > 0
    }

    data class Exercise(
        val uuid: String,
        /** The catalogue's id, which is what past sessions are matched on. */
        val exerciseId: Int,
        val name: String,
        val setType: String,
        val loadType: String,
        /** Which superset this belongs to, and how many exercises are in it. */
        val supersetId: String?,
        val supersetSize: Int,
        /** This exercise's own rest, when the plan sets one. */
        val restSec: Int,
        val sets: List<Set>,
        /**
         * What the session itself says about load and timing, without the
         * library's say: what the phone's workout summary reads for volume
         * (exerciseVolume in src/lib/workout.js).
         */
        val ownLoadType: String? = null,
        val ownSetType: String? = null,
        /** The unit the entry says its distance is shown in (m, km, yd, mi), if any. */
        val ownDistanceUnit: String? = null,
    ) {
        val timed: Boolean get() = setType == TYPE_TIME
        val byDistance: Boolean get() = setType == TYPE_DISTANCE
        val byCalories: Boolean get() = setType == TYPE_CALORIES
        val done: Int get() = sets.count { it.completed }
        val total: Int get() = sets.size
        val finished: Boolean get() = total > 0 && done == total
        val inSuperset: Boolean get() = supersetId != null && supersetSize > 1
        /** Working sets only: a warm-up is not part of a superset's round. */
        val working: List<Set> get() = sets.filter { !it.warmup }
    }

    data class Workout(
        val id: Long,
        val date: String,
        val name: String,
        val completed: Boolean,
        val exercises: List<Exercise>,
        /** The whole row as it came, so what the watch doesn't understand survives. */
        val raw: JSONObject,
    ) {
        /** The length written on the session, when it has one. */
        val minutes: Double?
            get() = raw.optDouble("duration_min", 0.0).takeIf { !it.isNaN() && it > 0 }
        val setsDone: Int get() = exercises.sumOf { it.done }
        val setsTotal: Int get() = exercises.sumOf { it.total }
        val finished: Boolean get() = setsTotal > 0 && setsDone == setsTotal
        fun exercise(uuid: String): Exercise? = exercises.firstOrNull { it.uuid == uuid }
        fun set(exerciseUuid: String, setUuid: String): Set? =
            exercise(exerciseUuid)?.sets?.firstOrNull { it.uuid == setUuid }
    }

    /** Where you are: the first set that has not been done yet. */
    data class Next(val exercise: Exercise, val set: Set, val setNumber: Int)

    /**
     * One set as the watch now says it reads. Every edit the watch makes is
     * one of these: logging a set, correcting one, un-ticking one, or adding
     * one (a uuid the day has never seen). Replaying it onto whatever the
     * server currently holds is how a change survives a phone that moved the
     * same session in the meantime.
     */
    data class Change(
        val exerciseUuid: String,
        val setUuid: String,
        val weight: Double,
        val reps: Int,
        val repsLeft: Int?,
        val repsRight: Int?,
        val durationSec: Int,
        val completed: Boolean,
        val warmup: Boolean,
        val distanceM: Double = 0.0,
        val calories: Int = 0,
    ) {
        /** The reps written: the weaker side when the set is split. */
        val countedReps: Int get() = sideReps(repsLeft, repsRight) ?: reps
    }

    // ── Reading ──────────────────────────────────────────────────────────

    fun parse(body: String): Workout? {
        val root = JSONObject(body)
        val w = root.optJSONObject("workout") ?: return null
        // A session deleted on the phone still answers a request that names it
        // by id, so that an undo can put it back. The watch is not that undo:
        // a set logged here must never quietly resurrect a session the wearer
        // threw away on the phone.
        if (!w.isNull("deleted_at") && w.optString("deleted_at").isNotBlank()) return null
        // A coach's notes come down with the day. The watch has no screen for
        // them and no business keeping someone's written feedback in a
        // wrist-worn cache, so they are dropped here: the server ignores the
        // field on the way back, and the phone is where they are read.
        w.remove("feedback")
        val exercises = mutableListOf<Exercise>()
        val list = w.optJSONArray("exercises") ?: JSONArray()
        for (i in 0 until list.length()) {
            val e = list.optJSONObject(i) ?: continue
            val sets = mutableListOf<Set>()
            val rawSets = e.optJSONArray("sets") ?: JSONArray()
            for (j in 0 until rawSets.length()) {
                val s = rawSets.optJSONObject(j) ?: continue
                sets.add(readSet(s))
            }
            exercises.add(
                Exercise(
                    uuid = e.optString("uuid"),
                    exerciseId = e.optInt("exercise_id", 0),
                    name = e.optString("exercise_name").ifBlank { "Exercise" },
                    setType = setType(e, sets),
                    loadType = loadType(e),
                    supersetId = if (e.isNull("superset_id")) null else e.optString("superset_id").ifBlank { null },
                    supersetSize = e.optInt("superset_size", 0),
                    restSec = e.optInt("rest_sec", 0),
                    sets = sets,
                    ownLoadType = if (e.isNull("load_type")) null else e.optString("load_type").ifBlank { null },
                    ownSetType = if (e.isNull("set_type")) null else e.optString("set_type").ifBlank { null },
                    ownDistanceUnit = e.optString("distance_unit").takeIf { it in DISTANCE_UNITS },
                )
            )
        }
        return Workout(
            id = w.optLong("id", 0L),
            date = w.optString("date"),
            name = w.optString("name").ifBlank { "Today" },
            completed = w.optInt("completed", 0) == 1 || w.optBoolean("completed", false),
            exercises = exercises,
            raw = w,
        )
    }

    private fun readSet(s: JSONObject): Set = Set(
        uuid = s.optString("uuid"),
        reps = s.optInt("reps", 0),
        repsLeft = if (s.isNull("reps_l")) null else s.optInt("reps_l", 0),
        repsRight = if (s.isNull("reps_r")) null else s.optInt("reps_r", 0),
        weight = s.optDouble("weight", 0.0).let { if (it.isNaN()) 0.0 else it },
        durationSec = s.optInt("duration_sec", 0),
        completed = s.optBoolean("completed", false),
        warmup = s.optBoolean("warmup", false),
        number = if (s.isNull("number")) null else s.optInt("number").takeIf { it > 0 },
        distanceM = s.optDouble("distance_m", 0.0).let { if (it.isNaN() || it < 0) 0.0 else it },
        calories = s.optInt("calories", 0).coerceAtLeast(0),
        durationLeft = if (s.isNull("duration_l_sec")) null else s.optInt("duration_l_sec", 0),
        durationRight = if (s.isNull("duration_r_sec")) null else s.optInt("duration_r_sec", 0),
    )

    /**
     * Reps or a hold, worked out the way the phone works it out: what the
     * exercise says, then what the library said when it was added, then what
     * the sets themselves carry. The phone's last resort is a guess from the
     * exercise's name, which needs the catalogue, so the watch stops at reps.
     */
    private fun setType(e: JSONObject, sets: List<Set>): String {
        val own = e.optString("set_type").lowercase()
        if (own in SET_TYPES) return own
        val library = e.optString("_library_set_type").lowercase()
        if (library in SET_TYPES) return library
        if (sets.any { it.durationSec > 0 }) return TYPE_TIME
        if (sets.any { it.distanceM > 0 }) return TYPE_DISTANCE
        if (sets.any { it.calories > 0 }) return TYPE_CALORIES
        return TYPE_REPS
    }

    private fun loadType(e: JSONObject): String {
        val own = e.optString("load_type").lowercase().ifBlank {
            e.optString("_library_load_type").lowercase()
        }
        return when (own) {
            LOAD_UNILATERAL, LOAD_PAIRED, LOAD_BILATERAL -> own
            else -> LOAD_BILATERAL
        }
    }

    /**
     * The set you are on: the first one not yet done, warm-ups included, since
     * they are part of the session as it was planned.
     *
     * A superset alternates. Reaching one hands you whichever exercise in the
     * group is behind, so A1, A2, A1, A2 rather than every set of A1 and then
     * every set of A2, which is what the order in the list would otherwise
     * say and is not the session anyone planned.
     */
    fun next(workout: Workout?): Next? {
        val w = workout ?: return null
        for (e in w.exercises) {
            if (e.finished || e.total == 0) continue
            val turn = if (!e.inSuperset) e
                // Whoever is due in the earliest unfinished round, and within
                // a round the one nearest the top of the pairing. Counting
                // sets done instead would hand you an exercise that only
                // joins at round two before the others have finished round
                // one, which is not the session anyone wrote.
                else group(w, e).mapNotNull { m -> pending(m)?.let { m to it } }
                    .minWithOrNull(compareBy { it.second })?.first ?: continue
            val idx = turn.sets.indexOfFirst { !it.completed }
            if (idx >= 0) return Next(turn, turn.sets[idx], idx + 1)
        }
        return null
    }

    /**
     * Which pairing an exercise belongs to and where it sits in it: A1, A2,
     * B1. The way people say it out loud, and the only way to tell on a small
     * screen that two exercises go together and a third one does not.
     */
    fun supersetLabel(workout: Workout, exercise: Exercise): String? {
        if (!exercise.inSuperset) return null
        val groups = workout.exercises.filter { it.inSuperset }.mapNotNull { it.supersetId }.distinct()
        val index = groups.indexOf(exercise.supersetId)
        if (index < 0) return null
        val letter = 'A' + (index % 26)
        val position = group(workout, exercise).indexOfFirst { it.uuid == exercise.uuid } + 1
        return "$letter$position"
    }

    /**
     * The exercises grouped the way the list shows them: a pairing you move
     * between, or one exercise standing on its own.
     */
    fun blocks(workout: Workout): List<List<Exercise>> {
        val out = ArrayList<MutableList<Exercise>>()
        for (exercise in workout.exercises) {
            val last = out.lastOrNull()
            val sameGroup = last != null && exercise.inSuperset &&
                last.first().inSuperset && last.first().supersetId == exercise.supersetId
            if (sameGroup && last != null) last.add(exercise) else out.add(mutableListOf(exercise))
        }
        return out
    }

    /**
     * Everything in this block is behind you. A pairing counts as done only
     * when the whole pairing is: half a superset is still work.
     */
    fun blockDone(block: List<Exercise>): Boolean =
        block.isNotEmpty() && block.all { it.total > 0 && it.done >= it.total }

    /**
     * What is left, in the order you do it, and what is finished.
     *
     * A finished block moves out of the way rather than out of sight: it goes
     * under a heading of its own, keeping the order it was done in, so the
     * end of a long day is not six dead cards to scroll past before the one
     * you are up to. Nothing moves until a whole block is done, which is a
     * natural stopping point rather than a card jumping out from under the
     * tap that finished it, and reopening a set brings it straight back.
     */
    fun ordered(workout: Workout): Pair<List<List<Exercise>>, List<List<Exercise>>> {
        val all = blocks(workout)
        return all.filterNot { blockDone(it) } to all.filter { blockDone(it) }
    }

    /** The other exercises in the pairing, for saying what this one goes with. */
    fun partners(workout: Workout, exercise: Exercise): List<Exercise> =
        if (!exercise.inSuperset) emptyList()
        else group(workout, exercise).filterNot { it.uuid == exercise.uuid }

    /**
     * Which round this exercise is due in next, or null when it is finished.
     * A warm-up comes before any round, so it counts as nought.
     */
    private fun pending(exercise: Exercise): Int? {
        val set = exercise.sets.firstOrNull { !it.completed } ?: return null
        return if (set.warmup) 0 else setNumber(exercise, set)
    }

    /** Everything paired with this exercise, itself included. */
    fun group(workout: Workout, exercise: Exercise): List<Exercise> =
        if (!exercise.inSuperset) listOf(exercise)
        else workout.exercises.filter { it.supersetId == exercise.supersetId }

    /**
     * What to fill in for the set in front of you: what the plan says, and for
     * anything the plan leaves blank, what the set before it did. A watch is
     * not the place to type numbers in from scratch, and a programme that
     * prescribes reps but leaves the weight to you is the usual case, not an
     * odd one.
     */
    fun suggest(exercise: Exercise, setIndex: Int): Change {
        val target = exercise.sets.getOrNull(setIndex)
        val earlier = exercise.sets.take(maxOf(0, setIndex)).lastOrNull { it.hasNumbers }
            ?: exercise.sets.lastOrNull { it.completed }
        fun <T : Comparable<T>> pick(mine: T?, theirs: T?, zero: T): T =
            if (mine != null && mine > zero) mine else (theirs ?: zero)
        val split = target?.split == true || (target?.hasNumbers != true && earlier?.split == true)
        return Change(
            exerciseUuid = exercise.uuid,
            setUuid = target?.uuid ?: newSetUuid(),
            weight = pick(target?.weight, earlier?.weight, 0.0),
            reps = pick(target?.reps, earlier?.reps, 0),
            repsLeft = if (split) pick(target?.repsLeft, earlier?.repsLeft, 0) else null,
            repsRight = if (split) pick(target?.repsRight, earlier?.repsRight, 0) else null,
            durationSec = pick(target?.durationSec, earlier?.durationSec, 0),
            completed = target?.completed ?: false,
            warmup = target?.warmup ?: false,
            distanceM = pick(target?.distanceM, earlier?.distanceM, 0.0),
            calories = pick(target?.calories, earlier?.calories, 0),
        )
    }

    /** A set to add to the end of an exercise, carrying the last one's numbers. */
    fun addition(exercise: Exercise): Change =
        suggest(exercise, exercise.sets.size).copy(
            setUuid = newSetUuid(),
            completed = false,
            warmup = false,
        )

    fun newSetUuid(): String = UUID.randomUUID().toString()

    // ── Writing ──────────────────────────────────────────────────────────

    /**
     * A day with one set written into it, whether that set was already there
     * or is new. Everything else in the row is left exactly as it came, which
     * is what keeps a session's name, notes and length from being flattened by
     * a watch that only ever knew about one set.
     */
    /** `{ exercises: [], sets: { exerciseUuid: [setUuid] } }` for these changes. */
    fun changedUuids(changes: List<Change>): JSONObject {
        val sets = JSONObject()
        for (c in changes) {
            val list = sets.optJSONArray(c.exerciseUuid) ?: JSONArray().also { sets.put(c.exerciseUuid, it) }
            var seen = false
            for (i in 0 until list.length()) if (list.optString(i) == c.setUuid) seen = true
            if (!seen) list.put(c.setUuid)
        }
        return JSONObject().put("exercises", JSONArray()).put("sets", sets)
    }

    fun upsert(raw: JSONObject, change: Change): JSONObject {
        val body = JSONObject(raw.toString())
        val exercises = body.optJSONArray("exercises") ?: return body
        for (i in 0 until exercises.length()) {
            val e = exercises.optJSONObject(i) ?: continue
            if (e.optString("uuid") != change.exerciseUuid) continue
            val sets = e.optJSONArray("sets") ?: JSONArray().also { e.put("sets", it) }
            var found = false
            for (j in 0 until sets.length()) {
                val s = sets.optJSONObject(j) ?: continue
                if (s.optString("uuid") != change.setUuid) continue
                write(s, change)
                found = true
            }
            if (!found) sets.put(write(JSONObject().put("uuid", change.setUuid), change))
        }
        return body
    }

    private fun write(s: JSONObject, change: Change): JSONObject {
        s.put("weight", change.weight)
        s.put("reps", change.countedReps)
        s.put("completed", change.completed)
        if (change.warmup) s.put("warmup", true)
        if (change.durationSec > 0) s.put("duration_sec", change.durationSec)
        if (change.distanceM > 0) s.put("distance_m", Math.round(change.distanceM * 1000.0) / 1000.0)
        if (change.calories > 0) s.put("calories", change.calories)
        // A set the phone is keeping per side stays per side; one that is not
        // must not suddenly grow the fields, or the phone would draw it split.
        if (change.repsLeft != null) s.put("reps_l", change.repsLeft)
        if (change.repsRight != null) s.put("reps_r", change.repsRight)
        return s
    }

    /** The same change applied to what the watch is showing, so it updates at once. */
    fun applyChange(workout: Workout, change: Change): Workout {
        val exercises = workout.exercises.map { e ->
            if (e.uuid != change.exerciseUuid) return@map e
            val existing = e.sets.firstOrNull { it.uuid == change.setUuid }
            val updated = Set(
                uuid = change.setUuid,
                reps = change.countedReps,
                repsLeft = change.repsLeft,
                repsRight = change.repsRight,
                weight = change.weight,
                durationSec = change.durationSec,
                completed = change.completed,
                warmup = change.warmup,
                number = existing?.number,
                distanceM = change.distanceM,
                calories = change.calories,
                // The watch never writes the sides; the server keeps them.
                durationLeft = existing?.durationLeft,
                durationRight = existing?.durationRight,
            )
            val sets = if (e.sets.any { it.uuid == change.setUuid }) {
                e.sets.map { if (it.uuid == change.setUuid) updated else it }
            } else {
                e.sets + updated
            }
            e.copy(sets = sets)
        }
        return workout.copy(exercises = exercises, raw = upsert(workout.raw, change))
    }

    // ── Finishing ────────────────────────────────────────────────────────

    /**
     * Every exercise has a set and every set is done: the phone's rule for a
     * workout finishing by itself (Diary.svelte, after a set is ticked). An
     * exercise with no sets keeps it open, as it does there.
     */
    fun allDone(workout: Workout?): Boolean {
        val w = workout ?: return false
        return w.exercises.isNotEmpty() && w.exercises.all { e -> e.sets.isNotEmpty() && e.sets.all { it.completed } }
    }

    /**
     * Does this change finish the workout? Ticking off the last set does, as
     * on the phone. Correcting a set already done or reopening one doesn't,
     * and a workout already finished isn't finished twice.
     */
    fun finishes(before: Workout?, change: Change): Boolean {
        val w = before ?: return false
        if (w.completed || !change.completed) return false
        if (w.exercise(change.exerciseUuid) == null) return false
        if (w.set(change.exerciseUuid, change.setUuid)?.completed == true) return false
        return allDone(applyChange(w, change))
    }

    /** Sets not done yet, warm-ups included: what finishing now leaves behind. */
    fun setsLeft(workout: Workout?): Int = workout?.let { it.setsTotal - it.setsDone } ?: 0

    /**
     * Finishing is there once a set is done, as on the phone: before that
     * there is nothing to finish. A workout already finished has its summary
     * instead.
     */
    fun canFinish(workout: Workout?): Boolean = workout != null && !workout.completed && workout.setsDone > 0

    /**
     * The session as finished: marked done, and its length from the clock
     * when one ran. With no clock the length already written stays.
     */
    fun finish(workout: Workout, minutes: Double?): Workout {
        val raw = JSONObject(workout.raw.toString()).put("completed", 1)
        if (minutes != null) raw.put("duration_min", minutes)
        return workout.copy(completed = true, raw = raw)
    }

    /** What the finished screen says: how long, how many sets, how much lifted. */
    data class Summary(val minutes: Double?, val sets: Int, val volume: Long)

    /**
     * The phone's workout summary, worked out the same way: working sets done
     * (a warm-up isn't one) and their volume, rounded.
     */
    fun summary(workout: Workout): Summary = Summary(
        minutes = workout.minutes,
        sets = workout.exercises.sumOf { e -> e.sets.count { it.completed && !it.warmup } },
        volume = Math.round(workout.exercises.sumOf { volume(it) }),
    )

    /**
     * One exercise's volume, as the phone counts it (exerciseVolume): working
     * sets done, holds left out, both sides counted for paired and
     * unilateral lifts.
     */
    fun volume(exercise: Exercise): Double {
        val loadType = exercise.ownLoadType ?: LOAD_BILATERAL
        var total = 0.0
        for (s in exercise.sets) {
            if (!s.completed || s.warmup) continue
            // Holds, distances and calories carry no weight x reps volume.
            val notReps = when (exercise.ownSetType) {
                TYPE_TIME, TYPE_DISTANCE, TYPE_CALORIES -> true
                TYPE_REPS -> false
                else -> s.durationSec > 0 || s.distanceM > 0 || s.calories > 0
            }
            if (notReps) continue
            total += setVolume(s, loadType)
        }
        return total
    }

    private fun setVolume(s: Set, loadType: String): Double {
        if (s.weight <= 0) return 0.0
        return when (loadType) {
            LOAD_UNILATERAL ->
                if (s.split) s.weight * ((s.repsLeft ?: 0) + (s.repsRight ?: 0))
                else s.weight * s.reps * 2
            LOAD_PAIRED -> s.weight * s.reps * 2
            else -> s.weight * s.reps
        }
    }

    /** How long, the way the phone's summary says it: 45m, 1h 5m. */
    fun duration(minutes: Double?): String? {
        val m = minutes?.takeIf { it > 0 } ?: return null
        val h = (m / 60).toInt()
        val rest = Math.round(m % 60).toInt()
        return if (h > 0) "${h}h ${rest}m" else "${rest}m"
    }

    /**
     * Volume the way the phone's summary says it: 950, 12.3k. Rounded on the
     * number's exact value, as JavaScript's toFixed does, so 12,350 reads
     * 12.3k on both.
     */
    fun volumeText(volume: Long): String =
        if (volume >= 1000) java.math.BigDecimal(volume / 1000.0).setScale(1, java.math.RoundingMode.HALF_UP).toPlainString() + "k"
        else volume.toString()

    // ── What you did last time ───────────────────────────────────────────

    /**
     * The best working set you did of each exercise, the last time you did it.
     * One line under the exercise's name on a watch, and the number people
     * reach for a phone to look up mid-session.
     *
     * Built from the recent sessions in one go rather than a request per
     * exercise: a watch should ask a server for as little as it can.
     */
    fun lastTimes(recent: String, today: String, unit: String): Map<String, String> {
        val rows = runCatching { JSONArray(recent) }.getOrNull() ?: return emptyMap()
        val out = mutableMapOf<String, String>()
        for (i in 0 until rows.length()) {
            val row = rows.optJSONObject(i) ?: continue
            val date = row.optString("date")
            // Today is not last time, and neither is anything ahead of it.
            if (date.isBlank() || date >= today) continue
            val exercises = row.optJSONArray("exercises") ?: continue
            for (j in 0 until exercises.length()) {
                val e = exercises.optJSONObject(j) ?: continue
                val id = e.optInt("exercise_id", 0)
                val name = e.optString("exercise_name")
                // A session built from a template carries no catalogue ids at
                // all, so the name is what matches it to the same lift last
                // week. Both are written when both are known.
                val keys = lastKeys(id, name)
                // Already have this lift from a later session: leave it be.
                // Filling the id and the name from different sessions would
                // let an older one answer under the id while a newer one sat
                // under the name, and the id is what is read first.
                if (keys.isEmpty() || keys.any { out.containsKey(it) }) continue
                val sets = mutableListOf<Set>()
                val rawSets = e.optJSONArray("sets") ?: JSONArray()
                for (k in 0 until rawSets.length()) {
                    val s = rawSets.optJSONObject(k) ?: continue
                    sets.add(readSet(s))
                }
                val exercise = Exercise(
                    uuid = e.optString("uuid"),
                    exerciseId = id,
                    name = name.ifBlank { "Exercise" },
                    setType = setType(e, sets),
                    loadType = loadType(e),
                    supersetId = null,
                    supersetSize = 0,
                    restSec = 0,
                    sets = sets,
                )
                best(exercise)?.let { set ->
                    val line = setLine(exercise, set, unit)
                    for (key in keys) out.putIfAbsent(key, line)
                }
            }
        }
        return out
    }

    /** How an exercise is matched to the same one in an earlier session. */
    fun lastKeys(exerciseId: Int, name: String): List<String> = buildList {
        if (exerciseId > 0) add("id:$exerciseId")
        if (name.isNotBlank()) add("name:" + name.trim().lowercase())
    }

    fun lastKeys(exercise: Exercise): List<String> = lastKeys(exercise.exerciseId, exercise.name)

    /** The set worth quoting back: the longest hold, or the heaviest working set. */
    private fun best(exercise: Exercise): Set? {
        val done = exercise.working.filter { it.completed && it.hasNumbers }
        if (done.isEmpty()) return null
        return if (exercise.timed) done.maxByOrNull { it.durationSec }
        else if (exercise.byDistance) done.maxByOrNull { it.distanceM }
        else if (exercise.byCalories) done.maxByOrNull { it.calories }
        else done.maxWithOrNull(compareBy({ it.weight }, { it.countedReps }))
    }

    // ── Resting ──────────────────────────────────────────────────────────

    /**
     * Does the set just logged start a rest? The phone's own rules: a warm-up
     * is not a working set and rests after nothing, and a superset rests once
     * the round is over rather than between A1 and A2. A round is over when
     * every exercise in the group that has a set with that number has
     * finished it, so a pairing where one exercise only joins some rounds
     * still behaves.
     */
    fun shouldRest(workout: Workout, exerciseUuid: String, setUuid: String): Boolean {
        val exercise = workout.exercise(exerciseUuid) ?: return false
        val set = exercise.sets.firstOrNull { it.uuid == setUuid } ?: return false
        if (set.warmup) return false
        if (!exercise.inSuperset) return true
        val round = numbered(exercise).firstOrNull { it.first.uuid == setUuid }?.second ?: return false
        return group(workout, exercise).all { member ->
            val inRound = numbered(member).filter { it.second == round }
            inRound.isEmpty() || inRound.all { it.first.completed }
        }
    }

    /** Working sets with the number each one holds in the round order. */
    private fun numbered(exercise: Exercise): List<Pair<Set, Int>> {
        var auto = 0
        return exercise.working.map { s ->
            auto += 1
            s to (s.number ?: auto)
        }
    }

    /**
     * What comes after the set just logged: the same exercise, or the first of
     * a superset since the next round starts back at the top of the pairing.
     */
    fun upNext(workout: Workout, exerciseUuid: String): Exercise? {
        val exercise = workout.exercise(exerciseUuid) ?: return null
        return if (!exercise.inSuperset) exercise else group(workout, exercise).firstOrNull() ?: exercise
    }

    /**
     * How long to rest after that set: what the plan puts on the exercise you
     * are about to do, the length chosen for that exercise, or the account's
     * own rest length. The phone's rule (src/lib/rest-length.js), so a
     * programme's three minutes on squats is three minutes here.
     */
    fun restFor(workout: Workout, exerciseUuid: String, settings: JSONObject?): Int {
        val next = upNext(workout, exerciseUuid)
        val own = next?.restSec ?: 0
        if (own > 0) return own
        val chosen = next?.let { ownRest(it.exerciseId, settings) } ?: 0
        return if (chosen > 0) chosen else restSeconds(settings)
    }

    /** The rest chosen for one exercise in the phone's Diary, or 0. */
    private fun ownRest(exerciseId: Int, settings: JSONObject?): Int {
        val raw = settings?.opt("restPerExercise")
        val map = raw as? JSONObject
            ?: (raw as? String)?.let { runCatching { JSONObject(it) }.getOrNull() }
            ?: return 0
        return map.optInt(exerciseId.toString(), 0).takeIf { it in 5..3600 } ?: 0
    }

    // ── Words and numbers ────────────────────────────────────────────────

    /** "3 of 12", and what a tile or a complication shows at a glance. */
    fun progress(workout: Workout?): String {
        val w = workout ?: return "No session"
        if (w.setsTotal == 0) return "No sets yet"
        return "${w.setsDone} of ${w.setsTotal}"
    }

    /**
     * The number a set carries. The plan's own when it sets one, otherwise its
     * place among the working sets, which is how the phone numbers them. A
     * warm-up carries no number: it is not part of any round.
     *
     * In a pairing this number IS the round, which is what lets an exercise
     * join only some of them: three exercises where the third only appears in
     * rounds 2 and 3 is an ordinary way to write a session, and reading those
     * sets as "set 1, set 2" would put you in the wrong round.
     */
    fun setNumber(exercise: Exercise, set: Set): Int {
        if (set.warmup) return 0
        set.number?.let { return it }
        var n = 0
        for (s in exercise.sets) {
            if (!s.warmup) n++
            if (s.uuid == set.uuid) return n
        }
        return n
    }

    /** The highest round in this pairing, or how many working sets on its own. */
    fun rounds(workout: Workout, exercise: Exercise): Int =
        group(workout, exercise).maxOfOrNull { member ->
            member.working.mapIndexed { i, s -> s.number ?: (i + 1) }.maxOrNull() ?: 0
        } ?: 0

    /** The short form, for a line that has other things to say: "Round 2". */
    fun setLabel(exercise: Exercise, set: Set): String {
        if (set.warmup) return "Warm-up"
        val word = if (exercise.inSuperset) "Round" else "Set"
        return "$word ${setNumber(exercise, set)}"
    }

    /**
     * Where an exercise stands, for the list you scroll before you tap
     * anything: what it is due for next, and how much of it is behind you.
     */
    fun standing(exercise: Exercise): String {
        val next = exercise.sets.firstOrNull { !it.completed }
            ?: return "All ${exercise.total} done"
        return setLabel(exercise, next) + " · ${exercise.done}/${exercise.total} done"
    }

    /**
     * What to call a set to its face: a round when it belongs to a pairing,
     * a set when the exercise stands alone, and a warm-up when that is all
     * it is.
     */
    fun setTitle(workout: Workout, exercise: Exercise, set: Set): String {
        if (set.warmup) return "Warm-up"
        val n = setNumber(exercise, set)
        val total = rounds(workout, exercise)
        val word = if (exercise.inSuperset) "Round" else "Set"
        return if (total > 0) "$word $n of $total" else "$word $n"
    }

    /** One set on a list: what it says it is, in as few characters as possible. */
    fun setLine(exercise: Exercise, set: Set, unit: String): String {
        val load = if (set.weight > 0) weightText(set.weight, unit) else ""
        val work = when {
            exercise.timed && set.holdSides -> "${clock(set.durationLeft ?: 0)} / ${clock(set.durationRight ?: 0)}"
            exercise.timed && set.durationSec > 0 -> clock(set.durationSec)
            exercise.byDistance && set.distanceM > 0 -> distanceText(set.distanceM, distanceUnit(exercise, unit))
            exercise.byCalories && set.calories > 0 -> "${set.calories} cal"
            set.split -> "${set.repsLeft ?: 0} / ${set.repsRight ?: 0}"
            set.reps > 0 -> "${set.reps} reps"
            else -> ""
        }
        val text = listOf(load, work).filter { it.isNotBlank() }.joinToString(" x ")
        return text.ifBlank { if (exercise.timed) "No hold yet" else "Nothing on it yet" }
    }

    /** Kilometers or miles for a run or a ride, as the phone's default (planned-workout.js). */
    private val LONG_DISTANCE_BY_NAME = setOf(
        "running treadmill", "jogging treadmill", "walking treadmill", "trail running walking",
        "run", "running", "bicycling", "cycling",
    )

    /**
     * The unit a distance exercise is shown in: the entry's own, else the
     * phone's default for its name in the account's system (lbs reads as
     * imperial), so a run logged through the API reads 5 km, not 5000 m.
     */
    fun distanceUnit(exercise: Exercise, weightUnit: String): String {
        exercise.ownDistanceUnit?.let { return it }
        val key = exercise.name.lowercase().replace(Regex("[’'`]"), "").replace(Regex("[^a-z0-9]+"), " ").trim()
        val long = key in LONG_DISTANCE_BY_NAME
        return if (weightUnit == "lbs") (if (long) "mi" else "yd") else (if (long) "km" else "m")
    }

    /** Meters in the exercise's unit: "500 m", "5.25 km", one decimal for m and yd. */
    fun distanceText(meters: Double, unit: String): String {
        val per = DISTANCE_UNITS[unit] ?: 1.0
        val places = if (unit == "km" || unit == "mi") 100.0 else 10.0
        val v = Math.round(meters / per * places) / places
        val number = if (v % 1.0 == 0.0) v.toLong().toString() else v.toString()
        return "$number $unit"
    }

    /** One crown or button step for a distance in its unit: 10 m or yd, 0.1 km or mi. */
    fun distanceStepM(unit: String): Double {
        val per = DISTANCE_UNITS[unit] ?: 1.0
        return if (unit == "km" || unit == "mi") 0.1 * per else 10.0 * per
    }

    /** A weight without a pointless decimal: 60 rather than 60.0, 62.5 as it is. */
    fun weightText(weight: Double, unit: String): String {
        if (weight <= 0) return "Bodyweight"
        val rounded = Math.round(weight * 10.0) / 10.0
        val number = if (rounded % 1.0 == 0.0) rounded.toLong().toString() else rounded.toString()
        return "$number $unit"
    }

    /** How long the session has run, the way the phone writes it: 42:10, 1:04:12. */
    fun elapsed(ms: Long): String {
        val total = maxOf(0L, ms / 1000)
        val h = total / 3600
        val m = (total % 3600) / 60
        val s = total % 60
        return if (h > 0) "$h:${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}"
        else "$m:${s.toString().padStart(2, '0')}"
    }

    /**
     * How near a rest is to being over, for the colour of the ring.
     *
     * The clock decides urgency, the proportion decides "getting on", which
     * is the same rule CookTrace's kitchen timers use. Measuring both by
     * proportion calls a five minute rest urgent at ninety seconds, which is
     * not what anyone waiting for one would say.
     */
    enum class Urgency { CALM, SOON, NOW }

    fun urgency(secondsLeft: Int, total: Int): Urgency {
        val left = maxOf(0, secondsLeft)
        val fraction = left.toDouble() / maxOf(1, total)
        return when {
            left <= 10 -> Urgency.NOW
            left <= 30 || fraction <= 0.30 -> Urgency.SOON
            else -> Urgency.CALM
        }
    }

    /** Counting down, as a watch shows it: 1:30, 0:45. */
    fun clock(seconds: Int): String {
        val safe = maxOf(0, seconds)
        return "${safe / 60}:${(safe % 60).toString().padStart(2, '0')}"
    }

    /**
     * How much a tap on + or - moves the weight: the smallest plate pair in
     * each unit, so a tap is a change you could actually make on the bar. The
     * same steps the phone uses.
     */
    fun weightStep(unit: String): Double = if (unit == "kg") 2.5 else 5.0

    /**
     * How long to rest. The server's own setting when there is one, a minute
     * and a half otherwise, which is what LiftTrace itself defaults to.
     */
    fun restSeconds(settings: JSONObject?): Int {
        val raw = settings?.opt("restDuration")
        val seconds = when (raw) {
            is Number -> raw.toInt()
            is String -> raw.toIntOrNull() ?: 0
            else -> 0
        }
        return if (seconds in 5..3600) seconds else 90
    }

    /**
     * Does the account use the rest timer at all? LiftTrace leaves it off
     * until it is turned on, so the watch does not start one by itself for
     * someone who has never asked for it. Starting one by hand is always
     * there: it is the reason a timer belongs on a wrist.
     */
    fun restEnabled(settings: JSONObject?): Boolean =
        settings?.opt("restTimerEnabled")?.let { it == true || it == "true" } ?: false

    /** Does the wearer want the timer to start by itself after a set? */
    fun restAutoStart(settings: JSONObject?): Boolean =
        settings?.opt("restAutoStart")?.let { it == true || it == "true" } ?: true

    /**
     * Pounds or kilos, written the way LiftTrace writes them. Pounds is the
     * app's own default, so an account that has never touched the setting
     * reads the same on the watch as it does on the phone.
     */
    fun weightUnit(settings: JSONObject?): String {
        val unit = settings?.optString("weightUnit").orEmpty().lowercase()
        return if (unit.startsWith("kg")) "kg" else "lbs"
    }
}

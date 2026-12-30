package com.lifttrace.app.wear

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The decisions the watch makes on its own: which set you are on, what to
 * fill in for it, and what goes back to the server. All of it is plain data
 * in and plain data out, so it is tested here rather than on a wrist.
 */
class SessionTest {

    private val body = """
        {"workout":{"id":7,"date":"2026-09-21","name":"Push A","notes":"felt strong","duration_min":42,"completed":0,
         "exercises":[
          {"uuid":"e1","exercise_id":11,"exercise_name":"Bench Press","sets":[
            {"uuid":"s1","reps":10,"weight":135,"completed":true,"warmup":true},
            {"uuid":"s2","reps":8,"weight":185,"completed":false},
            {"uuid":"s3","reps":8,"weight":0,"completed":false}
          ]},
          {"uuid":"e2","exercise_id":12,"exercise_name":"Overhead Press","sets":[
            {"uuid":"s4","reps":10,"weight":95,"completed":false}
          ]}
        ]}}
    """.trimIndent()

    private val plank = """
        {"workout":{"id":9,"date":"2026-09-21","name":"Core","exercises":[
          {"uuid":"e9","exercise_id":7,"exercise_name":"Plank","set_type":"time","sets":[
            {"uuid":"p1","duration_sec":60,"completed":false},
            {"uuid":"p2","duration_sec":60,"completed":false}
          ]}
        ]}}
    """.trimIndent()

    private val split = """
        {"workout":{"id":3,"date":"2026-09-21","name":"Legs","exercises":[
          {"uuid":"e3","exercise_id":21,"exercise_name":"Split Squat","load_type":"unilateral","sets":[
            {"uuid":"t1","reps_l":8,"reps_r":8,"weight":40,"completed":false}
          ]}
        ]}}
    """.trimIndent()

    @Test
    fun `reads the day the server sent`() {
        val w = Session.parse(body)!!
        assertEquals(7L, w.id)
        assertEquals("Push A", w.name)
        assertFalse(w.completed)
        assertEquals(2, w.exercises.size)
        assertEquals("Bench Press", w.exercises[0].name)
        assertEquals(4, w.setsTotal)
        assertEquals(1, w.setsDone)
        assertFalse(w.finished)
    }

    @Test
    fun `a day with no session is nothing to show`() {
        assertNull(Session.parse("""{"workout":null}"""))
        assertNull(Session.parse("""{}"""))
    }

    @Test
    fun `a session deleted on the phone is not a session`() {
        // Asking for it by id still answers, so that an undo on the phone can
        // put it back. The watch must not treat that as something to log into.
        val deleted = body.replace("\"name\":\"Push A\"", "\"name\":\"Push A\",\"deleted_at\":\"2026-09-21 11:37:31\"")
        assertNull(Session.parse(deleted))
    }

    @Test
    fun `a coach's notes are not kept on the watch`() {
        val withNotes = body.replace(
            "\"name\":\"Push A\"",
            "\"name\":\"Push A\",\"feedback\":[{\"id\":1,\"note\":\"keep your elbows in\"}]",
        )
        val w = Session.parse(withNotes)!!
        assertFalse(w.raw.has("feedback"))
        // And they are not sent back either, since the watch holds no copy.
        assertFalse(Session.upsert(w.raw, Session.suggest(w.exercises[0], 1)).has("feedback"))
    }

    @Test
    fun `a hold is read as a hold, and reps as reps`() {
        assertTrue(Session.parse(plank)!!.exercises[0].timed)
        assertFalse(Session.parse(body)!!.exercises[0].timed)
    }

    @Test
    fun `a set the phone records per side stays per side`() {
        val set = Session.parse(split)!!.exercises[0].sets[0]
        assertTrue(set.split)
        assertEquals(8, set.repsLeft)
        assertEquals(8, set.repsRight)
    }

    @Test
    fun `the set you are on is the first one not done`() {
        val next = Session.next(Session.parse(body))!!
        assertEquals("Bench Press", next.exercise.name)
        assertEquals("s2", next.set.uuid)
        assertEquals(2, next.setNumber)
    }

    @Test
    fun `nothing is next once every set is logged`() {
        var w = Session.parse(body)!!
        for (e in w.exercises) {
            for ((i, _) in e.sets.withIndex()) {
                w = Session.applyChange(w, Session.suggest(w.exercise(e.uuid)!!, i).copy(completed = true))
            }
        }
        assertNull(Session.next(w))
        assertTrue(w.finished)
    }

    @Test
    fun `a planned set is offered as planned`() {
        val w = Session.parse(body)!!
        val draft = Session.suggest(w.exercises[0], 1)
        assertEquals(185.0, draft.weight, 0.001)
        assertEquals(8, draft.reps)
        assertEquals("s2", draft.setUuid)
    }

    @Test
    fun `a set with nothing on it borrows from the set before`() {
        val w = Session.parse(body)!!
        // s3 has no weight: the 185 from s2 is what you are most likely doing.
        val draft = Session.suggest(w.exercises[0], 2)
        assertEquals(185.0, draft.weight, 0.001)
        assertEquals(8, draft.reps)
    }

    @Test
    fun `a set added at the end carries the last one's numbers and its own id`() {
        val w = Session.parse(body)!!
        val added = Session.addition(w.exercises[1])
        assertEquals(95.0, added.weight, 0.001)
        assertEquals(10, added.reps)
        assertFalse(added.completed)
        assertTrue(added.setUuid.isNotBlank())
        assertFalse(added.setUuid == "s4")
        // It genuinely lands on the exercise rather than replacing anything.
        val after = Session.applyChange(w, added)
        assertEquals(2, after.exercise("e2")!!.total)
        assertEquals(5, after.setsTotal)
    }

    @Test
    fun `logging a set changes that set and nothing else`() {
        val w = Session.parse(body)!!
        val after = Session.applyChange(w, Session.suggest(w.exercises[0], 1).copy(weight = 190.0, reps = 7, completed = true))
        val set = after.exercises[0].sets[1]
        assertTrue(set.completed)
        assertEquals(190.0, set.weight, 0.001)
        assertEquals(7, set.reps)
        assertFalse(after.exercises[1].sets[0].completed)
        assertEquals(2, after.setsDone)
    }

    @Test
    fun `a set can be put back to not done`() {
        val w = Session.parse(body)!!
        val reopened = Session.applyChange(w, Session.suggest(w.exercises[0], 0).copy(completed = false))
        assertFalse(reopened.exercises[0].sets[0].completed)
        assertEquals(0, reopened.setsDone)
    }

    @Test
    fun `what goes up keeps everything the watch knows nothing about`() {
        val w = Session.parse(body)!!
        val sent = Session.upsert(w.raw, Session.suggest(w.exercises[0], 1).copy(weight = 190.0, reps = 7, completed = true))
        assertEquals(7, sent.getInt("id"))
        assertEquals("felt strong", sent.getString("notes"))
        assertEquals(42, sent.getInt("duration_min"))
        val sets = sent.getJSONArray("exercises").getJSONObject(0).getJSONArray("sets")
        assertTrue(sets.getJSONObject(1).getBoolean("completed"))
        assertEquals(190.0, sets.getJSONObject(1).getDouble("weight"), 0.001)
        // The warm-up ahead of it keeps what it had, warm-up marking included.
        assertEquals(135.0, sets.getJSONObject(0).getDouble("weight"), 0.001)
        assertTrue(sets.getJSONObject(0).getBoolean("warmup"))
    }

    @Test
    fun `a change replays onto whatever the server now holds`() {
        // The phone renamed the session and logged another exercise's set
        // while the watch was in a dead zone.
        val onServer = Session.parse(
            """
            {"workout":{"id":7,"date":"2026-09-21","name":"Push A (evening)","notes":"phone note","exercises":[
              {"uuid":"e1","exercise_id":11,"exercise_name":"Bench Press","sets":[
                {"uuid":"s1","reps":10,"weight":135,"completed":true,"warmup":true},
                {"uuid":"s2","reps":8,"weight":185,"completed":false}
              ]},
              {"uuid":"e2","exercise_id":12,"exercise_name":"Overhead Press","sets":[
                {"uuid":"s4","reps":10,"weight":95,"completed":true}
              ]}
            ]}}
            """.trimIndent()
        )!!
        val queued = Session.Change("e1", "s2", 190.0, 7, null, null, 0, true, false)
        val sent = Session.upsert(onServer.raw, queued)
        assertEquals("Push A (evening)", sent.getString("name"))
        assertEquals("phone note", sent.getString("notes"))
        val bench = sent.getJSONArray("exercises").getJSONObject(0).getJSONArray("sets")
        assertTrue(bench.getJSONObject(1).getBoolean("completed"))
        assertEquals(7, bench.getJSONObject(1).getInt("reps"))
        // What the phone did is still there.
        assertTrue(sent.getJSONArray("exercises").getJSONObject(1).getJSONArray("sets").getJSONObject(0).getBoolean("completed"))
    }

    @Test
    fun `a set that is not recorded per side never grows the fields`() {
        val w = Session.parse(body)!!
        val sent = Session.upsert(w.raw, Session.suggest(w.exercises[0], 1).copy(completed = true))
        val set = sent.getJSONArray("exercises").getJSONObject(0).getJSONArray("sets").getJSONObject(1)
        assertFalse(set.has("reps_l"))
        assertFalse(set.has("reps_r"))
    }

    @Test
    fun `a per-side set is written back per side`() {
        val w = Session.parse(split)!!
        val draft = Session.suggest(w.exercises[0], 0)
        assertEquals(8, draft.repsLeft)
        val sent = Session.upsert(w.raw, draft.copy(repsLeft = 7, completed = true))
        val set = sent.getJSONArray("exercises").getJSONObject(0).getJSONArray("sets").getJSONObject(0)
        assertEquals(7, set.getInt("reps_l"))
        assertEquals(8, set.getInt("reps_r"))
        // reps is the weaker side, so records and an older phone count 7.
        assertEquals(7, set.getInt("reps"))
        assertEquals(7, Session.applyChange(w, draft.copy(repsLeft = 7)).exercises[0].sets[0].reps)
    }

    @Test
    fun `split reps count at the weaker side`() {
        assertEquals(6, Session.sideReps(10, 6))
        assertEquals(10, Session.sideReps(10, null))
        assertNull(Session.sideReps(null, null))
        // A set an older phone saved with reps left at 12 counts as 6.
        val w = Session.parse(split.replace("\"reps_l\":8,\"reps_r\":8", "\"reps\":12,\"reps_l\":10,\"reps_r\":6"))!!
        assertEquals(6, w.exercises[0].sets[0].countedReps)
        assertEquals(8, Session.parse(body)!!.exercises[0].sets[1].countedReps)
    }

    @Test
    fun `a hold is written back as seconds`() {
        val w = Session.parse(plank)!!
        val sent = Session.upsert(w.raw, Session.suggest(w.exercises[0], 0).copy(durationSec = 75, completed = true))
        val set = sent.getJSONArray("exercises").getJSONObject(0).getJSONArray("sets").getJSONObject(0)
        assertEquals(75, set.getInt("duration_sec"))
        assertTrue(set.getBoolean("completed"))
    }

    private val sidePlank = """
        {"workout":{"id":4,"date":"2026-11-07","name":"Core","exercises":[
          {"uuid":"e4","exercise_id":8,"exercise_name":"Side Plank","set_type":"time","load_type":"unilateral","sets":[
            {"uuid":"q1","duration_sec":40,"duration_l_sec":45,"duration_r_sec":40,"completed":false},
            {"uuid":"q2","duration_sec":40,"completed":false}
          ]}
        ]}}
    """.trimIndent()

    @Test
    fun `a hold timed per side on the phone keeps its sides when the watch logs it`() {
        // Issue #143: the watch times one hold, the shorter side, and writes
        // duration_sec; the sides it does not write ride along untouched.
        val w = Session.parse(sidePlank)!!
        val ex = w.exercises[0]
        assertTrue(ex.sets[0].holdSides)
        assertFalse(ex.sets[1].holdSides)
        assertEquals("0:45 / 0:40", Session.setLine(ex, ex.sets[0], "kg"))
        val draft = Session.suggest(ex, 0)
        assertEquals(40, draft.durationSec)
        val ticked = Session.upsert(w.raw, draft.copy(completed = true))
        val set = ticked.getJSONArray("exercises").getJSONObject(0).getJSONArray("sets").getJSONObject(0)
        assertEquals(listOf(40, 45, 40), listOf(set.getInt("duration_sec"), set.getInt("duration_l_sec"), set.getInt("duration_r_sec")))
        assertTrue(set.getBoolean("completed"))
        val shown = Session.applyChange(w, draft.copy(completed = true)).exercises[0].sets[0]
        assertTrue(shown.holdSides)
        // A new time from the watch is the one shown; the sides stay on the set.
        val changed = Session.upsert(w.raw, draft.copy(durationSec = 50, completed = true))
        val c = changed.getJSONArray("exercises").getJSONObject(0).getJSONArray("sets").getJSONObject(0)
        assertEquals(listOf(50, 45, 40), listOf(c.getInt("duration_sec"), c.getInt("duration_l_sec"), c.getInt("duration_r_sec")))
        val after = Session.applyChange(w, draft.copy(durationSec = 50, completed = true)).exercises[0]
        assertFalse(after.sets[0].holdSides)
        assertEquals("0:50", Session.setLine(after, after.sets[0], "kg"))
    }

    private val superset = """
        {"workout":{"id":5,"date":"2026-09-21","name":"Arms","exercises":[
          {"uuid":"a1","exercise_id":31,"exercise_name":"Curl","superset_id":"g1","superset_size":2,"rest_sec":120,"sets":[
            {"uuid":"c1","reps":12,"weight":30,"completed":false},
            {"uuid":"c2","reps":12,"weight":30,"completed":false}
          ]},
          {"uuid":"a2","exercise_id":32,"exercise_name":"Pushdown","superset_id":"g1","superset_size":2,"sets":[
            {"uuid":"d1","reps":12,"weight":40,"completed":false},
            {"uuid":"d2","reps":12,"weight":40,"completed":false}
          ]},
          {"uuid":"a3","exercise_id":33,"exercise_name":"Hammer Curl","sets":[
            {"uuid":"h1","reps":10,"weight":25,"completed":false}
          ]}
        ]}}
    """.trimIndent()

    @Test
    fun `a pairing is one block, and a standalone lift is its own`() {
        val w = Session.parse(superset)!!
        val blocks = Session.blocks(w)
        assertEquals(2, blocks.size)
        assertEquals(listOf("a1", "a2"), blocks[0].map { it.uuid })
        assertEquals(listOf("a3"), blocks[1].map { it.uuid })
    }

    @Test
    fun `half a superset is still work`() {
        var w = Session.parse(superset)!!
        w = log(w, "a1", "c1")
        w = log(w, "a1", "c2")
        // Both of the Curl sets are behind you, and the Pushdown is not: the
        // pairing has not moved anywhere.
        assertFalse(Session.blockDone(Session.blocks(w)[0]))
        assertEquals(2, Session.ordered(w).first.size)
        assertTrue(Session.ordered(w).second.isEmpty())
    }

    @Test
    fun `a finished pairing moves under what is left, whole`() {
        var w = Session.parse(superset)!!
        for (set in listOf("c1" to "a1", "c2" to "a1", "d1" to "a2", "d2" to "a2")) {
            w = log(w, set.second, set.first)
        }
        val (todo, finished) = Session.ordered(w)
        assertEquals(1, todo.size)
        assertEquals(listOf("a3"), todo[0].map { it.uuid })
        assertEquals(1, finished.size)
        assertEquals(listOf("a1", "a2"), finished[0].map { it.uuid })
    }

    @Test
    fun `reopening a set brings the block straight back`() {
        var w = Session.parse(superset)!!
        for (set in listOf("c1" to "a1", "c2" to "a1", "d1" to "a2", "d2" to "a2")) {
            w = log(w, set.second, set.first)
        }
        assertEquals(1, Session.ordered(w).second.size)
        val curl = w.exercise("a1")!!
        val reopened = Session.suggest(curl, 0).copy(completed = false)
        w = Session.applyChange(w, reopened)
        assertTrue(Session.ordered(w).second.isEmpty())
        assertEquals(2, Session.ordered(w).first.size)
    }

    @Test
    fun `an exercise with no sets is not finished by having none`() {
        val empty = """
            {"workout":{"id":6,"date":"2026-09-21","name":"Empty","exercises":[
              {"uuid":"z1","exercise_id":41,"exercise_name":"Nothing Yet","sets":[]}
            ]}}
        """.trimIndent()
        val w = Session.parse(empty)!!
        assertFalse(Session.blockDone(Session.blocks(w)[0]))
    }

    @Test
    fun `finishing the session survives the outbox with its length`() {
        val op = Pairing.Op("2026-09-21", 7L, minutes = 42.5, finished = true, seq = 3L)
        val back = Pairing.Op.from(op.toJson())
        assertTrue(back.finished)
        assertEquals(42.5, back.minutes!!, 0.001)
        assertEquals(7L, back.workoutId)
        assertEquals(3L, back.seq)
    }

    @Test
    fun `finishing is its own entry, not the one the clock uses`() {
        // Same key would mean queueing one throws the other away, and the
        // session would arrive finished with no length, or timed but open.
        val timed = Pairing.Op("2026-09-21", 7L, minutes = 42.5)
        val over = Pairing.Op("2026-09-21", 7L, minutes = 42.5, finished = true)
        assertEquals("duration", timed.key)
        assertEquals("finished", over.key)
    }

    @Test
    fun `a session finished with no clock running carries no length`() {
        val op = Pairing.Op("2026-09-21", 7L, minutes = null, finished = true, seq = 1L)
        val back = Pairing.Op.from(op.toJson())
        assertTrue(back.finished)
        assertNull(back.minutes)
    }

    private fun log(w: Session.Workout, ex: String, set: String): Session.Workout {
        val exercise = w.exercise(ex)!!
        val index = exercise.sets.indexOfFirst { it.uuid == set }
        return Session.applyChange(w, Session.suggest(exercise, index).copy(completed = true))
    }

    @Test
    fun `a superset alternates rather than running one exercise dry`() {
        var w = Session.parse(superset)!!
        assertEquals("c1", Session.next(w)!!.set.uuid)
        w = log(w, "a1", "c1")
        assertEquals("d1", Session.next(w)!!.set.uuid)
        w = log(w, "a2", "d1")
        assertEquals("c2", Session.next(w)!!.set.uuid)
        w = log(w, "a1", "c2")
        assertEquals("d2", Session.next(w)!!.set.uuid)
        w = log(w, "a2", "d2")
        // The pairing is done, so the session moves on to what follows it.
        assertEquals("h1", Session.next(w)!!.set.uuid)
    }

    @Test
    fun `each pairing gets a letter and each exercise its place in it`() {
        val w = Session.parse(superset)!!
        assertEquals("A1", Session.supersetLabel(w, w.exercise("a1")!!))
        assertEquals("A2", Session.supersetLabel(w, w.exercise("a2")!!))
        // The exercise on its own is not in a pairing and says nothing.
        assertNull(Session.supersetLabel(w, w.exercise("a3")!!))
        assertEquals("Pushdown", Session.partners(w, w.exercise("a1")!!).joinToString { it.name })
        assertTrue(Session.partners(w, w.exercise("a3")!!).isEmpty())
    }

    @Test
    fun `a second pairing is the next letter along`() {
        val two = """
            {"workout":{"id":6,"date":"2026-09-21","name":"Arms","exercises":[
              {"uuid":"a1","exercise_id":31,"exercise_name":"Curl","superset_id":"g1","superset_size":2,"sets":[
                {"uuid":"c1","reps":12,"weight":30,"completed":false}]},
              {"uuid":"a2","exercise_id":32,"exercise_name":"Pushdown","superset_id":"g1","superset_size":2,"sets":[
                {"uuid":"d1","reps":12,"weight":40,"completed":false}]},
              {"uuid":"a3","exercise_id":33,"exercise_name":"Hammer Curl","superset_id":"g2","superset_size":2,"sets":[
                {"uuid":"h1","reps":10,"weight":25,"completed":false}]},
              {"uuid":"a4","exercise_id":34,"exercise_name":"Skullcrusher","superset_id":"g2","superset_size":2,"sets":[
                {"uuid":"k1","reps":10,"weight":45,"completed":false}]}
            ]}}
        """.trimIndent()
        val w = Session.parse(two)!!
        assertEquals("A1", Session.supersetLabel(w, w.exercise("a1")!!))
        assertEquals("A2", Session.supersetLabel(w, w.exercise("a2")!!))
        assertEquals("B1", Session.supersetLabel(w, w.exercise("a3")!!))
        assertEquals("B2", Session.supersetLabel(w, w.exercise("a4")!!))
        // And the pairings alternate within themselves, not across.
        assertEquals("c1", Session.next(w)!!.set.uuid)
        val after = Session.applyChange(w, Session.suggest(w.exercise("a1")!!, 0).copy(completed = true))
        assertEquals("d1", Session.next(after)!!.set.uuid)
    }

    @Test
    fun `a set in a pairing is named by its round, not by where it sits`() {
        // The third exercise joins at round 2: its two sets are rounds 2 and
        // 3, and calling them "set 1" and "set 2" would put you in the wrong
        // round of the pairing.
        val asymmetric = """
            {"workout":{"id":8,"date":"2026-09-21","name":"Arms","exercises":[
              {"uuid":"a1","exercise_name":"Curl","superset_id":"g1","superset_size":3,"sets":[
                {"uuid":"c1","reps":12,"weight":30,"completed":false},
                {"uuid":"c2","reps":12,"weight":30,"completed":false},
                {"uuid":"c3","reps":12,"weight":30,"completed":false}]},
              {"uuid":"a2","exercise_name":"Pushdown","superset_id":"g1","superset_size":3,"sets":[
                {"uuid":"d1","reps":12,"weight":40,"completed":false},
                {"uuid":"d2","reps":12,"weight":40,"completed":false},
                {"uuid":"d3","reps":12,"weight":40,"completed":false}]},
              {"uuid":"a3","exercise_name":"Hammer Curl","superset_id":"g1","superset_size":3,"sets":[
                {"uuid":"h2","number":2,"reps":10,"weight":25,"completed":false},
                {"uuid":"h3","number":3,"reps":10,"weight":25,"completed":false}]}
            ]}}
        """.trimIndent()
        val w = Session.parse(asymmetric)!!
        val late = w.exercise("a3")!!
        assertEquals(2, Session.setNumber(late, late.sets[0]))
        assertEquals(3, Session.setNumber(late, late.sets[1]))
        assertEquals("Round 2 of 3", Session.setTitle(w, late, late.sets[0]))
        assertEquals("Round 3 of 3", Session.setTitle(w, late, late.sets[1]))
        // The exercises that run the whole way through read as you would expect.
        val first = w.exercise("a1")!!
        assertEquals("Round 1 of 3", Session.setTitle(w, first, first.sets[0]))

        // And the order follows the rounds: an exercise that only joins at
        // round two waits until round one is finished by the others.
        var day = w
        assertEquals("c1", Session.next(day)!!.set.uuid)
        day = Session.applyChange(day, Session.suggest(day.exercise("a1")!!, 0).copy(completed = true))
        assertEquals("d1", Session.next(day)!!.set.uuid)
        day = Session.applyChange(day, Session.suggest(day.exercise("a2")!!, 0).copy(completed = true))
        // Round one is done. Not the latecomer's turn yet: round two starts
        // back at the top of the pairing.
        assertEquals("c2", Session.next(day)!!.set.uuid)
        day = Session.applyChange(day, Session.suggest(day.exercise("a1")!!, 1).copy(completed = true))
        assertEquals("d2", Session.next(day)!!.set.uuid)
        day = Session.applyChange(day, Session.suggest(day.exercise("a2")!!, 1).copy(completed = true))
        // Now it is, because round two is where it comes in.
        assertEquals("h2", Session.next(day)!!.set.uuid)
    }

    @Test
    fun `the list says where each exercise stands without tapping into it`() {
        var w = Session.parse(superset)!!
        // Nothing done yet: due in round one, nothing behind you.
        assertEquals("Round 1 · 0/2 done", Session.standing(w.exercise("a1")!!))
        // The one on its own counts sets, not rounds.
        assertEquals("Set 1 · 0/1 done", Session.standing(w.exercise("a3")!!))

        w = Session.applyChange(w, Session.suggest(w.exercise("a1")!!, 0).copy(completed = true))
        assertEquals("Round 2 · 1/2 done", Session.standing(w.exercise("a1")!!))
        // Its partner has not moved.
        assertEquals("Round 1 · 0/2 done", Session.standing(w.exercise("a2")!!))

        w = Session.applyChange(w, Session.suggest(w.exercise("a1")!!, 1).copy(completed = true))
        assertEquals("All 2 done", Session.standing(w.exercise("a1")!!))
    }

    @Test
    fun `a warm-up says so on the list rather than claiming a round`() {
        // The warm-up still to do, so that is what this exercise is due for.
        val notYet = body.replace(
            "{\"uuid\":\"s1\",\"reps\":10,\"weight\":135,\"completed\":true,\"warmup\":true}",
            "{\"uuid\":\"s1\",\"reps\":10,\"weight\":135,\"completed\":false,\"warmup\":true}",
        )
        val w = Session.parse(notYet)!!
        assertEquals("Warm-up · 0/3 done", Session.standing(w.exercise("e1")!!))
        // Once it is out of the way, the working sets start counting at one.
        assertEquals("Set 1 · 1/3 done", Session.standing(Session.parse(body)!!.exercise("e1")!!))
    }

    @Test
    fun `an exercise on its own has sets, not rounds`() {
        val w = Session.parse(body)!!
        val bench = w.exercise("e1")!!
        // The warm-up carries no number at all; the working sets start at one.
        assertEquals("Warm-up", Session.setTitle(w, bench, bench.sets[0]))
        assertEquals("Set 1 of 2", Session.setTitle(w, bench, bench.sets[1]))
        assertEquals("Set 2 of 2", Session.setTitle(w, bench, bench.sets[2]))
        assertEquals(0, Session.setNumber(bench, bench.sets[0]))
    }

    @Test
    fun `a superset rests after the round, not between the two exercises`() {
        var w = Session.parse(superset)!!
        w = log(w, "a1", "c1")
        assertFalse(Session.shouldRest(w, "a1", "c1"))
        w = log(w, "a2", "d1")
        assertTrue(Session.shouldRest(w, "a2", "d1"))
    }

    @Test
    fun `a warm-up rests after nothing`() {
        val w = log(Session.parse(body)!!, "e1", "s1")
        assertFalse(Session.shouldRest(w, "e1", "s1"))
        val working = log(w, "e1", "s2")
        assertTrue(Session.shouldRest(working, "e1", "s2"))
    }

    @Test
    fun `the next round starts back at the top of the pairing`() {
        val w = log(Session.parse(superset)!!, "a2", "d1")
        assertEquals("Curl", Session.upNext(w, "a2")!!.name)
        assertEquals("Bench Press", Session.upNext(Session.parse(body)!!, "e1")!!.name)
    }

    @Test
    fun `a plan's own rest beats the account's`() {
        val w = Session.parse(superset)!!
        val settings = JSONObject("""{"restDuration":60}""")
        assertEquals(120, Session.restFor(w, "a1", settings))
        // The pairing's rest is the one at the top of it, whichever half you
        // just finished.
        assertEquals(120, Session.restFor(w, "a2", settings))
        assertEquals(60, Session.restFor(w, "a3", settings))
    }

    @Test
    fun `an exercise's own rest beats the account's, and a plan's beats both`() {
        val w = Session.parse(superset)!!
        val settings = JSONObject("""{"restDuration":60,"restPerExercise":{"31":45,"32":45,"33":180}}""")
        assertEquals(180, Session.restFor(w, "a3", settings))
        assertEquals(120, Session.restFor(w, "a2", settings))
        // As text, and with nothing usable in it.
        assertEquals(180, Session.restFor(w, "a3", JSONObject().put("restDuration", 60).put("restPerExercise", "{\"33\":180}")))
        assertEquals(60, Session.restFor(w, "a3", JSONObject("""{"restDuration":60,"restPerExercise":{"33":0}}""")))
        assertEquals(60, Session.restFor(w, "a3", JSONObject("""{"restDuration":60,"restPerExercise":"x"}""")))
    }

    @Test
    fun `the rest timer stays off until the account turns it on`() {
        assertFalse(Session.restEnabled(null))
        assertFalse(Session.restEnabled(JSONObject("{}")))
        assertTrue(Session.restEnabled(JSONObject("""{"restTimerEnabled":true}""")))
    }

    @Test
    fun `last time is the best working set of the last session that had one`() {
        val recent = """
            [
              {"date":"2026-09-21","exercises":[{"exercise_id":11,"exercise_name":"Bench Press","sets":[
                {"uuid":"x","reps":3,"weight":225,"completed":true}]}]},
              {"date":"2026-09-18","exercises":[
                {"exercise_id":11,"exercise_name":"Bench Press","sets":[
                  {"uuid":"a","reps":10,"weight":135,"completed":true,"warmup":true},
                  {"uuid":"b","reps":8,"weight":185,"completed":true},
                  {"uuid":"c","reps":6,"weight":195,"completed":true},
                  {"uuid":"d","reps":6,"weight":205,"completed":false}]},
                {"exercise_id":7,"exercise_name":"Plank","set_type":"time","sets":[
                  {"uuid":"e","duration_sec":45,"completed":true},
                  {"uuid":"f","duration_sec":75,"completed":true}]}]},
              {"date":"2026-09-15","exercises":[{"exercise_id":11,"exercise_name":"Bench Press","sets":[
                {"uuid":"g","reps":8,"weight":175,"completed":true}]}]}
            ]
        """.trimIndent()
        val lines = Session.lastTimes(recent, "2026-09-21", "lbs")
        // Today is not last time, a warm-up is not the answer, and neither is
        // a set that was planned but never done.
        assertEquals("195 lbs x 6 reps", lines["id:11"])
        // A hold quotes the longest one.
        assertEquals("1:15", lines["id:7"])
        assertNull(lines["id:99"])
        // And the same answer is there under the name, for a session that
        // carries no catalogue ids at all.
        assertEquals("195 lbs x 6 reps", lines["name:bench press"])
    }

    @Test
    fun `last time survives a session with nothing completed`() {
        val recent = """
            [{"date":"2026-09-20","exercises":[{"exercise_id":11,"sets":[{"uuid":"a","reps":8,"weight":185,"completed":false}]}]},
             {"date":"2026-09-18","exercises":[{"exercise_id":11,"sets":[{"uuid":"b","reps":8,"weight":180,"completed":true}]}]}]
        """.trimIndent()
        assertEquals("180 lbs x 8 reps", Session.lastTimes(recent, "2026-09-21", "lbs")["id:11"])
    }

    @Test
    fun `the id and the name never answer with different sessions`() {
        // Last Thursday's was built from a template and carries only a name.
        // The one before it came from the catalogue and carries both. Reading
        // by id must not reach back past the newer session.
        val recent = """
            [{"date":"2026-09-18","exercises":[
               {"exercise_name":"Bench Press","uuid":"x1","sets":[
                 {"uuid":"a","reps":8,"weight":205,"completed":true}]}]},
             {"date":"2026-09-15","exercises":[
               {"exercise_id":11,"exercise_name":"Bench Press","uuid":"x2","sets":[
                 {"uuid":"b","reps":8,"weight":185,"completed":true}]}]}]
        """.trimIndent()
        val lines = Session.lastTimes(recent, "2026-09-21", "lbs")
        assertEquals("205 lbs x 8 reps", lines["name:bench press"])
        // The older session must not have claimed the id key for itself.
        assertNull(lines["id:11"])
        // So an exercise carrying the id still reads the newer session.
        val today = Session.parse(
            """{"workout":{"id":1,"date":"2026-09-21","name":"Push","exercises":[
                 {"uuid":"y1","exercise_id":11,"exercise_name":"Bench Press","sets":[
                   {"uuid":"c","reps":8,"weight":205,"completed":false}]}]}}"""
        )!!
        assertEquals(
            "205 lbs x 8 reps",
            Session.lastKeys(today.exercises[0]).firstNotNullOfOrNull { lines[it] },
        )
    }

    @Test
    fun `a session with no catalogue ids still finds what you did last time`() {
        // What a template-built session actually looks like: names, no ids.
        val recent = """
            [{"date":"2026-09-18","exercises":[
              {"exercise_name":"Deadlifts - TB","uuid":"x1","sets":[
                {"uuid":"a","reps":10,"weight":275,"completed":true}]}]}]
        """.trimIndent()
        val lines = Session.lastTimes(recent, "2026-09-21", "lbs")
        assertEquals("275 lbs x 10 reps", lines["name:deadlifts - tb"])

        val today = Session.parse(
            """{"workout":{"id":1,"date":"2026-09-21","name":"Lower","exercises":[
                 {"uuid":"y1","exercise_name":"Deadlifts - TB","sets":[
                   {"uuid":"b","reps":10,"weight":225,"completed":false}]}]}}"""
        )!!
        val found = Session.lastKeys(today.exercises[0]).firstNotNullOfOrNull { lines[it] }
        assertEquals("275 lbs x 10 reps", found)
    }

    @Test
    fun `progress reads the way a glance wants it`() {
        assertEquals("1 of 4", Session.progress(Session.parse(body)))
        assertEquals("No session", Session.progress(null))
    }

    @Test
    fun `a set on a list says what it is`() {
        val w = Session.parse(body)!!
        assertEquals("185 lbs x 8 reps", Session.setLine(w.exercises[0], w.exercises[0].sets[1], "lbs"))
        val p = Session.parse(plank)!!
        assertEquals("1:00", Session.setLine(p.exercises[0], p.exercises[0].sets[0], "lbs"))
        val s = Session.parse(split)!!
        assertEquals("40 lbs x 8 / 8", Session.setLine(s.exercises[0], s.exercises[0].sets[0], "lbs"))
    }

    @Test
    fun `a weight has no pointless decimal`() {
        assertEquals("60 kg", Session.weightText(60.0, "kg"))
        assertEquals("62.5 kg", Session.weightText(62.5, "kg"))
        assertEquals("Bodyweight", Session.weightText(0.0, "lbs"))
    }

    @Test
    fun `a session's length reads the way the phone writes it`() {
        assertEquals("0:42", Session.elapsed(42_000))
        assertEquals("42:10", Session.elapsed(2_530_000))
        assertEquals("1:04:12", Session.elapsed(3_852_000))
        assertEquals("0:00", Session.elapsed(-5))
    }

    @Test
    fun `the session timer keeps counting without the phone, and stops when paused`() {
        val now = 1_700_000_000_000L
        val running = Pairing.SessionTimer("2026-09-21", now - 60_000, 120.0, false, 0.0)
        // Two minutes on the clock when it started, one minute ago.
        assertEquals(180_000L, running.elapsedMs(now))
        // And it goes on counting on its own, with the phone nowhere near.
        assertEquals(240_000L, running.elapsedMs(now + 60_000))
        val paused = Pairing.SessionTimer("2026-09-21", now - 60_000, 120.0, true, 150.0)
        assertEquals(150_000L, paused.elapsedMs(now))
        assertEquals(150_000L, paused.elapsedMs(now + 60_000))
    }

    @Test
    fun `pausing holds the total, and resuming carries on from it`() {
        val now = 1_700_000_000_000L
        val running = Pairing.SessionTimer("2026-09-21", now - 600_000, 0.0, false, 0.0)
        val paused = running.pausedAt(now)
        assertTrue(paused.paused)
        assertEquals(600_000L, paused.elapsedMs(now + 120_000))
        val resumed = paused.resumedAt(now + 120_000)
        assertFalse(resumed.paused)
        // Ten minutes before the pause, one minute after resuming.
        assertEquals(660_000L, resumed.elapsedMs(now + 180_000))
    }

    @Test
    fun `the length written down is the length the phone would write`() {
        val now = 1_700_000_000_000L
        // 47 minutes and 18 seconds is 47.3 minutes, to a tenth, as on the phone.
        val timer = Pairing.SessionTimer("2026-09-21", now - 2_838_000, 0.0, false, 0.0)
        assertEquals(47.3, timer.minutes(now), 0.001)
    }

    @Test
    fun `a queued change survives being written down, whichever kind it is`() {
        val set = Pairing.Op(
            "2026-09-21", 7,
            change = Session.Change("e1", "s2", 190.0, 7, null, null, 0, true, false),
            seq = 12,
        )
        val back = Pairing.Op.from(set.toJson())
        assertEquals(set, back)
        assertEquals("s2", back.key)

        val length = Pairing.Op("2026-09-21", 7, minutes = 47.3, seq = 13)
        val lengthBack = Pairing.Op.from(length.toJson())
        assertEquals(length, lengthBack)
        assertEquals(47.3, lengthBack.minutes!!, 0.001)
        assertNull(lengthBack.change)
        assertEquals("duration", lengthBack.key)
        // The number each entry carries is what a send removes it by, so it
        // has to survive being written down.
        assertEquals(12L, back.seq)
        assertEquals(13L, lengthBack.seq)
    }

    @Test
    fun `how near a rest is to over is not just a percentage`() {
        // The clock decides urgency, the proportion decides "getting on".
        assertEquals(Session.Urgency.NOW, Session.urgency(8, 90))
        assertEquals(Session.Urgency.SOON, Session.urgency(25, 90))
        assertEquals(Session.Urgency.SOON, Session.urgency(26, 90))
        assertEquals(Session.Urgency.CALM, Session.urgency(60, 90))
        // A long rest is not urgent just because a third of it is left.
        assertEquals(Session.Urgency.SOON, Session.urgency(80, 300))
        assertEquals(Session.Urgency.CALM, Session.urgency(200, 300))
        assertEquals(Session.Urgency.NOW, Session.urgency(0, 90))
    }

    @Test
    fun `the countdown reads as a clock`() {
        assertEquals("1:30", Session.clock(90))
        assertEquals("0:05", Session.clock(5))
        assertEquals("0:00", Session.clock(-3))
    }

    @Test
    fun `rest follows the account, and falls back to LiftTrace's own default`() {
        assertEquals(120, Session.restSeconds(JSONObject("""{"restDuration":120}""")))
        assertEquals(120, Session.restSeconds(JSONObject("""{"restDuration":"120"}""")))
        assertEquals(90, Session.restSeconds(null))
        assertEquals(90, Session.restSeconds(JSONObject("""{"restDuration":0}""")))
        assertTrue(Session.restAutoStart(null))
        assertFalse(Session.restAutoStart(JSONObject("""{"restAutoStart":false}""")))
    }

    @Test
    fun `pounds is the default, and the step is the smallest plate pair`() {
        assertEquals("lbs", Session.weightUnit(null))
        assertEquals("lbs", Session.weightUnit(JSONObject("""{"weightUnit":"lbs"}""")))
        assertEquals("kg", Session.weightUnit(JSONObject("""{"weightUnit":"kg"}""")))
        assertEquals(5.0, Session.weightStep("lbs"), 0.001)
        assertEquals(2.5, Session.weightStep("kg"), 0.001)
    }

    // Distance and calories (issue #119).
    private val engine = """
        {"workout":{"id":11,"date":"2026-11-06","name":"Engine","exercises":[
          {"uuid":"r1","exercise_id":31,"exercise_name":"Sled Push","set_type":"distance","distance_unit":"m","sets":[
            {"uuid":"d1","reps":0,"weight":90,"distance_m":20,"completed":true},
            {"uuid":"d2","reps":0,"weight":90,"distance_m":20,"completed":false}
          ]},
          {"uuid":"r2","exercise_id":32,"exercise_name":"Assault Bike","sets":[
            {"uuid":"c1","reps":0,"weight":0,"calories":18,"completed":false}
          ]},
          {"uuid":"r3","exercise_id":33,"exercise_name":"Run","set_type":"distance","distance_unit":"mi","sets":[
            {"uuid":"m1","reps":0,"weight":0,"distance_m":1609.344,"completed":true}
          ]}
        ]}}
    """.trimIndent()

    @Test
    fun `a distance or calorie exercise reads as itself, with its unit`() {
        val w = Session.parse(engine)!!
        val sled = w.exercises[0]
        assertEquals(Session.TYPE_DISTANCE, sled.setType)
        assertTrue(sled.byDistance)
        assertEquals("m", Session.distanceUnit(sled, "lbs"))
        // No unit on the entry: the phone's default for the name and system.
        assertEquals("yd", Session.distanceUnit(w.exercises[1].copy(name = "Rower"), "lbs"))
        assertEquals("km", Session.distanceUnit(w.exercises[1].copy(name = "Running"), "kg"))
        assertEquals(20.0, sled.sets[1].distanceM, 0.001)
        // No set_type on the entry: the calories on its sets decide.
        assertEquals(Session.TYPE_CALORIES, w.exercises[1].setType)
        assertEquals(18, w.exercises[1].sets[0].calories)
        assertEquals("90 kg x 20 m", Session.setLine(sled, sled.sets[0], "kg"))
        assertEquals("1 mi", Session.setLine(w.exercises[2], w.exercises[2].sets[0], "kg"))
        assertEquals("18 cal", Session.setLine(w.exercises[1], w.exercises[1].sets[0], "kg"))
    }

    @Test
    fun `a distance set is offered and sent back in meters, and carries no volume`() {
        val w = Session.parse(engine)!!
        val draft = Session.suggest(w.exercises[0], 1)
        assertEquals(20.0, draft.distanceM, 0.001)
        val sent = Session.upsert(w.raw, draft.copy(distanceM = draft.distanceM + Session.distanceStepM("m"), completed = true))
        val set = sent.getJSONArray("exercises").getJSONObject(0).getJSONArray("sets").getJSONObject(1)
        assertEquals(30.0, set.getDouble("distance_m"), 0.001)
        assertTrue(set.getBoolean("completed"))
        assertEquals(0.0, Session.volume(w.exercises[0]), 0.001)
        assertEquals("1.5 mi", Session.distanceText(1609.344 * 1.5, "mi"))
        assertEquals(160.9344, Session.distanceStepM("mi"), 0.0001)
        val cal = Session.upsert(w.raw, Session.suggest(w.exercises[1], 0).copy(calories = 21, completed = true))
        assertEquals(21, cal.getJSONArray("exercises").getJSONObject(1).getJSONArray("sets").getJSONObject(0).getInt("calories"))
    }

    @Test
    fun `a set from a watch that never heard of distance keeps its distance`() {
        // What an older watch sends: a change with no distance on it, ticking the set.
        val w = Session.parse(engine)!!
        val sent = Session.upsert(w.raw, Session.Change("r1", "d2", 90.0, 0, null, null, 0, true, false))
        val set = sent.getJSONArray("exercises").getJSONObject(0).getJSONArray("sets").getJSONObject(1)
        assertEquals(20.0, set.getDouble("distance_m"), 0.001)
    }
}

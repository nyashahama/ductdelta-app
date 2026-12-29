package com.ductdelta.mobile

import org.junit.Assert.*
import org.junit.Test

class BatchTests {
    @Test
    fun setupAndObservationsStayTogetherAtTheBatchBoundary() {
        val notes = List(24) { event("a", "note", obj("text" to "Before")) }
        val setup = listOf("sites", "assets", "jobs").map { change("job", "/" + it, obj()) }
        assertEquals(24, sendable(notes + setup).size)
        assertEquals(25, sendable(notes.take(22) + setup).size)
        val group = event("s", "reading", obj("for_card_seq" to 3))
        val other = event("s", "answer", obj("for_card_seq" to 4))
        val photo = event("s", "photo", obj("for_card_seq" to 3))
        assertEquals(
            notes.map { it.id },
            sendable(notes + listOf(group, other, photo)).map { it.id },
        )
        assertEquals(25, sendable(notes + listOf(group, other)).size)
        assertEquals(25, sendable(List(26) { group }).size)
    }

    @Test
    fun overlappingGroupsMoveBoundaryBackInOrder() {
        val notes = List(22) { event("s", "note", obj()) }
        val a = event("a", "answer", obj("for_card_seq" to 2))
        val b = event("b", "answer", obj("for_card_seq" to 2))
        assertEquals(22, sendable(notes + listOf(a, b, a, b)).size)
    }
}

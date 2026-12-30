package com.ductdelta.mobile

import org.junit.Assert.*
import org.junit.Test

class LeadReceiptTests {
    private val sent =
        obj(
            "id" to "request",
            "job_id" to "job",
            "session_id" to "visit",
            "requested_by" to "tech",
            "recipient_id" to "lead",
            "question" to "Check the panel?",
            "status" to "sent",
            "requested_at" to "2026-07-01T12:20:00Z",
        )
    private val acknowledged =
        sent.adding(obj("status" to "acknowledged", "acknowledged_at" to "2026-07-01T12:21:00Z"))
    private val answer =
        acknowledged.adding(
            obj(
                "status" to "answered",
                "answered_at" to "2026-07-01T12:22:00Z",
                "reply" to "Review the label.",
            )
        )

    private fun matches(row: Record) =
        sentQuestion(row, "request", "visit", "tech", "lead", "Check the panel?")

    @Test
    fun retryCanReturnALaterStateOfTheSameRequest() {
        val cancelled = obj("status" to "cancelled", "cancelled_at" to "2026-07-01T12:23:00Z")
        for (row in listOf(sent, acknowledged, answer)) assertTrue(matches(row))
        for (row in listOf(sent, acknowledged)) {
            assertTrue(matches(row.adding(cancelled)))
            assertTrue(matches(row.adding(obj("status" to "ended"))))
        }
        assertTrue(sentReply(answer, "request", "lead", "Review the label."))
        assertFalse(sentReply(answer, "request", "lead", "Review the other label."))
    }

    @Test
    fun incompleteOrContradictoryReceiptCannotRetireTheDraft() {
        assertTrue(sameQuestion(acknowledged, sent))
        assertTrue(sameQuestion(answer, sent))
        assertFalse(sameQuestion(answer.adding(obj("question" to "Wrong question")), sent))
        assertFalse(sameQuestion(acknowledged.adding(obj("job_id" to "other")), sent))
        assertFalse(sameQuestion(acknowledged.adding(obj("status" to "sent")), sent))
        val fields =
            listOf("id", "session_id", "job_id", "question", "requested_by", "recipient_id", "requested_at", "status")
        for (field in fields) {
            assertFalse(field, matches(sent.adding(obj(field to ""))))
            assertFalse(field, sentReply(answer.adding(obj(field to "")), "request", "lead", "Review the label."))
        }
        for (status in listOf("pending", "answered", "acknowledged", "cancelled")) {
            assertFalse(status, matches(sent.adding(obj("status" to status))))
        }
        assertFalse(matches(sent.adding(obj("question" to "Check the fan?"))))
        assertFalse(matches(answer.adding(obj("status" to "sent"))))
        assertFalse(matches(answer.adding(obj("reply" to " "))))
        assertFalse(matches(acknowledged.adding(obj("acknowledged_at" to "yesterday"))))
        assertFalse(sentReply(answer.adding(obj("answered_at" to "")), "request", "lead", "Review the label."))
        assertFalse(sentReply(answer.adding(obj("saved" to true)), "request", "lead", "Review the label."))
    }
}

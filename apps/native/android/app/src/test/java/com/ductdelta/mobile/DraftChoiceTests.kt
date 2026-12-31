package com.ductdelta.mobile

import java.time.ZoneId
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Test

class DraftChoiceTests {
    @Test
    fun draftKeysSurviveTitleChanges() {
        val prefixes =
            mapOf(
                Page.NEW to "NEW",
                Page.START to "START",
                Page.REPAIR to "REPAIR",
                Page.EDIT to "EDIT",
                Page.HELP to "HELP",
                Page.REPLY to "REPLY",
                Page.PLAN to "PLAN",
                Page.IDENTIFY to "IDENTIFY",
                Page.READING to "READING",
                Page.VISIT to "VISIT",
            )
        for ((page, prefix) in prefixes) {
            val key = "$prefix|work|context|7"
            val route = requireNotNull(Route.fromDraft(key))
            assertEquals(Route(page, "work", "context", 7), route)
            assertEquals(key, route.draft)
            assertEquals(page.title, DraftChoice(route, "").title)
        }
        assertEquals("NEW|||0", Route(Page.NEW).draft)
        assertEquals("", Route(Page.DAY).draft)
    }

    private val zone = ZoneId.of("America/New_York")

    private fun job(route: Route, serial: String, seconds: String) =
        obj(
            "id" to route.id,
            "version" to 2,
            "assigned_to" to "tech",
            "status" to "open",
            "asset_id" to route.context,
            "asset" to
                obj(
                    "id" to route.context,
                    "site_name" to "Grove Bakery",
                    "site_address" to "Private road",
                    "serial" to serial,
                ),
            "opened_at" to "2026-04-29T13:12:" + seconds + "Z",
        )

    @Test
    fun matchBySiteThenSerialThenLocalOpeningTime() = runBlocking {
        val work = ServiceStub().restore()
        val a = Route(Page.REPAIR, uuid7(), uuid7(), 2)
        val b = Route(Page.REPAIR, uuid7(), uuid7(), 2)
        val c = Route(Page.REPAIR, uuid7(), b.context, 2)
        for ((route, serial, seconds) in
            listOf(Triple(a, "B12", "21"), Triple(b, "B13", "20"), Triple(c, "B13", "22"))) {
            work.store(route.path, job(route, serial, seconds))
            work.saveDraft(route.draft, obj("root_cause" to "Private"))
        }
        val choices = work.draftChoices(zone)
        assertEquals("Grove Bakery\nS/N B12", choices[a.draft]?.detail)
        assertEquals(
            "Grove Bakery\nS/N B13\nOpened 29 Apr 2026, 09:12:20",
            choices[b.draft]?.detail,
        )
        assertEquals(
            "Grove Bakery\nS/N B13\nOpened 29 Apr 2026, 09:12:22",
            choices[c.draft]?.detail,
        )
        assertEquals(c, choices[c.draft]?.route)
        assertEquals(
            "Repair report\nGrove Bakery\nS/N B13\nOpened 29 Apr 2026, 09:12:22",
            choices[c.draft]?.removalContext,
        )
        assertNotEquals(choices[c.draft]?.removalContext, choices[b.draft]?.removalContext)
    }

    @Test
    fun unitChangeAndReassignmentHideBothLabels() = runBlocking {
        val work = ServiceStub().restore()
        val route = Route(Page.REPAIR, uuid7(), uuid7(), 2)
        work.saveDraft(route.draft, obj("root_cause" to "Private"))
        work.store(route.path, job(route, "B12", "12"))
        val replacement = Route(Page.REPAIR, route.id, uuid7(), 3)
        work.store(route.path, job(replacement, "B13", "12").put("version", 3))
        assertEquals("Unit changed", work.draftChoices(zone)[route.draft]?.detail)
        work.store(
            route.path,
            job(replacement, "B13", "12").put("version", 4).put("assigned_to", "other"),
        )
        assertEquals("Check job", work.draftChoices(zone)[route.draft]?.detail)
        assertEquals(
            "Repair report\nCheck job",
            work.draftChoices(zone)[route.draft]?.removalContext,
        )
    }

    @Test
    fun editLabelsUseMatchingJobAndLatestReportOnly() = runBlocking {
        val work = ServiceStub().restore()
        val route = Route(Page.EDIT, uuid7(), uuid7(), 2)
        val source = Route(Page.REPAIR, uuid7(), route.context, 2)
        val closed = job(source, "B12", "13").put("status", "closed").put("fix_record_id", route.id)
        val report =
            obj(
                "id" to route.id,
                "job_id" to source.id,
                "asset_id" to route.context,
                "confirmed_by" to "tech",
                "version" to 2,
            )
        work.saveDraft(
            route.draft,
            obj("_editContext" to source.id + "||tech", "root_cause" to "Private"),
        )
        work.store(source.path, closed)
        assertEquals("Check report", work.draftChoices(zone)[route.draft]?.detail)
        work.store(route.path, report)
        assertEquals("Grove Bakery\nUnsent edits", work.draftChoices(zone)[route.draft]?.detail)
        work.store(route.path, report.adding(obj("version" to 3)))
        val option = requireNotNull(work.draftChoices(zone)[route.draft])
        assertEquals("Grove Bakery\nReport changed", option.detail)
        assertEquals(route, option.route)
        work.store(source.path, closed.adding(obj("assigned_to" to "other", "version" to 3)))
        assertEquals("Check report", work.draftChoices(zone)[route.draft]?.detail)
    }

    @Test
    fun malformedEntriesCannotNavigateOrHideValidWork() = runBlocking {
        val work = ServiceStub().restore()
        val bad =
            listOf(
                Route(Page.VISIT, "../help", uuid7()).draft,
                Route(Page.READING, uuid7(), uuid7(), 0).draft,
                "DAY|||0",
                "unknown",
            )
        for (key in bad) work.saveDraft(key, obj("reading" to "11", "unit" to "V"))
        val form = Route(Page.NEW)
        work.saveDraft(
            form.draft,
            obj("fault" to "Private", "site" to "New location", "address" to "Private"),
        )
        val choices = work.draftChoices(zone)
        for (key in bad) {
            assertNotNull(choices[key])
            assertNull(choices[key]?.route)
        }
        assertEquals("New location", choices[form.draft]?.detail)
        assertEquals(form, choices[form.draft]?.route)
    }

    @Test
    fun labelsRequireTheSameCompanyAndAnActiveAssignment() = runBlocking {
        val route = Route(Page.REPAIR, uuid7(), uuid7(), 2)
        val saved = job(route, "B12", "13")
        val changes =
            listOf(
                obj("tenant_id" to "other"),
                obj("pending_creation" to uuid7(), "assigned_to" to "other"),
                obj("asset" to saved.obj("asset").adding(obj("tenant_id" to "other"))),
                obj("session" to obj("id" to uuid7(), "job_id" to route.id, "tenant_id" to "other")),
                obj("assignee" to obj("id" to "tech", "active" to false)),
                obj("assignee" to obj("id" to "tech", "active" to true, "tenant_id" to "other")),
            )
        for (change in changes) {
            val work = ServiceStub().restore()
            work.store(route.path, saved.adding(change))
            work.saveDraft(route.draft, obj("notes" to "Private"))
            assertEquals(
                "Repair report\nCheck job",
                work.draftChoices(zone)[route.draft]?.removalContext,
            )
        }
    }

    @Test
    fun pendingJobStillShowsItsSiteAfterRestart() {
        val service = ServiceStub()
        val work = service.restore()
        val route = Route(Page.IDENTIFY, uuid7(), "", 1)
        work.queueNewJob(mapOf("site" to "North", "address" to "Private road"), route.id)
        val restored = service.restore()
        assertEquals("North", restored.draftChoices(zone)[route.draft]?.detail)
        assertTrue(service.restore("other").draftChoices(zone).isEmpty())
    }

    @Test
    fun identicalReviewsAreDistinctWithoutExposingPrivateWork() = runBlocking {
        val service = ServiceStub()
        val work = service.restore()
        val a = Route(Page.PLAN, uuid7(), uuid7(), 2)
        val b = a.copy(version = 10)
        work.store("/jobs/${a.id}", job(a, "B12", "13").put("version", 10))
        work.saveDraft(b.draft, obj("summary" to "New private note"))
        work.saveDraft(a.draft, obj("summary" to "Old private note"))
        assertEquals(listOf(a.draft, b.draft), orderedDraftKeys(work.drafts))
        val choices = work.draftChoices(zone)
        assertEquals(
            "Follow-up\nGrove Bakery\nS/N B12\nDraft 1 of 2",
            choices[a.draft]?.removalContext,
        )
        assertEquals(
            "Follow-up\nGrove Bakery\nS/N B12\nDraft 2 of 2",
            choices[b.draft]?.removalContext,
        )
        assertEquals(choices, service.restore().draftChoices(zone))
        work.discardDraft(requireNotNull(work.draftRemoval(a.draft)))
        assertEquals("Grove Bakery", work.draftChoices(zone)[b.draft]?.detail)
        assertEquals("New private note", work.drafts.obj(b.draft).str("summary"))
    }

    @Test
    fun unavailableAndDamagedCopiesHaveSeparateDiscardLabels() = runBlocking {
        val work = ServiceStub().restore()
        val a = Route(Page.EDIT, uuid7(), uuid7(), 2)
        val b = Route(Page.EDIT, uuid7(), uuid7(), 2)
        val keys = listOf(a.draft, b.draft, "broken one", "broken two")
        for (key in keys) work.saveDraft(key, obj("notes" to "Private"))
        val choices = work.draftChoices(zone)
        assertEquals(keys.size, choices.values.map { it.removalContext }.toSet().size)
        assertTrue(choices.values.none { "Private" in it.removalContext })
        assertNull(choices["broken one"]?.route)
        assertEquals(a, choices[a.draft]?.route)
    }
}

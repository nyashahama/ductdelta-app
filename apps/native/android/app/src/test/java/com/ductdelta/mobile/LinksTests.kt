package com.ductdelta.mobile

import java.io.IOException
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Test

class LinksTests {
    private val id = "019010ab-1234-7000-8555-abcdef012345"
    private val job = "019010cd-1234-7000-8555-abcdef012345"
    private val visit = obj("id" to id, "job_id" to job, "status" to "active")
    private val order =
        obj(
            "id" to job,
            "version" to 1,
            "status" to "in_progress",
            "assigned_to" to "tech",
            "asset_id" to uuid7(),
            "session" to visit,
        )

    @Test
    fun readRoutesAndRoles() = runBlocking {
        val service = ServiceStub()
        val work = service.restore()
        service.request = { _, _ -> error("Unexpected request") }
        val routes =
            mapOf(
                "" to Route(Page.DAY),
                "library" to Route(Page.LIBRARY),
                "me" to Route(Page.PROFILE),
                "profile/about" to Route(Page.ACCOUNT),
                "profile/devices" to Route(Page.DEVICES),
                "profile/drafts" to Route(Page.DRAFTS),
                "history" to Route(Page.HISTORY),
                "find-job" to Route(Page.FIND),
                "sync" to Route(Page.SYNC),
                "sync/attention" to Route(Page.SYNC),
                "asset/$id" to Route(Page.UNIT, id),
                "fix/$id" to Route(Page.REPORT, id),
                "page/$id" to Route(Page.DOCUMENT, id),
                "asset/$id?view=history" to Route(Page.UNIT, id, "history"),
                "/fix/${id.uppercase()}?view=transcript" to Route(Page.REPORT, id, "transcript"),
                "fix/$id?view=edit" to Route(Page.REPORT, id, "edit"),
                "/job/${id.uppercase()}" to Route(Page.JOB, id),
            )
        for ((path, expected) in routes) assertEquals(
            path,
            expected,
            work.resolveLink("ductdelta://$path"),
        )
        assertEquals(
            Route(Page.JOB, id),
            work.resolveLink("ductdelta-preview://job/$id", "ductdelta-preview"),
        )
        assertNull(work.resolveLink("ductdelta://job/$id", "ductdelta-preview"))
        for (role in listOf("tech", "lead", "admin")) {
            val user = service.restore(role = role)
            assertEquals(
                if (role == "tech") null else Route(Page.INBOX),
                user.resolveLink("ductdelta://help"),
            )
            assertEquals(
                if (role == "tech") null else Route(Page.REPLY, id),
                user.resolveLink("ductdelta://help/$id"),
            )
        }
    }

    @Test
    fun rejectsUntrustedLinksBeforeAnyRequest() = runBlocking {
        val service = ServiceStub()
        val work = service.restore()
        service.request = { _, _ -> error("Unexpected request") }
        for (link in
            listOf(
                "https://job/$id",
                "//job/$id",
                "ductdelta:/job/$id",
                "ductdelta:////job/$id",
                "ductdelta://job@host/$id",
                "ductdelta://job:80/$id",
                "ductdelta://job//$id",
                "ductdelta://job/1-2-3-4-5",
                "ductdelta://job/00000000-0000-0000-0000-000000000000",
                "ductdelta://job/$id\n",
                "ductdelta://job/$id?action=cancel",
                "ductdelta://history#x",
                "ductdelta://job/new",
                "ductdelta://profile/sign-out",
                "ductdelta://job/$id/start",
                "ductdelta://job/$id/follow-up?save=true",
                "ductdelta://job/$id/follow-up/close",
                "ductdelta://job/$id/identify",
                "ductdelta://job/$id/close",
                "ductdelta://fix/$id?view=edit&action=save",
                "ductdelta://fix/$id?view=history",
                "ductdelta://fix/$id?view=%65dit",
                "ductdelta://fix/$id/edit",
                "ductdelta://fix/$id?view=edit#save",
                "ductdelta-preview://fix/$id?view=edit",
                "ductdelta://fix/$id?view=transcript&view=edit",
                "ductdelta://fix/$id?view=%74ranscript",
                "ductdelta://asset/$id?view=transcript",
                "ductdelta://asset/$id?view=history#x",
                "ductdelta://asset/$id?view=history&action=save",
                "ductdelta://manual/$id?view=history",
                "ductdelta-preview://job/$job/follow-up",
                "ductdelta-preview://fix/$id?view=transcript",
                "ductdelta://session/$id/close",
                "ductdelta://session/$id%2Fhelp",
                "ductdelta://session/$id/../help",
                "ductdelta://session/$id?job=$job",
            )) {
            assertNull(link, work.resolveLink(link))
        }
        val loggedOut = Workspace(service.origin, service, service.storage)
        assertNull(loggedOut.resolveLink("ductdelta://session/$id"))
        assertNull(loggedOut.resolveLink("ductdelta://fix/$id?view=edit"))
        service.storage.save(
            "credentials",
            work.profile.adding(obj("retired_version" to BuildConfig.VERSION_NAME)),
        )
        work.restore()
        assertNull(work.resolveLink("ductdelta://me"))
        assertNull(work.resolveLink("ductdelta://fix/$id?view=edit"))
    }

    @Test
    fun editLinkRequiresTheSameLiveAuthorizedRevisionAndNoPendingWork() = runBlocking {
        val service = ServiceStub()
        val work = service.restore()
        val unit = uuid7()
        val parent = Route(Page.REPORT, id)
        val editor = Route(Page.EDIT, id, unit, 3)
        val report =
            obj(
                "id" to id,
                "job_id" to job,
                "asset_id" to unit,
                "version" to 3,
                "confirmed_by" to "tech",
                "editable_until" to "2099-01-01T00:00:00Z",
            )
        service.request = { path, body ->
            assertEquals(parent.path, path)
            assertNull(body)
            report
        }
        assertEquals(
            Route(Page.REPORT, id, "edit"),
            work.resolveLink("ductdelta:///fix/${id.uppercase()}?view=edit"),
        )
        val source = work.get(parent.path)
        assertNull(work.editLinkIssue(source, parent))
        assertNull(work.editLinkIssue(source, editor, source))
        for (update in
            listOf(
                obj("reviewed_by" to "lead"),
                obj("editable_until" to "2000-01-01T00:00:00Z"),
                obj("confirmed_by" to "other"),
                obj("saved" to true),
                obj("refused" to true),
                obj("version" to 4),
                obj("tenant_id" to "other"),
                obj("job_id" to uuid7()),
                obj("session_id" to uuid7()),
                obj("asset_id" to uuid7()),
            )) {
            assertNotNull(work.editLinkIssue(source.adding(update), editor, source))
        }
        val pending = editChange(source, obj("action" to "Unsent"))
        work.enqueue(listOf(pending))
        assertNotNull(work.editLinkIssue(source, parent))
        assertEquals(listOf(pending.id), work.queue.map { it.id })
        service.request = { _, _ -> throw ServiceError(403, "Removed") }
        val failure = runCatching { work.get(parent.path) }.exceptionOrNull()
        assertEquals(403, (failure as? ServiceError)?.status)
        assertEquals(0, work.cached(parent.path).length())
    }

    @Test
    fun followUpUsesAssignedJobAndCurrentQueue() = runBlocking {
        val service = ServiceStub()
        val work = service.restore()
        val link = "ductdelta:///job/$job/follow-up"
        service.request = { path, body ->
            assertEquals("/jobs/$job", path)
            assertNull(body)
            order
        }
        val plan = work.resolveLink(link)
        assertEquals(Route(Page.PLAN, job, order.str("asset_id"), 1), plan)
        service.request = { _, _ -> throw IOException() }
        assertEquals(plan, work.resolveLink(link))
        for (item in
            listOf(
                change(job, "/jobs/$job", obj("asset_id" to uuid7()), "PATCH", 1),
                change(id, "/sessions/$id/close", obj()),
            )) {
            work.enqueue(listOf(item))
            assertEquals(Route(Page.JOB, job), work.resolveLink(link))
            assertEquals(listOf(item.id), work.queue.map { it.id })
            work.discard(item.str("resource_id"))
        }
        for (update in
            listOf(
                obj("assigned_to" to "other"),
                obj("status" to "closed"),
                obj("asset_id" to "../me"),
            )) {
            val other = ServiceStub()
            val lead = other.restore(role = "lead")
            other.request = { _, _ -> order.adding(update) }
            assertEquals(Route(Page.JOB, job), lead.resolveLink(link))
        }
        service.request = { _, _ -> throw ServiceError(403, "Removed") }
        val failure = runCatching { work.resolveLink(link) }.exceptionOrNull()
        assertEquals(403, (failure as? ServiceError)?.status)
    }

    @Test
    fun detailsRequireAuthorizedMatchingRecords() {
        val report = uuid7()
        val destination = Route(Page.REPORT, report, "transcript")
        val fix = obj("id" to report, "session_id" to id, "job_id" to job)
        assertEquals(Route(Page.LOG, id, job), destination.linkDetail(fix, visit))
        assertNull(destination.linkDetail(fix, obj()))
        assertNull(destination.linkDetail(fix, visit.adding(obj("job_id" to uuid7()))))
        assertNull(destination.linkDetail(fix, visit.adding(obj("id" to uuid7()))))
        assertNull(destination.linkDetail(fix.adding(obj("id" to uuid7())), visit))
        val history = Route(Page.UNIT, id, "history")
        assertEquals(history, history.linkDetail(obj("id" to id), obj()))
        assertNull(history.linkDetail(obj("id" to job), obj()))
    }

    @Test
    fun visitResolvesThroughCurrentJobAndOfflineQueue() = runBlocking {
        val service = ServiceStub()
        val work = service.restore()
        val link = "ductdelta://session/$id"
        val paths = mutableListOf<String>()
        service.request = { path, body ->
            assertNull(body)
            paths.add(path)
            if (path == "/sessions/$id") visit else order
        }
        assertEquals(Route(Page.VISIT, id, job), work.resolveLink(link))
        assertEquals(listOf("/sessions/$id", "/jobs/$job"), paths)
        service.request = { _, _ -> throw IOException() }
        assertEquals(Route(Page.HELP, id), work.resolveLink("$link/help"))
        for (action in listOf("close", "abandon")) {
            val item = change(id, "/sessions/$id/$action", obj())
            work.enqueue(listOf(item))
            assertEquals(Route(Page.JOB, job), work.resolveLink(link))
            assertEquals(listOf(item.id), work.queue.map { it.id })
            work.discard(id)
        }
        // The same technician ID in another company cannot reuse the offline visit.
        service.storage.save(
            "credentials",
            work.profile.adding(obj("tenant" to obj("id" to "other"))),
        )
        work.restore()
        val failure = runCatching { work.resolveLink(link) }.exceptionOrNull()
        assertTrue(failure is IOException && failure !is ServiceError)
    }

    @Test
    fun reassignmentReplacementAndInvalidParentCannotOpenVisit() = runBlocking {
        for (update in
            listOf(
                obj("assigned_to" to "another"),
                obj("session" to visit.adding(obj("id" to uuid7()))),
                obj("status" to "closed"),
            )) {
            val service = ServiceStub()
            val work = service.restore()
            service.request = { path, _ ->
                if (path == "/sessions/$id") visit else order.adding(update)
            }
            assertEquals(Route(Page.JOB, job), work.resolveLink("ductdelta://session/$id/help"))
        }
        val service = ServiceStub()
        val work = service.restore()
        service.request = { path, _ ->
            assertEquals("/sessions/$id", path)
            visit.adding(obj("job_id" to "../me"))
        }
        assertNull(work.resolveLink("ductdelta://session/$id"))
    }

    @Test
    fun manualUsesOnlyTheAuthorizedUnitModel() = runBlocking {
        val service = ServiceStub()
        val work = service.restore()
        val model = uuid7()
        service.request = { path, _ ->
            assertEquals("/assets/$id", path)
            obj("id" to id, "equipment_model_id" to model, "has_manuals" to true)
        }
        assertEquals(Route(Page.LIBRARY, id, model), work.resolveLink("ductdelta://manual/$id"))
        service.request = { _, _ -> throw ServiceError(403, "Access removed") }
        val failure = runCatching { work.resolveLink("ductdelta://manual/$id") }.exceptionOrNull()
        assertEquals(403, (failure as? ServiceError)?.status)
    }
}

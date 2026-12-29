package com.ductdelta.mobile

import java.net.URL
import org.json.JSONArray
import org.junit.Assert.*

internal suspend fun reopenJob(tech: Workspace, asset: String) {
    val origin = tech.origin
    val dispatch = Workspace(origin, API(origin, true), MemoryStore())
    val email = "dispatch@example.test"
    dispatch.authenticate(email)
    dispatch.authenticate(email, URL("$origin/__e2e/code?email=dispatch%40example.test").readText())

    val job = uuid7()
    val path = "/jobs/$job"
    val owner = tech.profile.obj("user").id
    dispatch.request(
        "/jobs",
        "POST",
        obj(
            "id" to job,
            "assigned_to" to owner,
            "asset_id" to asset,
            "reported_fault" to "Weak airflow",
        ),
    )
    val initial = tech.get(path)
    assertTrue(assignedWork(initial, owner))
    fun close(visit: Record, id: String, cause: String, action: String): Record {
        val fix =
            obj(
                "id" to id,
                "root_cause" to cause,
                "action" to action,
                "accepted_brain_conclusion" to false,
                "service_result" to "restored",
                "notes" to "Verification: Airflow restored",
                "parts_used" to JSONArray(),
                "refrigerant" to JSONArray(),
                "fault_codes" to JSONArray(),
            )
        return change(
            job,
            "$path/close",
            obj(
                "fix_record" to fix,
                "expected_asset_id" to visit.str("asset_id"),
                "expected_fix_count" to visit.strings("fix_record_ids").size,
            ),
        )
    }
    val first = uuid7()
    val report = "/fix-records/$first"
    val accepted = close(initial, first, "Dirty filter", "Replaced filter")
    val stale = close(initial, uuid7(), "Blocked inlet", "Cleared inlet")
    // The server commits the first repair before the phone records its receipt.
    tech.enqueue(listOf(accepted))
    val applied =
        tech.request("/sync", "POST", obj("mutations" to JSONArray().put(wireMutation(accepted))))
    assertEquals(first, applied.rows("results").single().obj("body").id)
    val closed = dispatch.get(path)
    assertEquals("closed", closed.str("status"))
    val original = tech.get(report)
    assertTrue(original.flag("current_for_job"))

    val reason = obj("reason" to "Weak airflow returned", "reopen_kind" to "same_fault")
    val version = closed.int("version")
    val key = uuid7()
    try {
        tech.request("$path/reopen", "POST", reason, uuid7(), version)
        fail("A technician reopened a closed job")
    } catch (issue: ServiceError) {
        assertEquals(403, issue.status)
    }
    val reopened = dispatch.request("$path/reopen", "POST", reason, key, version)
    val replay = dispatch.request("$path/reopen", "POST", reason, key, version)
    assertEquals(version + 1, reopened.int("version"))
    assertEquals(reopened.int("version"), replay.int("version"))
    // A return visit keeps the original assignment once a repair exists.
    dispatch.enqueue(
        listOf(
            change(
                job,
                path,
                obj("assigned_to" to dispatch.profile.obj("user").id),
                "PATCH",
                reopened.int("version"),
            )
        )
    )
    dispatch.sync()
    assertEquals(409, dispatch.queue.single().int("status"))
    val current = tech.get(dayPath).rows("items").single { it.id == job }
    assertTrue(assignedWork(current, owner))
    assertEquals("in_progress", current.str("status"))
    assertEquals(asset, current.str("asset_id"))
    assertEquals(listOf(first), current.strings("fix_record_ids"))
    // Day knows the job reopened before the report endpoint is read again.
    val old = requireNotNull(tech.handoffSource(original, Route(Page.REPORT, first, job), ReportHandoff(original)))
    assertNull(ReportHandoff(old).text(customer = true, offline = false))
    assertNotNull(ReportHandoff(old).text(customer = false, offline = true))

    // The exact replay clears the outbox without closing the return visit locally.
    tech.sync()
    assertTrue(tech.queue.isEmpty())
    assertEquals("in_progress", tech.cached(path).str("status"))
    val filter = tech.jobLookup("", "me", 0, history = true)
    assertFalse(tech.lookupJobs(filter) {}.rows("items").any { it.id == job })
    val previous = tech.get(report)
    assertEquals(false, previous.opt("current_for_job"))
    assertEquals("callback", previous.str("outcome"))
    assertEquals("lead", previous.str("outcome_source"))

    tech.enqueue(listOf(stale))
    tech.sync()
    val refused = tech.queue.single()
    assertEquals(stale.id, refused.id)
    assertEquals(409, refused.int("status"))
    val review = requireNotNull(conflictReview(refused))
    assertTrue(review.text.contains("Cleared inlet"))
    assertFalse(review.text.contains("Replaced filter"))
    val comparison = requireNotNull(tech.repairComparison(refused))
    assertEquals("Replaced filter", comparison.action)
    assertEquals("Dirty filter", comparison.cause)
    assertEquals(previous.str("confirmed_at"), comparison.confirmed)
    assertTrue(comparison.reopened)
    assertFalse(jobView(current, tech.queue).flag("pending"))
    assertFalse(review.canRecover)
    tech.retry(refused.id)
    assertEquals(stale.id, tech.queue.single().id)
    assertTrue(sendable(tech.queue).isEmpty())
    val unchanged = tech.get(path, false)
    assertEquals(reopened.int("version"), unchanged.int("version"))
    assertEquals(listOf(first), unchanged.strings("fix_record_ids"))
    tech.discardReport(refused.id, tech.epoch)

    val second = uuid7()
    tech.enqueue(listOf(close(unchanged, second, "Sticking damper", "Replaced damper")))
    tech.sync()
    assertTrue(
        tech.queue.firstOrNull()?.str("error") ?: "Missing return visit receipt",
        tech.queue.isEmpty(),
    )
    val history = tech.lookupJobs(filter) {}.rows("items").single { it.id == job }
    assertEquals(second, history.str("fix_record_id"))
    assertEquals(listOf(second, first), history.strings("fix_record_ids"))
    assertEquals(Route(Page.REPORT, second, job), tech.historyTarget(history, saved = false))
    val latest = tech.get("/fix-records/$second")
    assertEquals(Route(Page.REPORT, second, job), tech.historyTarget(history, saved = true))
    assertTrue(latest.flag("current_for_job"))
    assertEquals(job, latest.str("job_id"))
    val earlier = tech.get(report)
    assertEquals(false, earlier.opt("current_for_job"))
    assertEquals("Replaced filter", earlier.str("action"))
}

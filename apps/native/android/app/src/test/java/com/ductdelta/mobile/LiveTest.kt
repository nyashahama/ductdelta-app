package com.ductdelta.mobile

import java.net.URL
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test

private class Disconnected : Transport {
    override suspend fun send(
        path: String,
        method: String,
        token: String,
        body: Record?,
        key: String,
        version: Int,
    ): Record = throw java.io.IOException()

    override suspend fun download(address: String, token: String): ByteArray =
        throw java.io.IOException()

    override suspend fun upload(bytes: ByteArray, slot: Record): Unit = error("Offline")

    override suspend fun follow(
        id: String,
        after: Int,
        token: String,
        progress: suspend (String) -> Unit,
    ): Unit = error("Offline")
}

// Exercise the same queue and retry deadline as the foreground timer.
// A busy API may throttle two phones with the same technician account.
internal suspend fun Workspace.syncFieldChanges() {
    for (attempt in 0..2) {
        val pending = queue.map { it.id }
        try {
            sync(interrupt = attempt == 0)
            return
        } catch (issue: ServiceError) {
            if (attempt >= 2 || issue.status != 429 || issue.retryAfter != 1) throw issue
            assertEquals(pending, queue.map { it.id })
            assertFalse(replayDue)
            for (check in 0 until 50) {
                if (replayDue) break
                delay(100)
            }
            if (!replayDue) throw issue
            assertEquals(0, retryIn())
        }
    }
}

class LiveTest {

    @Test
    fun fieldDay() {
        val origin = System.getenv("FIELD_FIXTURE").orEmpty()
        assumeTrue(
            "Requires the disposable field-day API",
            allowedOrigin(origin, true) && origin.startsWith("http://127.0.0.1:"),
        )
        runBlocking {
            val api = liveTransport(origin)
            val storage = MemoryStore()
            val field = Workspace(origin, api, storage)
            val email = "alex@example.test"
            field.authenticate(email)
            val code = URL("$origin/__e2e/code?email=alex%40example.test").readText()
            field.authenticate(email, code)
            field.refreshAccount()
            assertTrue(field.signedIn)
            if (System.getenv("FIELD_SCENARIO") == "devices") {
                // Exercise real bearer sessions and verify both phones after removal.
                val peer = Workspace(origin, api, MemoryStore())
                peer.authenticate(email)
                peer.authenticate(
                    email,
                    URL("$origin/__e2e/code?email=alex%40example.test").readText(),
                )
                val other =
                    requireNotNull(deviceRows(peer.get("/auth/sessions", save = false))).first()
                assertEquals("Android phone", other.name)
                val devices = field.get("/auth/sessions", save = false)
                val selection = requireNotNull(field.deviceReview(devices, other.id))
                val remaining = field.revokeDevice(selection, devices)
                assertEquals(listOf(selection.current), deviceRows(remaining)?.map { it.id })
                val denied =
                    runCatching { peer.refreshAccount() }.exceptionOrNull() as? ServiceError
                assertEquals(401, denied?.status)
                assertFalse(peer.signedIn)
                field.refreshAccount()
                assertTrue(field.signedIn)
                return@runBlocking
            }
            val day = field.get(dayPath)
            val unit = day.rows("items").first { it.str("asset_id").isNotEmpty() }
            val job = field.get("/jobs/${unit.id}")
            assertEquals(unit.id, job.id)
            val asset = field.get("/assets/${job.str("asset_id")}")
            val timing = System.getenv("FIELD_SCENARIO")
            if (timing == "safety") {
                val offline = Workspace(origin, Disconnected(), storage)
                stopOffline(field, asset.id, offline) { Workspace(origin, api, storage) }
                return@runBlocking
            }
            if (timing == "queue" || timing == "drain") {
                val offline = Workspace(origin, Disconnected(), storage)
                offlineNotes(field, asset.id, offline, loseReply = timing == "queue") {
                    Workspace(origin, api, storage)
                }
                return@runBlocking
            }
            if (System.getenv("FIELD_SCENARIO") == "help") {
                handoff(field, asset.id)
                return@runBlocking
            }
            if (System.getenv("FIELD_SCENARIO") == "report") {
                manualReport(field, asset.id)
                return@runBlocking
            }
            if (System.getenv("FIELD_SCENARIO") == "reopen") {
                reopenJob(field, asset.id)
                return@runBlocking
            }
            val unitManual = requireNotNull(manualUnit(asset))
            field.manuals.fetch(unitManual, field)
            val saved = field.manuals.state
            assertTrue(saved.complete(unitManual.model))
            assertEquals(
                "E7",
                saved.index.matches(unitManual.model, "E7", "fault_table").first().str("code"),
            )
            val page = saved.index.pages(unitManual.model).first()
            val copy = Workspace(origin, Disconnected(), storage).apply { restore() }
            val detail = copy.manuals.page(page.id, copy)
            assertEquals(page.id, detail.id)
            assertTrue(detail.strings("warnings").first().contains("Disconnect"))
            assertTrue(copy.manuals.image(page.id, "", copy).isNotEmpty())
            assertTrue(copy.manuals.state.recent(unitManual.model))
            assertFalse(
                storage.records.values.any { it.decodeToString().contains("X-Amz-Signature") }
            )
            val jobID = uuid7()
            field.saveDraft("new", obj("reported_fault" to "Synthetic test"))
            val create =
                change(jobID, "/jobs", obj("id" to jobID, "reported_fault" to "Synthetic test"))
            field.enqueue(listOf(create), "new")
            // Apply the write but lose the response before the client clears the queue.
            field.request("/sync", "POST", obj("mutations" to JSONArray().put(create)))
            val restored = Workspace(origin, api, storage)
            restored.restore()
            assertEquals(0, restored.drafts.length())
            assertEquals(1, restored.queue.size)
            restored.syncFieldChanges()
            assertTrue(restored.queue.isEmpty())
            assertEquals(1, restored.get(dayPath).rows("items").count { it.id == jobID })
            val created = restored.get("/jobs/$jobID")
            suspend fun submit(row: Record) {
                restored.enqueue(listOf(row))
                restored.syncFieldChanges()
                assertTrue(
                    restored.queue.firstOrNull()?.str("error") ?: "pending",
                    restored.queue.isEmpty(),
                )
            }
            submit(change(jobID, "/jobs/$jobID/cancel", obj(), version = created.int("version")))
            assertEquals("cancelled", restored.get("/jobs/$jobID").str("status"))
            val offlineJob = uuid7()
            val offlineSite = uuid7()
            val offlineUnit = uuid7()
            val work =
                listOf(
                    change(
                        offlineJob,
                        "/jobs",
                        obj("id" to offlineJob, "reported_fault" to "Dripping water"),
                    ),
                    change(
                        offlineJob,
                        "/sites",
                        obj("id" to offlineSite, "name" to "Test gym", "address" to "200 Sample Rd"),
                    ),
                    change(
                        offlineJob,
                        "/assets",
                        obj(
                            "id" to offlineUnit,
                            "site_id" to offlineSite,
                            "manufacturer_text" to "Test",
                            "model_text" to "EX-10",
                            "serial" to "EX123",
                        ),
                    ),
                    change(
                        offlineJob,
                        "/jobs/$offlineJob",
                        obj("asset_id" to offlineUnit),
                        "PATCH",
                        1,
                    ),
                )
            restored.enqueue(work)
            val order = jobView(obj("id" to offlineJob), restored.queue)
            val target = requireNotNull(restored.firstUnitRepairRoute(order))
            assertEquals(offlineUnit, target.context)
            val shown =
                order.adding(
                    obj(
                        "version" to target.version,
                        "assigned_to" to restored.profile.obj("user").id,
                    )
                )
            assertEquals(0, restored.closeEvidence(target, shown).visit.length())
            val localFix =
                obj(
                    "id" to uuid7(),
                    "root_cause" to "Blocked drain",
                    "action" to "Cleaned drain",
                    "service_result" to "restored",
                    "notes" to "Verification: Water drains freely",
                    "accepted_brain_conclusion" to false,
                    "fault_codes" to JSONArray(),
                    "parts_used" to JSONArray(),
                    "refrigerant" to JSONArray(),
                )
            val jobClose =
                change(
                    offlineJob,
                    "/jobs/$offlineJob/close",
                    obj(
                        "fix_record" to localFix,
                        "expected_asset_id" to offlineUnit,
                        "expected_fix_count" to 0,
                    ),
                )
            restored.enqueue(listOf(jobClose))
            assertNull(restored.firstUnitRepairRoute(order))
            restored.syncFieldChanges()
            assertTrue(
                restored.queue.firstOrNull()?.str("error") ?: "pending",
                restored.queue.isEmpty(),
            )
            assertEquals(offlineUnit, restored.cached("/jobs/$offlineJob").obj("asset").id)
            val linked = restored.get("/jobs/$offlineJob")
            assertEquals(offlineUnit, linked.str("asset_id"))
            assertEquals("closed", linked.str("status"))
            assertEquals(listOf(localFix.id), linked.strings("fix_record_ids"))
            val searchCopy = Workspace(origin, Disconnected(), storage).apply { restore() }
            for (client in listOf(restored, searchCopy)) {
                val sites =
                    client.directoryPage(
                        query("/sites", "q" to "200 Sample Rd", "limit" to "50"),
                        obj(),
                    )
                assertEquals(listOf(offlineSite), sites.rows("items").map { it.id })
                val units =
                    client.directoryPage(
                        query("/assets", "q" to "Test EX-10", "limit" to "50"),
                        obj(),
                    )
                assertEquals(listOf(offlineUnit), units.rows("items").map { it.id })
                for (term in
                    listOf(
                        "EX123",
                        "test EX-10",
                        "200 sample rd",
                        "test gym",
                        "Dripping water",
                        "EX404",
                    )) {
                    val key = client.jobLookup(term, "me", 0)
                    val page = client.lookupJobs(key, pause = 0) {}
                    assertEquals(client === searchCopy, page.flag("saved"))
                    assertEquals(
                        term,
                        if (term == "EX404") emptyList() else listOf(offlineJob),
                        client.lookupRows(key, page).map { it.id },
                    )
                }
            }
            val diagnosis = uuid7()
            val visit = uuid7()
            val symptom = "Outdoor fan will not start. No cooling."
            submit(
                change(
                    diagnosis,
                    "/jobs",
                    obj("id" to diagnosis, "asset_id" to asset.id, "reported_fault" to symptom),
                )
            )
            val body =
                diagnosisRequest(diagnosis, asset.id, symptom, emptyList(), obj()).put("id", visit)
            assertEquals(visit, restored.beginDiagnosis(body))
            assertEquals(visit, restored.cached("/jobs/$diagnosis").obj("session").id)
            val path = "/sessions/$visit"
            suspend fun card(kind: String): Record {
                repeat(30) {
                    val step = currentCard(restored.get(path))
                    if (step != null) {
                        assertEquals(kind, step.str("kind"))
                        return step
                    }
                    // Poll below the API budget of two reads per second per user.
                    delay(600)
                }
                error("Missing verified $kind")
            }
            val first = card("test")
            val otherPhone = Workspace(origin, api, MemoryStore())
            otherPhone.authenticate(email)
            val peerCode = URL("$origin/__e2e/code?email=alex%40example.test").readText()
            otherPhone.authenticate(email, peerCode)
            val meter = Route(Page.READING, visit, diagnosis, first.int("seq"))
            val peerJob = otherPhone.get("/jobs/$diagnosis")
            otherPhone.get(path)
            otherPhone.saveDraft(meter.draft, obj("reading" to "3.", "unit" to "uF"))
            assertEquals(
                meter,
                otherPhone.draftChoices(java.time.ZoneId.of("UTC"))[meter.draft]?.route,
            )
            // Both phones save against the same check before either sees the other's reply.
            val offline =
                event(
                    visit,
                    "reading",
                    obj(
                        "for_card_seq" to first.int("seq"),
                        "quantity" to obj("unit" to "uF", "value" to 3),
                        "confirmed_out_of_range" to false,
                    ),
                )
            otherPhone.enqueue(listOf(offline), meter.draft)
            assertFalse(otherPhone.drafts.has(meter.draft))
            submit(
                event(
                    visit,
                    "reading",
                    obj(
                        "for_card_seq" to first.int("seq"),
                        "quantity" to obj("unit" to "uF", "value" to 3.5),
                        "confirmed_out_of_range" to false,
                    ),
                )
            )
            val ask = card("ask")
            otherPhone.syncFieldChanges()
            assertEquals(409, otherPhone.queue.single().int("status"))
            val recorded = otherPhone.get(path)
            val refusal = requireNotNull(otherPhone.refusedEvent(otherPhone.queue.single()))
            otherPhone.discardRefusedEvent(refusal)
            val review = requireNotNull(otherPhone.earlierReading(meter, peerJob, recorded))
            assertEquals("3.", review.value)
            assertEquals("3.5", review.recorded)
            assertEquals("uF", review.recordedUnit)
            otherPhone.discardEarlierReading(review, meter, peerJob, recorded)
            assertTrue(otherPhone.queue.isEmpty())
            assertEquals(0, otherPhone.drafts.length())
            otherPhone.signOut()
            submit(
                event(
                    visit,
                    "answer",
                    obj("for_card_seq" to ask.int("seq"), "choice" to "Spins freely"),
                )
            )
            val proposal = card("conclude")
            submit(
                change(
                    visit,
                    "$path/conclusion",
                    obj(
                        "event_id" to uuid7(),
                        "card_seq" to proposal.int("seq"),
                        "decision" to "accept",
                    ),
                )
            )
            val decision = restored.get(path)
            assertNull(currentCard(decision))
            assertEquals(proposal.obj("conclusion").str("cause"), acceptedCause(decision))
            val units = json(java.io.File("../../shared/units.json").readText())
            val specs = units.keys().asSequence().associateWith { UnitSpec(units.obj(it)) }
            val evidence = requireNotNull(repairReading(decision, specs))
            assertEquals(3.5, evidence.before, 0.0)
            val repairLine = evidence.line(4.9)
            val fixID = uuid7()
            val fix =
                obj(
                    "id" to fixID,
                    "root_cause" to proposal.obj("conclusion").str("cause"),
                    "accepted_brain_conclusion" to true,
                    "action" to "Replaced capacitor",
                    "notes" to "$repairLine\nVerification: Fan restarted and cooling restored",
                    "service_result" to "restored",
                    "parts_used" to
                        JSONArray().put(obj("part_number" to "CAP-4505", "quantity" to 1)),
                    "fault_codes" to JSONArray(),
                    "refrigerant" to JSONArray(),
                )
            val guidedClose = change(visit, "$path/close", obj("fix_record" to fix))
            submit(guidedClose)
            val report = restored.get("/fix-records/$fixID")
            assertEquals(diagnosis, report.str("job_id"))
            assertTrue(deliveredReport(Route(Page.REPORT, fixID), report, listOf(guidedClose), waiting = false))
            val direct = restored.get("/fix-records/${localFix.id}")
            assertTrue(deliveredReport(Route(Page.REPORT, localFix.id), direct, listOf(jobClose), waiting = false))
            assertEquals("restored", report.str("service_result"))
            val source = restored.get(path)
            val reopened = requireNotNull(repairReading(source, specs))
            assertEquals(4.9, reopened.read(report.str("notes")))
            assertTrue(customerReport(report, reopened).contains("working"))
            // Keep the extra library reads after the last write. GET can retry
            // the field-day server's burst limit, but a sync POST cannot.
            checkManuals(restored, copy, unitManual.model, first, proposal)
            assertTrue(restored.signOut())
            assertFalse(restored.signedIn)
            assertNull(storage.read("credentials"))
            assertFalse(storage.records.keys.any { it.contains("\nlibrary\n") })
            // The original client still has the revoked session and a loaded shelf.
            try {
                field.manuals.page(page.id, field)
                fail("A revoked session opened a manual page")
            } catch (error: ServiceError) {
                assertEquals(401, error.status)
            }
            assertFalse(field.signedIn)
            assertTrue(field.manuals.state.index.byID.isEmpty())
        }
    }

    private suspend fun checkManuals(
        live: Workspace,
        offline: Workspace,
        model: String,
        test: Record,
        proposal: Record,
    ) {
        val index = offline.manuals.state.index
        suspend fun search(term: String, kind: String, scope: String): Record {
            val path =
                query("/library/search", "q" to term, "equipment_model_id" to scope, "kind" to kind)
            val result = live.get(path)
            assertEquals(scope, result.str("equipment_model_id"))
            assertTrue(result.rows("hits").all { kind.isEmpty() || it.str("kind") == kind })
            return result
        }

        // Exact identifiers must lead to the same source after an offline restart.
        for ((term, kind, number) in
            listOf(
                Triple("e7", "fault_table", 3),
                Triple("7", "fault_table", 3),
                Triple("003-420", "parts", 6),
                Triple("CAP-4505", "parts", 6),
            )) {
            val isPart = kind == "parts"
            val result = search(term, kind, model)
            val row = result.rows(if (isPart) "parts" else "fault_codes").first()
            val saved = index.matches(model, term, kind).first()
            assertEquals(term.uppercase(), row.str(if (isPart) "part_number" else "code"))
            assertEquals("AR-48 Service Manual", row.str("document_title"))
            assertEquals(number, row.int("page_number"))
            assertEquals(number, saved.int("page_number"))
            for (key in
                listOf(
                    "id",
                    "document_id",
                    "document_title",
                    "page_id",
                    if (isPart) "part_number" else "code",
                    if (isPart) "description" else "meaning",
                )) {
                assertTrue(key, row.str(key).isNotEmpty())
                assertEquals(key, row.str(key), saved.str(key))
            }
            if (!isPart) {
                assertTrue(row.strings("probable_causes").isNotEmpty())
                assertEquals(row.strings("probable_causes"), saved.strings("probable_causes"))
            }
            val page = requireNotNull(index.exact(model, row.str("document_id"), number))
            assertEquals(row.str("page_id"), page.id)
            assertTrue(page.str("text").contains(term.uppercase()))
        }
        val extended = search("E7.2", "fault_table", model)
        assertTrue(extended.rows("fault_codes").isEmpty())
        val other = uuid7()
        val miss = search("E7 CAP-4505", "", other)
        for (key in listOf("hits", "fault_codes", "parts")) assertTrue(
            key,
            miss.rows(key).isEmpty(),
        )
        assertTrue(index.matches(other, "E7", "").isEmpty())

        // The same part appears in the parts list and the test procedure.
        // A procedure filter must open the safety instructions cited by both cards.
        val result = search("CAP-4505", "procedure", model)
        assertTrue(result.rows("parts").isEmpty())
        val hit = result.rows("hits").first { it.int("number") == 4 }
        val source = live.manuals.page(hit.str("page_id"), live)
        assertFalse(source.flag("saved"))
        assertEquals(hit.str("document_id"), source.str("document_id"))
        assertEquals(4, source.int("number"))
        val saved = index.matches(model, "CAP-4505", "procedure").first()
        assertEquals(source.id, saved.id)
        val page = offline.manuals.page(saved.id, offline)
        assertTrue(page.flag("saved"))
        assertTrue(page.str("image_url").isEmpty())
        assertEquals(source.str("text"), page.str("text"))
        assertEquals(source.strings("warnings"), page.strings("warnings"))
        assertTrue(
            page
                .strings("warnings")
                .contains("Discharge the capacitor before touching its terminals.")
        )
        for (card in listOf(test, proposal)) {
            val citation = card.rows("citations").first { it.str("source") == "page" }
            assertEquals(page.id, citation.id)
            assertTrue(citation.flag("verified"))
            assertTrue(page.str("text").contains(citation.str("claim")))
        }
    }
}

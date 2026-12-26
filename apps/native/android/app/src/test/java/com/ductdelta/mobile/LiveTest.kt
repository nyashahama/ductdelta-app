package com.ductdelta.mobile

import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test
import java.net.URL

private class Disconnected:Transport {
    override suspend fun send(path:String,method:String,token:String,body:Record?,key:String,version:Int):Record = throw java.io.IOException()
    override suspend fun download(address:String,token:String):ByteArray = throw java.io.IOException()
    override suspend fun upload(bytes:ByteArray,slot:Record):Unit = error("Offline")
    override suspend fun follow(id:String,after:Int,token:String,progress:suspend (String)->Unit):Unit = error("Offline")
}

class LiveTest {

    @Test fun fieldDay() {
        val origin = System.getenv("FIELD_FIXTURE").orEmpty()
        assumeTrue("Requires the disposable field-day API", allowedOrigin(origin,true) && origin.startsWith("http://127.0.0.1:"))
        runBlocking {
            val api = liveTransport(origin)
            val storage = MemoryStore()
            val field = Workspace(origin,api,storage)
            val email = "alex@example.test"
            field.authenticate(email)
            val code = URL("$origin/__e2e/code?email=alex%40example.test").readText()
            field.authenticate(email,code)
            field.refreshAccount()
            assertTrue(field.signedIn)
            val day = field.get(dayPath)
            val unit = day.rows("items").first { it.str("asset_id").isNotEmpty() }
            val job = field.get("/jobs/${unit.id}")
            assertEquals(unit.id,job.id)
            val asset = field.get("/assets/${job.str("asset_id")}")
            if (System.getenv("FIELD_SCENARIO") == "help") {
                handoff(field,asset.id)
                return@runBlocking
            }
            if (System.getenv("FIELD_SCENARIO") == "report") {
                manualReport(field,asset.id)
                return@runBlocking
            }
            if (System.getenv("FIELD_SCENARIO") == "reopen") {
                reopenJob(field,asset.id)
                return@runBlocking
            }
            val unitManual = requireNotNull(manualUnit(asset))
            field.manuals.fetch(unitManual,field)
            val saved = field.manuals.state
            assertTrue(saved.complete(unitManual.model))
            assertEquals("E7",saved.index.matches(unitManual.model,"E7","fault_table").first().str("code"))
            val page = saved.index.pages(unitManual.model).first()
            val copy = Workspace(origin,Disconnected(),storage).apply { restore() }
            val detail = copy.manuals.page(page.id,copy)
            assertEquals(page.id,detail.id)
            assertTrue(detail.strings("warnings").first().contains("Disconnect"))
            assertTrue(copy.manuals.image(page.id,"",copy).isNotEmpty())
            assertTrue(copy.manuals.state.recent(unitManual.model))
            assertFalse(storage.records.values.any { it.decodeToString().contains("X-Amz-Signature") })
            val jobID = uuid7()
            field.saveDraft("new",obj("reported_fault" to "Synthetic test"))
            val create = change(jobID,"/jobs",obj("id" to jobID,"reported_fault" to "Synthetic test"))
            field.enqueue(listOf(create),"new")
            // Apply the write but lose the response before the client clears the queue.
            field.request("/sync","POST",obj("mutations" to JSONArray().put(create)))
            val restored = Workspace(origin,api,storage)
            restored.restore()
            assertEquals(0,restored.drafts.length())
            assertEquals(1,restored.queue.size)
            restored.sync()
            assertTrue(restored.queue.isEmpty())
            assertEquals(1,restored.get(dayPath).rows("items").count { it.id == jobID })
            val created = restored.get("/jobs/$jobID")
            suspend fun submit(row: Record) {
                restored.enqueue(listOf(row))
                restored.sync()
                assertTrue(restored.queue.firstOrNull()?.str("error") ?: "pending",restored.queue.isEmpty())
            }
            submit(change(jobID,"/jobs/$jobID/cancel",obj(),version = created.int("version")))
            assertEquals("cancelled",restored.get("/jobs/$jobID").str("status"))
            val offlineJob = uuid7()
            val offlineSite = uuid7()
            val offlineUnit = uuid7()
            val work = listOf(
                change(offlineJob,"/jobs",obj("id" to offlineJob,"reported_fault" to "Dripping water")),
                change(offlineJob,"/sites",obj("id" to offlineSite,"name" to "Test gym","address" to "200 Sample Rd")),
                change(offlineJob,"/assets",obj("id" to offlineUnit,"site_id" to offlineSite,"manufacturer_text" to "Test","model_text" to "EX-10","serial" to "EX123")),
                change(offlineJob,"/jobs/$offlineJob",obj("asset_id" to offlineUnit),"PATCH",1))
            restored.enqueue(work)
            assertEquals(offlineUnit,jobView(obj("id" to offlineJob),restored.queue).str("asset_id"))
            restored.sync()
            assertTrue(restored.queue.firstOrNull()?.str("error") ?: "pending",restored.queue.isEmpty())
            assertEquals(offlineUnit,restored.cached("/jobs/$offlineJob").obj("asset").id)
            assertEquals(offlineUnit,restored.get("/jobs/$offlineJob").str("asset_id"))
            val diagnosis = uuid7()
            val visit = uuid7()
            val symptom = "Outdoor fan will not start. No cooling."
            submit(change(diagnosis,"/jobs",obj("id" to diagnosis,"asset_id" to asset.id,"reported_fault" to symptom)))
            val body = diagnosisRequest(diagnosis,asset.id,symptom,emptyList(),obj()).put("id",visit)
            assertEquals(visit,restored.beginDiagnosis(body))
            assertEquals(visit,restored.cached("/jobs/$diagnosis").obj("session").id)
            val path = "/sessions/$visit"
            suspend fun card(kind: String): Record {
                repeat(30) {
                    val step = currentCard(restored.get(path))
                    if (step != null) {
                        assertEquals(kind,step.str("kind"))
                        return step
                    }
                    delay(300)
                }
                error("Missing verified $kind")
            }
            val first = card("test")
            submit(event(visit,"reading",obj("for_card_seq" to first.int("seq"),"quantity" to obj("unit" to "uF","value" to 3.5),
                "confirmed_out_of_range" to false)))
            val ask = card("ask")
            submit(event(visit,"answer",obj("for_card_seq" to ask.int("seq"),"choice" to "Spins freely")))
            val proposal = card("conclude")
            submit(change(visit,"$path/conclusion",obj("event_id" to uuid7(),"card_seq" to proposal.int("seq"),"decision" to "accept")))
            val decision = restored.get(path)
            assertNull(currentCard(decision))
            assertEquals(proposal.obj("conclusion").str("cause"), acceptedCause(decision))
            val units = json(java.io.File("../../shared/units.json").readText())
            val specs = units.keys().asSequence().associateWith { UnitSpec(units.obj(it)) }
            val evidence = requireNotNull(repairReading(decision,specs))
            assertEquals(3.5,evidence.before,0.0)
            val repairLine = evidence.line(4.9)
            val fixID = uuid7()
            val fix = obj("id" to fixID,"root_cause" to proposal.obj("conclusion").str("cause"),
                "accepted_brain_conclusion" to true,"action" to "Replaced capacitor","notes" to "$repairLine\nVerification: Fan restarted and cooling restored",
                "service_result" to "restored","parts_used" to JSONArray().put(obj("part_number" to "CAP-4505","quantity" to 1)),
                "fault_codes" to JSONArray(),"refrigerant" to JSONArray())
            submit(change(visit,"$path/close",obj("fix_record" to fix)))
            val report = restored.get("/fix-records/$fixID")
            assertEquals(diagnosis,report.str("job_id"))
            assertEquals("restored",report.str("service_result"))
            val source = restored.get(path)
            val reopened = requireNotNull(repairReading(source,specs))
            assertEquals(4.9,reopened.read(report.str("notes")))
            assertTrue(customerReport(report,reopened).contains("working"))
            assertTrue(restored.signOut())
            assertFalse(restored.signedIn)
            assertNull(storage.read("credentials"))
        }
    }
}

import XCTest

@testable import FieldKit

#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

final class TestStorage: Storage {
    var records: [String: Data] = [:]
    func read(_ key: String) -> Data? { records[key] }
    func write(_ key: String, _ data: Data?) { records[key] = data }
    func clear(_ scope: String) { records = records.filter { !$0.key.hasPrefix(scope + "\n") && $0.key != scope } }
}

private struct Disconnected: Transport {
    func send(_ path: String, method: String, token: String, body: Record?, key: String, version: Int) async throws
        -> Record
    {
        throw URLError(.notConnectedToInternet)
    }
    func download(_ address: String, token: String) async throws -> Data { throw URLError(.notConnectedToInternet) }
    func upload(_ data: Data, slot: Record) async throws { XCTFail() }
    func follow(_ id: String, after: Int, token: String, progress: @escaping @MainActor (String) -> Void)
        async throws
    { XCTFail() }
}

// Exercise the same queue and retry deadline as the foreground timer.
// A busy API may throttle two phones with the same technician account.
extension Workspace {
    func syncFieldChanges() async throws {
        for attempt in 0...2 {
            let pending = queue.map(\.id)
            do {
                try await sync(interrupt: attempt == 0)
                return
            } catch let issue as ServiceError {
                guard attempt < 2, issue.status == 429, issue.retryAfter == 1 else { throw issue }
                XCTAssertEqual(queue.map(\.id), pending)
                XCTAssertFalse(replayDue)
                for _ in 0..<50 {
                    if replayDue { break }
                    try await Task.sleep(for: .milliseconds(100))
                }
                guard replayDue else { throw issue }
                XCTAssertEqual(retryIn(), 0)
            }
        }
    }
}

final class LiveTests: XCTestCase {
    // Only the isolated, loopback field-day harness provides this test inbox.
    @MainActor
    func testFieldDay() async throws {
        guard let origin = ProcessInfo.processInfo.environment["FIELD_FIXTURE"],
            allowedOrigin(origin, debug: true), origin.hasPrefix("http://127.0.0.1:")
        else {
            throw XCTSkip("Requires the disposable field-day API")
        }
        let api = API(origin: origin, debug: true)
        let storage = TestStorage()
        let field = Workspace(origin: origin, api: api, storage: storage)
        let email = "alex@example.test"
        try await field.authenticate(email)
        let inbox = try XCTUnwrap(URL(string: origin + "/__e2e/code?email=alex%40example.test"))
        let (code, _) = try await URLSession.shared.data(from: inbox)
        try await field.authenticate(email, code: String(decoding: code, as: UTF8.self))
        try await field.refreshAccount()
        XCTAssertTrue(field.signedIn)
        if ProcessInfo.processInfo.environment["FIELD_SCENARIO"] == "devices" {
            // Sign in a second phone against the real auth service, revoke it from
            // the first phone, then verify that both sessions have the expected access.
            let peer = Workspace(origin: origin, api: api, storage: TestStorage())
            try await peer.authenticate(email)
            let (secondCode, _) = try await URLSession.shared.data(from: inbox)
            try await peer.authenticate(email, code: String(decoding: secondCode, as: UTF8.self))
            let peerList = try await peer.get("/auth/sessions", save: false)
            let other = try XCTUnwrap(deviceRows(peerList)?.first)
            XCTAssertEqual(other.name, "iPhone")
            let devices = try await field.get("/auth/sessions", save: false)
            let selection = try XCTUnwrap(field.deviceReview(devices, other.id))
            let remaining = try await field.revokeDevice(selection, devices)
            XCTAssertEqual(deviceRows(remaining)?.map(\.id), [selection.current])
            do {
                try await peer.refreshAccount()
                XCTFail("The revoked phone still has access")
            } catch let issue as ServiceError { XCTAssertEqual(issue.status, 401) }
            XCTAssertFalse(peer.signedIn)
            try await field.refreshAccount()
            XCTAssertTrue(field.signedIn)
            return
        }
        let day = try await field.get(dayPath)
        let unit = try XCTUnwrap(day.rows("items").first { !$0.str("asset_id").isEmpty })
        let job = try await field.get("/jobs/" + unit.id)
        XCTAssertEqual(job.id, unit.id)
        let asset = try await field.get("/assets/" + job.str("asset_id"))
        let timing = ProcessInfo.processInfo.environment["FIELD_SCENARIO"]
        if timing == "safety" {
            let offline = Workspace(origin: origin, api: Disconnected(), storage: storage)
            try await stopOffline(field, asset.id, offline) {
                Workspace(origin: origin, api: api, storage: storage)
            }
            return
        }
        if timing == "queue" || timing == "drain" {
            let offline = Workspace(origin: origin, api: Disconnected(), storage: storage)
            try await offlineNotes(field, asset.id, offline, loseReply: timing == "queue") {
                Workspace(origin: origin, api: api, storage: storage)
            }
            return
        }
        if ProcessInfo.processInfo.environment["FIELD_SCENARIO"] == "help" {
            try await handoff(field, asset.id)
            return
        }
        if ProcessInfo.processInfo.environment["FIELD_SCENARIO"] == "report" {
            try await manualReport(field, asset.id)
            return
        }
        if ProcessInfo.processInfo.environment["FIELD_SCENARIO"] == "reopen" {
            try await reopenJob(field, asset.id)
            return
        }
        let unitManual = try XCTUnwrap(ManualUnit(asset))
        try await field.manuals.fetch(unitManual, field)
        let saved = field.manuals.state
        XCTAssertTrue(saved.complete(unitManual.model))
        XCTAssertEqual(saved.index.matches(unitManual.model, "E7", "fault_table").first?.str("code"), "E7")
        let page = try XCTUnwrap(saved.index.pages(unitManual.model).first)
        let copy = Workspace(origin: origin, api: Disconnected(), storage: storage)
        try copy.restore()
        let detail = try await copy.manuals.page(page.id, copy)
        XCTAssertEqual(detail.id, page.id)
        XCTAssertTrue(detail.strings("warnings").first?.contains("Disconnect") == true)
        let image = try await copy.manuals.image(page.id, "", copy)
        XCTAssertFalse(image.isEmpty)
        XCTAssertTrue(copy.manuals.state.recent(unitManual.model))
        XCTAssertFalse(
            storage.records.contains { String(decoding: $0.value, as: UTF8.self).contains("X-Amz-Signature") })
        let jobID = uuid7()
        try field.saveDraft("new", fields: ["reported_fault": "Synthetic test"])
        try field.enqueue(
            [change(jobID, "/jobs", ["id": jobID, "reported_fault": "Synthetic test"])], draft: "new")
        // Lose a committed response and restore the original mutation from disk.
        try await field.request("/sync", method: "POST", body: ["mutations": field.queue])
        let restored = Workspace(origin: origin, api: api, storage: storage)
        try restored.restore()
        XCTAssertTrue(restored.drafts.isEmpty)
        XCTAssertEqual(restored.queue.count, 1)
        try await restored.syncFieldChanges()
        XCTAssertTrue(restored.queue.isEmpty, restored.queue.first?.str("error") ?? "pending")
        let replayed = try await restored.get(dayPath)
        XCTAssertEqual(replayed.rows("items").filter { $0.id == jobID }.count, 1)
        let created = try await restored.get("/jobs/" + jobID)
        try restored.enqueue([change(jobID, "/jobs/" + jobID + "/cancel", [:], version: created.int("version"))])
        try await restored.syncFieldChanges()
        XCTAssertTrue(restored.queue.isEmpty)
        let cancelled = try await restored.get("/jobs/" + jobID)
        XCTAssertEqual(cancelled.str("status"), "cancelled")
        let offlineJob = uuid7()
        let offlineSite = uuid7()
        let offlineUnit = uuid7()
        try restored.enqueue([
            change(offlineJob, "/jobs", ["id": offlineJob, "reported_fault": "Dripping water"]),
            change(offlineJob, "/sites", ["id": offlineSite, "name": "Test gym", "address": "200 Sample Rd"]),
            change(
                offlineJob, "/assets",
                [
                    "id": offlineUnit, "site_id": offlineSite, "manufacturer_text": "Test", "model_text": "EX-10",
                    "serial": "EX123",
                ]),
            change(offlineJob, "/jobs/" + offlineJob, ["asset_id": offlineUnit], method: "PATCH", version: 1),
        ])
        let order = jobView(["id": offlineJob], restored.queue)
        let target = try XCTUnwrap(restored.firstUnitRepairRoute(order))
        XCTAssertEqual(target.context, offlineUnit)
        let shown = order.adding(["version": target.version, "assigned_to": restored.profile.obj("user").id])
        XCTAssertTrue(try restored.closeEvidence(target, shown).visit.isEmpty)
        let localFix: Record = [
            "id": uuid7(), "root_cause": "Blocked drain", "action": "Cleaned drain",
            "service_result": "restored", "notes": "Verification: Water drains freely",
            "accepted_brain_conclusion": false,
            "fault_codes": [], "parts_used": [], "refrigerant": [],
        ]
        let jobClose = change(
            offlineJob, "/jobs/" + offlineJob + "/close",
            ["fix_record": localFix, "expected_asset_id": offlineUnit, "expected_fix_count": 0])
        try restored.enqueue([jobClose])
        XCTAssertNil(restored.firstUnitRepairRoute(order))
        try await restored.syncFieldChanges()
        XCTAssertTrue(restored.queue.isEmpty, restored.queue.first?.str("error") ?? "pending")
        XCTAssertEqual(try restored.cached("/jobs/" + offlineJob).obj("asset").id, offlineUnit)
        let linked = try await restored.get("/jobs/" + offlineJob)
        XCTAssertEqual(linked.str("asset_id"), offlineUnit)
        XCTAssertEqual(linked.str("status"), "closed")
        XCTAssertEqual(linked.strings("fix_record_ids"), [localFix.id])
        let searchCopy = Workspace(origin: origin, api: Disconnected(), storage: storage)
        try searchCopy.restore()
        for client in [restored, searchCopy] {
            let sites = try await client.directoryPage(
                query("/sites", [("q", "200 Sample Rd"), ("limit", "50")]), previous: [:])
            XCTAssertEqual(sites.rows("items").map(\.id), [offlineSite])
            let units = try await client.directoryPage(
                query("/assets", [("q", "Test EX-10"), ("limit", "50")]), previous: [:])
            XCTAssertEqual(units.rows("items").map(\.id), [offlineUnit])
            for term in ["EX123", "test EX-10", "200 sample rd", "test gym", "Dripping water", "EX404"] {
                let key = client.jobLookup(term, "me", 0)
                let page = try await client.lookupJobs(key, pause: 0) { _ in }
                XCTAssertEqual(page.flag("saved"), client === searchCopy)
                XCTAssertEqual(client.lookupRows(key, page).map(\.id), term == "EX404" ? [] : [offlineJob], term)
            }
        }
        let diagnosis = uuid7()
        let visitID = uuid7()
        let symptom = "Outdoor fan will not start. No cooling."
        try restored.enqueue([
            change(diagnosis, "/jobs", ["id": diagnosis, "asset_id": asset.id, "reported_fault": symptom])
        ])
        try await restored.syncFieldChanges()
        XCTAssertTrue(restored.queue.isEmpty)
        let body = diagnosisRequest(diagnosis, asset.id, symptom, [], [:]).adding(["id": visitID])
        let started = try await restored.beginDiagnosis(body)
        XCTAssertEqual(started, visitID)
        XCTAssertEqual(try restored.cached("/jobs/" + diagnosis).obj("session").id, visitID)
        let visitPath = "/sessions/" + visitID
        func card(_ kind: String) async throws -> Record {
            for _ in 0..<20 {
                let visit = try await restored.get(visitPath)
                if let next = currentCard(visit) {
                    XCTAssertEqual(next.str("kind"), kind)
                    return next
                }
                // Poll below the API budget of two reads per second per user.
                try await Task.sleep(for: .milliseconds(600))
            }
            throw ServiceError("Missing verified " + kind)
        }
        let first = try await card("test")
        let otherPhone = Workspace(origin: origin, api: api, storage: TestStorage())
        try await otherPhone.authenticate(email)
        let (peerCode, _) = try await URLSession.shared.data(from: inbox)
        try await otherPhone.authenticate(email, code: String(decoding: peerCode, as: UTF8.self))
        let meter = Route(.reading, visitID, diagnosis, first.int("seq"))
        let peerJob = try await otherPhone.get("/jobs/" + diagnosis)
        _ = try await otherPhone.get(visitPath)
        try otherPhone.saveDraft(meter.draft, fields: ["reading": "3.", "unit": "uF"])
        XCTAssertEqual(otherPhone.draftChoices(.gmt)[meter.draft]?.route, meter)
        // Both phones save against the same check before either sees the other's reply.
        let offline = event(
            visitID, "reading",
            [
                "for_card_seq": first.int("seq"),
                "quantity": ["unit": "uF", "value": 3] as Record, "confirmed_out_of_range": false,
            ])
        try otherPhone.enqueue([offline], draft: meter.draft)
        XCTAssertNil(otherPhone.drafts[meter.draft])
        let reading = event(
            visitID, "reading",
            [
                "for_card_seq": first.int("seq"),
                "quantity": ["unit": "uF", "value": 3.5] as Record, "confirmed_out_of_range": false,
            ])
        try restored.enqueue([reading])
        try await restored.syncFieldChanges()
        XCTAssertTrue(restored.queue.isEmpty, restored.queue.first?.str("error") ?? "Pending reading")
        let ask = try await card("ask")
        try await otherPhone.syncFieldChanges()
        XCTAssertEqual(otherPhone.queue.first?.int("status"), 409)
        let recorded = try await otherPhone.get(visitPath)
        let refusal = try XCTUnwrap(otherPhone.queue.first.flatMap(otherPhone.refusedEvent))
        try otherPhone.discardRefusedEvent(refusal)
        let review = try XCTUnwrap(otherPhone.earlierReading(meter, peerJob, recorded))
        XCTAssertEqual(review.value, "3.")
        XCTAssertEqual(review.recorded, "3.5")
        XCTAssertEqual(review.recordedUnit, "uF")
        try otherPhone.discardEarlierReading(review, meter, peerJob, recorded)
        XCTAssertTrue(otherPhone.queue.isEmpty)
        XCTAssertTrue(otherPhone.drafts.isEmpty)
        _ = try await otherPhone.signOut()
        try restored.enqueue([event(visitID, "answer", ["for_card_seq": ask.int("seq"), "choice": "Spins freely"])])
        try await restored.syncFieldChanges()
        XCTAssertTrue(restored.queue.isEmpty)
        let proposal = try await card("conclude")
        try restored.enqueue([
            change(
                visitID, visitPath + "/conclusion",
                ["event_id": uuid7(), "card_seq": proposal.int("seq"), "decision": "accept"])
        ])
        try await restored.syncFieldChanges()
        XCTAssertTrue(restored.queue.isEmpty)
        let updated = try await restored.get(visitPath)
        XCTAssertNil(currentCard(updated))
        XCTAssertEqual(acceptedCause(updated), proposal.obj("conclusion").str("cause"))
        let specPath = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent(
            "../../../shared/units.json")
        let specs = try JSONDecoder().decode([String: UnitSpec].self, from: Data(contentsOf: specPath))
        let evidence = try XCTUnwrap(repairReading(updated, specs))
        XCTAssertEqual(evidence.before, 3.5)
        let repairLine = evidence.line(4.9)
        let fixID = uuid7()
        let fix: Record = [
            "id": fixID, "root_cause": proposal.obj("conclusion").str("cause"),
            "accepted_brain_conclusion": true, "action": "Replaced capacitor",
            "notes": repairLine + "\nVerification: Fan restarted and cooling restored",
            "service_result": "restored", "parts_used": [["part_number": "CAP-4505", "quantity": 1] as Record],
            "fault_codes": [String](), "refrigerant": [Record](),
        ]
        let guidedClose = change(visitID, visitPath + "/close", ["fix_record": fix])
        try restored.enqueue([guidedClose])
        try await restored.syncFieldChanges()
        XCTAssertTrue(restored.queue.isEmpty, restored.queue.first?.str("error") ?? "Pending report")
        let report = try await restored.get("/fix-records/" + fixID)
        XCTAssertEqual(report.str("job_id"), diagnosis)
        XCTAssertTrue(deliveredReport(Route(.report, fixID), report, [guidedClose], waiting: false))
        let direct = try await restored.get("/fix-records/" + localFix.id)
        XCTAssertTrue(deliveredReport(Route(.report, localFix.id), direct, [jobClose], waiting: false))
        XCTAssertEqual(report.str("service_result"), "restored")
        let source = try await restored.get(visitPath)
        let reopened = try XCTUnwrap(repairReading(source, specs))
        XCTAssertEqual(reopened.read(report.str("notes")), 4.9)
        XCTAssertTrue(customerReport(report, reopened).contains("working"))
        // Keep the extra library reads after the last write. GET can retry
        // the field-day server's burst limit, but a sync POST cannot.
        try await checkManuals(restored, offline: copy, model: unitManual.model, test: first, proposal: proposal)
        let revoked = try await restored.signOut()
        XCTAssertTrue(revoked)
        XCTAssertFalse(restored.signedIn)
        XCTAssertNil(storage.read("credentials"))
        XCTAssertFalse(storage.records.keys.contains { $0.contains("\nlibrary\n") })
        // The original client still has the revoked session and a loaded shelf.
        do {
            _ = try await field.manuals.page(page.id, field)
            XCTFail("A revoked session opened a manual page")
        } catch let error as ServiceError {
            XCTAssertEqual(error.status, 401)
        }
        XCTAssertFalse(field.signedIn)
        XCTAssertTrue(field.manuals.state.index.byID.isEmpty)
    }

    @MainActor private func checkManuals(
        _ live: Workspace, offline: Workspace, model: String,
        test: Record, proposal: Record
    ) async throws {
        let index = offline.manuals.state.index
        func search(_ term: String, _ kind: String, _ scope: String) async throws -> Record {
            let path = query("/library/search", [("q", term), ("equipment_model_id", scope), ("kind", kind)])
            let result = try await live.get(path)
            XCTAssertEqual(result.str("equipment_model_id"), scope)
            XCTAssertTrue(result.rows("hits").allSatisfy { kind.isEmpty || $0.str("kind") == kind })
            return result
        }

        // Exact identifiers must lead to the same source after an offline restart.
        for (term, kind, number) in [
            ("e7", "fault_table", 3), ("7", "fault_table", 3),
            ("003-420", "parts", 6), ("CAP-4505", "parts", 6),
        ] {
            let isPart = kind == "parts"
            let result = try await search(term, kind, model)
            let row = try XCTUnwrap(result.rows(isPart ? "parts" : "fault_codes").first)
            let saved = try XCTUnwrap(index.matches(model, term, kind).first)
            XCTAssertEqual(row.str(isPart ? "part_number" : "code"), term.uppercased())
            XCTAssertEqual(row.str("document_title"), "AR-48 Service Manual")
            XCTAssertEqual(row.int("page_number"), number)
            XCTAssertEqual(saved.int("page_number"), number)
            for key in [
                "id", "document_id", "document_title", "page_id", isPart ? "part_number" : "code",
                isPart ? "description" : "meaning",
            ] {
                XCTAssertFalse(row.str(key).isEmpty, key)
                XCTAssertEqual(saved.str(key), row.str(key), key)
            }
            if !isPart {
                XCTAssertFalse(row.strings("probable_causes").isEmpty)
                XCTAssertEqual(saved.strings("probable_causes"), row.strings("probable_causes"))
            }
            let page = try XCTUnwrap(index.exact(model, row.str("document_id"), number))
            XCTAssertEqual(page.id, row.str("page_id"))
            XCTAssertTrue(page.str("text").contains(term.uppercased()))
        }
        let extended = try await search("E7.2", "fault_table", model)
        XCTAssertTrue(extended.rows("fault_codes").isEmpty)
        let other = uuid7()
        let miss = try await search("E7 CAP-4505", "", other)
        for key in ["hits", "fault_codes", "parts"] { XCTAssertTrue(miss.rows(key).isEmpty, key) }
        XCTAssertTrue(index.matches(other, "E7", "").isEmpty)

        // The same part appears in the parts list and the test procedure.
        // A procedure filter must open the safety instructions cited by both cards.
        let result = try await search("CAP-4505", "procedure", model)
        XCTAssertTrue(result.rows("parts").isEmpty)
        let hit = try XCTUnwrap(result.rows("hits").first { $0.int("number") == 4 })
        let source = try await live.manuals.page(hit.str("page_id"), live)
        XCTAssertFalse(source.flag("saved"))
        XCTAssertEqual(source.str("document_id"), hit.str("document_id"))
        XCTAssertEqual(source.int("number"), 4)
        let saved = try XCTUnwrap(index.matches(model, "CAP-4505", "procedure").first)
        XCTAssertEqual(saved.id, source.id)
        let page = try await offline.manuals.page(saved.id, offline)
        XCTAssertTrue(page.flag("saved"))
        XCTAssertTrue(page.str("image_url").isEmpty)
        XCTAssertEqual(page.str("text"), source.str("text"))
        XCTAssertEqual(page.strings("warnings"), source.strings("warnings"))
        XCTAssertTrue(page.strings("warnings").contains("Discharge the capacitor before touching its terminals."))
        for card in [test, proposal] {
            let citation = try XCTUnwrap(card.rows("citations").first { $0.str("source") == "page" })
            XCTAssertEqual(citation.id, page.id)
            XCTAssertTrue(citation.flag("verified"))
            XCTAssertTrue(page.str("text").contains(citation.str("claim")))
        }
    }
}

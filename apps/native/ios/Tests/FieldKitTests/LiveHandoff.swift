import XCTest

@testable import FieldKit

#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

extension LiveTests {
    @MainActor func handoff(_ tech: Workspace, _ asset: String) async throws {
        let origin = tech.origin
        let lead = Workspace(origin: origin, api: API(origin: origin, debug: true), storage: TestStorage())
        let email = "dispatch@example.test"
        try await lead.authenticate(email)
        let url = try XCTUnwrap(URL(string: origin + "/__e2e/code?email=dispatch%40example.test"))
        let (code, _) = try await URLSession.shared.data(from: url)
        try await lead.authenticate(email, code: String(decoding: code, as: UTF8.self))
        let recipient = lead.profile.obj("user").id
        let job = uuid7()
        let symptom = "Outdoor fan will not start. No cooling."
        try tech.enqueue([change(job, "/jobs", ["id": job, "asset_id": asset, "reported_fault": symptom])])
        try await tech.sync()
        XCTAssertTrue(tech.queue.isEmpty)
        let path = "/jobs/" + job + "/follow-up"
        let state = try await tech.get(path, save: false)
        let version = state.obj("job").int("version")
        let owner = tech.profile.obj("user").id
        XCTAssertTrue(state.rows("owners").contains { $0.id == owner })
        let date = String(ISO8601DateFormatter().string(from: Date().addingTimeInterval(2 * 86400)).prefix(10))
        let plan: Record = [
            "owner_id": owner, "result": "awaiting_part", "summary": "Part on order", "next_action": "Check stock",
            "update_by": date,
        ]
        let key = uuid7()
        let original = try await tech.get("/jobs/" + job)
        let repair = Route(.repair, job, asset, version)
        let planning = Route(.plan, job, asset, version)
        XCTAssertEqual(original.int("version"), version)
        try tech.saveDraft(
            repair.draft,
            fields: [
                "_evidence": "\nclear\n\n", "action": "Inspected fan", "part0": "FAN", "symptom": "No fan noise",
                "_fixCount": "0",
            ])
        try tech.saveDraft(planning.draft, fields: plan.adding(["_key": key]))
        try await tech.submitPlan(planning, plan, key)
        let saved = try await tech.get("/jobs/" + job)
        XCTAssertEqual(saved.id, job)
        XCTAssertEqual(saved.str("asset_id"), asset)
        XCTAssertGreaterThan(saved.int("version"), version)
        let replayed = try await tech.request(path, method: "POST", body: plan, key: key, version: version)
        XCTAssertEqual(saved.int("version"), replayed.int("version"))
        let latest = try await tech.followUp(job, local: saved)
        let moved = Route(.repair, job, asset, saved.int("version"))
        XCTAssertNil(tech.drafts[repair.draft])
        XCTAssertEqual(tech.drafts.obj(moved.draft).str("action"), "Inspected fan")
        XCTAssertEqual(tech.drafts.obj(moved.draft).str("part0"), "FAN")
        XCTAssertEqual(latest.obj("pending").str("job_id"), job)
        XCTAssertEqual(latest.obj("pending").str("summary"), plan.str("summary"))
        let visit = try await tech.beginDiagnosis(diagnosisRequest(job, asset, symptom, [], [:]))
        let current = try await tech.get(moved.path)
        let visitLog = try await tech.get("/sessions/" + visit)
        let earlier = try XCTUnwrap(tech.earlierRepair(moved))
        XCTAssertTrue(earlier.canMove)
        XCTAssertTrue(earlier.text.contains("No fan noise"))
        let report = try tech.adoptEarlierRepair(earlier)
        XCTAssertEqual(report.version, current.int("version"))
        let fields = try XCTUnwrap(tech.drafts[report.draft] as? [String: String])
        XCTAssertEqual(fields["action"], "Inspected fan")
        XCTAssertEqual(fields["part0"], "FAN")
        XCTAssertEqual(fields["symptom"], "No fan noise")
        XCTAssertEqual(reportSymptom(current, visitLog, fields).reference, symptom)
        XCTAssertNil(fields["accepted"])
        XCTAssertNil(fields["result"])
        XCTAssertTrue(tech.queue.isEmpty)
        // The plan response has no diagnosis. A queued end on its visit must
        // still prevent a stale form from changing the office commitment.
        let activePlan = try await tech.followUp(job, local: current)
        let editing = try XCTUnwrap(tech.planRoute(activePlan.obj("job"), job))
        let edited = plan.adding(["summary": "Call the customer first"])
        let retry = uuid7()
        try tech.saveDraft(editing.draft, fields: edited.adding(["_key": retry]))
        try tech.enqueue([change(visit, "/sessions/" + visit + "/abandon", ["reason": "wrong_asset"])])
        do {
            try await tech.submitPlan(editing, edited, retry)
            XCTFail("Saved a customer follow-up while ending the visit")
        } catch let error as ServiceError {
            XCTAssertEqual(error.message, PlanStrings.checkJob)
        }
        let unchanged = try await tech.get(path, save: false)
        XCTAssertEqual(unchanged.obj("pending").str("summary"), plan.str("summary"))
        XCTAssertEqual(unchanged.obj("job").int("version"), editing.version)
        XCTAssertEqual(tech.drafts.obj(editing.draft).str("_key"), retry)
        XCTAssertEqual(tech.drafts[report.draft] as? [String: String], fields)
        try tech.discard(visit)
        try tech.saveDraft(editing.draft, fields: nil)

        let help = "/sessions/" + visit + "/help"
        let directory = try await tech.get(help, save: false)
        XCTAssertTrue(directory.flag("active"))
        XCTAssertTrue(directory.rows("recipients").contains { $0.id == recipient })
        let id = uuid7()
        let question: Record = ["id": id, "recipient_id": recipient, "question": "Which check should I confirm?"]
        let sent = try await tech.request(help, method: "POST", body: question)
        XCTAssertEqual(sent.str("status"), "sent")
        XCTAssertTrue(sentQuestion(sent, id, visit, owner, recipient, question.str("question")))
        let again = try await tech.request(help, method: "POST", body: question)
        XCTAssertEqual(again.id, id)
        let inbox = try await lead.get("/help", save: false)
        XCTAssertEqual(inbox.rows("items").filter { $0.id == id }.count, 1)
        let request = try await lead.get("/help/" + id, save: false)
        XCTAssertEqual(request.str("session_id"), visit)
        let evidence = try await lead.get("/sessions/" + visit, save: false)
        XCTAssertEqual(evidence.str("job_id"), job)
        let respond = "/help/" + id + "/respond"
        let ack = try await lead.request(respond, method: "POST", body: ["action": "acknowledge"])
        XCTAssertEqual(ack.str("status"), "acknowledged")
        XCTAssertTrue(sameQuestion(ack, request))
        let message = "Confirm the equipment number first."
        let reply = try await lead.request(respond, method: "POST", body: ["action": "reply", "reply": message])
        XCTAssertEqual(reply.str("status"), "answered")
        XCTAssertTrue(sameQuestion(reply, request))
        XCTAssertTrue(sentReply(reply, id, recipient, message))
        let history = try await tech.get(help)
        XCTAssertEqual(history.rows("requests").first?.str("reply"), message)
        XCTAssertTrue(try tech.cached(help).rows("recipients").isEmpty)
        XCTAssertTrue(try lead.cached("/help").isEmpty)
        let newID = uuid7()
        let next = question.adding(["id": newID])
        let open = try await tech.request(help, method: "POST", body: next)
        let cancelled = try await tech.request(help + "/" + newID + "/cancel", method: "POST", body: [:])
        XCTAssertEqual(cancelled.str("status"), "cancelled")
        XCTAssertTrue(sameQuestion(cancelled, open))
        let retried = try await tech.request(help, method: "POST", body: next)
        XCTAssertEqual(retried.str("status"), "cancelled")
        XCTAssertTrue(sentQuestion(retried, newID, visit, owner, recipient, next.str("question")))

        // A lost reply must leave the reviewable evidence on this phone.
        let route = Route(.visit, visit, job)
        let peer = Workspace(origin: origin, api: API(origin: origin, debug: true), storage: TestStorage())
        try await peer.authenticate("alex@example.test")
        let peerInbox = try XCTUnwrap(URL(string: origin + "/__e2e/code?email=alex%40example.test"))
        let (peerCode, _) = try await URLSession.shared.data(from: peerInbox)
        try await peer.authenticate("alex@example.test", code: String(decoding: peerCode, as: UTF8.self))
        let other = ["end": "wrong_asset", "endNote": "This label says roof unit."]
        let otherJob = try await peer.get(moved.path)
        let otherLog = try await peer.get(route.path)
        let otherTarget = try XCTUnwrap(visitTools(route, otherJob, otherLog, owner, peer.queue, peer.epoch))
        try peer.saveDraft(route.draft, fields: other)
        try peer.queueEnd(VisitEnding(otherTarget, other, peer.drafts))

        let contact = ["end": "escalated", "endNote": "Lead confirmed the equipment number."]
        let target = try XCTUnwrap(visitTools(route, current, visitLog, owner, tech.queue, tech.epoch))
        try tech.saveDraft(route.draft, fields: contact)
        let review = VisitEnding(target, contact, tech.drafts)
        XCTAssertTrue(review.detail.contains("report"))
        try tech.queueEnd(review)
        _ = try await tech.request("/sync", method: "POST", body: ["mutations": tech.queue.map(wireMutation)])
        XCTAssertNotNil(tech.drafts[report.draft])
        try await tech.sync()
        XCTAssertTrue(tech.queue.isEmpty)
        XCTAssertNil(tech.drafts[route.draft])
        XCTAssertNil(tech.drafts[report.draft])
        let ended = try tech.cached(route.path)
        XCTAssertEqual(ended.str("status"), "abandoned")
        XCTAssertEqual(ended.obj("equipment_at_start").id, asset)
        let logged = try tech.cached(moved.path)
        XCTAssertEqual(logged.rows("ended_diagnoses").map(\.id), [visit])
        XCTAssertEqual(logged.rows("ended_diagnoses").first?.str("reason"), "escalated")
        try await peer.sync()
        let rejected = try XCTUnwrap(peer.queue.first)
        XCTAssertEqual(rejected.int("status"), 409)
        XCTAssertEqual(conflictReview(rejected)?.text, "Reason\nWrong unit\nNote\nThis label says roof unit.")
        XCTAssertTrue(sendable(peer.queue).isEmpty)
        let removal = try XCTUnwrap(peer.refusedEvent(rejected))
        try peer.discardRefusedEvent(removal)
        XCTAssertTrue(peer.queue.isEmpty)
        let online = try await tech.get(route.path, save: false)
        for copy in [ended, online] {
            let entries = copy.rows("events").filter { $0.str("kind") == "abandoned" }
            XCTAssertEqual(entries.count, 1)
            XCTAssertEqual(entries.first?.obj("payload").str("note"), contact["endNote"])
            XCTAssertEqual(entries.first?.str("actor_user_id"), owner)
        }
    }
}

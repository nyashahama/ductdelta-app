import XCTest

@testable import FieldKit

final class UnitlessPlanTests: XCTestCase {
    private let id = uuid7(), key = uuid7()
    private var route: Route { Route(.plan, id, "", 2) }
    private var job: Record {
        ["id": id, "asset_id": NSNull(), "status": "open", "assigned_to": "tech", "version": 2]
    }
    private let body: Record = [
        "result": "needs_lead", "owner_id": "tech", "summary": "Access needed",
        "next_action": "Arrange entry", "update_by": "2099-01-01",
    ]

    @MainActor func testWorkOrderAndLinkBeforeIdentification() async throws {
        let api = ServiceStub()
        let work = try api.restore()
        let model = FieldModel(workspace: work, specs: [:])
        let pending = body.adding(["job_id": id, "owner_active": true, "overdue": false, "owner_name": "Alex"])
        var current = job
        api.request = { [self] path, _ in path == route.path ? ["job": current, "pending": pending] : current }
        let link = "ductdelta://job/" + id + "/follow-up"
        let destination = try await work.resolveLink(link)
        XCTAssertEqual(destination, route)
        try await model.open(Route(.job, id))
        XCTAssertNotNil(customerPlanText(model.results, id, "", model.companyDay()))
        try await model.open(route)
        XCTAssertFalse(model.record.flag("blocked"))
        XCTAssertNotNil(customerPlanText(model.record, id, "", model.companyDay()))
        let patch = change(id, "/jobs/" + id, ["asset_id": uuid7()], method: "PATCH", version: 2)
        try work.enqueue([patch])
        let queued = try await work.followUp(id)
        XCTAssertTrue(queued.flag("blocked"))
        try work.discard(id)
        for update: Record in [
            ["assigned_to": "other"], ["status": "closed"], ["tenant_id": "other"],
            ["refused": true], ["version": 1], ["asset_id": true], ["asset": ["id": uuid7()]],
        ] {
            current = job.adding(update)
            let denied = try await work.followUp(id, local: job)
            XCTAssertTrue(denied.flag("blocked"), "\(update)")
            XCTAssertNil(customerPlanText(denied, id, "", model.companyDay()))
        }
    }

    @MainActor func testOfflineDraftStaysWithOriginalRevisionAfterIdentification() async throws {
        let api = ServiceStub()
        let work = try api.restore()
        let unit = uuid7()
        try work.store("/jobs/" + id, job)
        try work.saveDraft(route.draft, fields: body.adding(["_key": key]))
        let model = FieldModel(workspace: try api.restore(), specs: [:])
        try await model.open(route)
        XCTAssertTrue(model.record.flag("offline"))
        XCTAssertTrue(model.reviewDraft)
        XCTAssertEqual(model.workspace.planRoute(model.record.obj("job"), id), route)
        for change: Record in [["asset_id": unit], ["version": 3]] {
            let current = job.adding(change)
            api.request = { _, request in
                XCTAssertNil(request)
                return ["job": current]
            }
            try await model.open(route)
            XCTAssertNotEqual(model.workspace.planRoute(model.record.obj("job"), id), route)
            XCTAssertEqual(model.field("_key"), key)
            XCTAssertTrue(model.workspace.queue.isEmpty)
        }
    }

    @MainActor func testOnlyNewerMatchingReceiptClearsTheRetry() async throws {
        let api = ServiceStub()
        let work = try api.restore()
        api.inspect = { [self] method, retry, version in
            XCTAssertEqual(method, "POST")
            XCTAssertEqual(retry, key)
            XCTAssertEqual(version, 2)
        }
        let receipt = job.adding(["version": 3])
        XCTAssertFalse(planReceipt(receipt, id, uuid7(), 2))
        for response in [
            job, receipt.adding(["asset_id": uuid7()]), receipt.adding(["id": uuid7()]),
            receipt.filter { $0.key != "asset_id" }, receipt.adding(["asset_id": ""]),
            receipt.adding(["assigned_to": "other"]), receipt.adding(["refused": true]),
            receipt.adding(["tenant_id": "other"]), receipt.adding(["version": 4]),
            receipt.adding(["status": "closed"]), receipt.adding(["version": 3.5]),
        ] {
            try work.saveDraft(route.draft, fields: body.adding(["_key": key]))
            api.request = { _, _ in response }
            do {
                try await work.submitPlan(route, body, key)
                XCTFail("Cleared an unverified draft for \(response)")
            } catch let error as ServiceError {
                XCTAssertEqual(error.message, PlanStrings.unconfirmed)
            }
            XCTAssertEqual(work.drafts.obj(route.draft).str("_key"), key)
        }
        XCTAssertTrue(try api.restore("other").drafts.isEmpty)
        let restored = try api.restore()
        api.request = { _, _ in receipt }
        try await restored.submitPlan(route, body, key)
        XCTAssertNil(try api.restore().drafts[route.draft])
    }

    @MainActor func testSubmitRechecksTheSavedJob() async throws {
        for change: Record in [
            ["version": 3], ["assigned_to": "other"], ["asset_id": uuid7()], ["refused": true],
            ["tenant_id": "other"], ["status": "closed"],
        ] {
            let api = ServiceStub()
            let work = try api.restore()
            api.request = { _, _ in
                XCTFail("Sent against changed work")
                return [:]
            }
            try work.store("/jobs/" + id, job.adding(change))
            try work.saveDraft(route.draft, fields: body.adding(["_key": key]))
            do {
                try await work.submitPlan(route, body, key)
                XCTFail("Cleared the follow-up")
            } catch let error as ServiceError {
                XCTAssertEqual(error.message, PlanStrings.checkJob)
            }
            XCTAssertEqual(try api.restore().drafts.obj(route.draft).str("_key"), key)
        }
    }

    @MainActor func testSubmitRechecksEveryEditedField() async throws {
        let api = ServiceStub()
        let work = try api.restore()
        let path = "/jobs/" + id
        let edited = body.adding(["_key": key, "summary": " Access needed ", "update_by": "20990101"])
        let receipt = job.adding(["version": 3])
        var sent = 0
        api.request = { _, _ in
            sent += 1
            return receipt
        }
        try work.store(path, job)
        for field in planFields {
            try work.saveDraft(route.draft, fields: edited.adding([field: "changed"]))
            do {
                try await work.submitPlan(route, body, key)
                XCTFail("Sent an earlier value for \(field)")
            } catch let error as ServiceError {
                XCTAssertEqual(error.message, PlanStrings.review)
            }
            XCTAssertEqual(work.drafts.obj(route.draft).str(field), "changed")
        }
        XCTAssertEqual(sent, 0)
        try work.saveDraft(route.draft, fields: edited)
        try await work.submitPlan(route, body, key)
        XCTAssertEqual(sent, 1)
        XCTAssertNil(try api.restore().drafts[route.draft])
    }

    func testMigratesExplicitNullKeepingTheOriginalRetryAndConflicts() throws {
        let plan: Record = ["version": 2, "asset": NSNull(), "key": key, "input": body]
        let items = try [plan, plan, plan.adding(["asset": ""]), plan.filter { $0.key != "asset" }].map { value in
            [
                "key": "follow-up:" + id,
                "value": String(decoding: try JSONSerialization.data(withJSONObject: value), as: UTF8.self),
            ]
        }
        let drafts = try EarlierWork([], items).mergeDrafts([:])
        XCTAssertEqual(Route(draft: route.draft), route)
        XCTAssertEqual(drafts.obj(route.draft).str("_key"), key)
        XCTAssertEqual(
            drafts.obj(route.draft).str("_fingerprint"),
            try JSONSerialization.data(withJSONObject: body, options: .sortedKeys).base64EncodedString())
        XCTAssertEqual(drafts.keys.filter { $0.hasPrefix("earlier:") }.count, 3)
    }
}

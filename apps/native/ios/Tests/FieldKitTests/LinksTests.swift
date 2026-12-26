import XCTest
@testable import FieldKit

final class LinksTests:XCTestCase {
    private let id = "019010ab-1234-7000-8555-abcdef012345"
    private let job = "019010cd-1234-7000-8555-abcdef012345"
    private var visit:Record { ["id":id,"job_id":job,"status":"active"] }
    private var order:Record { ["id":job,"version":1,"status":"in_progress","assigned_to":"tech",
                                "asset_id":uuid7(),"session":visit] }

    @MainActor func testReadRoutesAndRoles() async throws {
        let service = ServiceStub(), work = try service.restore()
        service.request = { _,_ in XCTFail("Unexpected request"); return [:] }
        let routes:[String:Route] = ["":Route(.day),"library":Route(.library),"me":Route(.profile),
            "profile/about":Route(.account),"profile/devices":Route(.devices),"profile/drafts":Route(.drafts),
            "history":Route(.history),"find-job":Route(.find),"sync":Route(.sync),"sync/attention":Route(.sync),
            "asset/"+id:Route(.unit,id),"fix/"+id:Route(.report,id),"page/"+id:Route(.document,id),
            "asset/"+id+"?view=history":Route(.unit,id,"history"),
            "/fix/"+id.uppercased()+"?view=transcript":Route(.report,id,"transcript"),
            "/job/"+id.uppercased():Route(.job,id)]
        for (path,expected) in routes {
            let destination = try await work.resolveLink("ductdelta://"+path)
            XCTAssertEqual(destination,expected,path)
        }
        let preview = try await work.resolveLink("ductdelta-preview://job/"+id,scheme:"ductdelta-preview")
        XCTAssertEqual(preview,Route(.job,id))
        let wrongBuild = try await work.resolveLink("ductdelta://job/"+id,scheme:"ductdelta-preview")
        XCTAssertNil(wrongBuild)
        for role in ["tech","lead","admin"] {
            let user = try service.restore(role:role)
            let inbox = try await user.resolveLink("ductdelta://help")
            let reply = try await user.resolveLink("ductdelta://help/"+id)
            XCTAssertEqual(inbox,role == "tech" ? nil : Route(.inbox))
            XCTAssertEqual(reply,role == "tech" ? nil : Route(.reply,id))
        }
    }

    @MainActor func testRejectsUntrustedLinksBeforeAnyRequest() async throws {
        let service = ServiceStub(), work = try service.restore()
        service.request = { _,_ in XCTFail("Unexpected request"); return [:] }
        for link in ["https://job/"+id,"//job/"+id,"ductdelta:/job/"+id,"ductdelta:////job/"+id,
                     "ductdelta://job@host/"+id,"ductdelta://job:80/"+id,"ductdelta://job//"+id,
                     "ductdelta://job/1-2-3-4-5","ductdelta://job/00000000-0000-0000-0000-000000000000",
                     "ductdelta://job/"+id+"\n","ductdelta://job/"+id+"?action=cancel","ductdelta://history#x",
                     "ductdelta://job/new","ductdelta://profile/sign-out","ductdelta://job/"+id+"/start",
                     "ductdelta://job/"+id+"/follow-up?save=true","ductdelta://job/"+id+"/follow-up/close",
                     "ductdelta://job/"+id+"/identify","ductdelta://job/"+id+"/close",
                     "ductdelta://fix/"+id+"?view=edit","ductdelta://fix/"+id+"?view=history",
                     "ductdelta://fix/"+id+"?view=transcript&view=edit","ductdelta://fix/"+id+"?view=%74ranscript",
                     "ductdelta://asset/"+id+"?view=transcript","ductdelta://asset/"+id+"?view=history#x",
                     "ductdelta://asset/"+id+"?view=history&action=save","ductdelta://manual/"+id+"?view=history",
                     "ductdelta-preview://job/"+job+"/follow-up","ductdelta-preview://fix/"+id+"?view=transcript",
                     "ductdelta://session/"+id+"/close","ductdelta://session/"+id+"%2Fhelp",
                     "ductdelta://session/"+id+"/../help","ductdelta://session/"+id+"?job="+job] {
            let destination = try await work.resolveLink(link)
            XCTAssertNil(destination,link)
        }
        let loggedOut = Workspace(origin:service.origin,api:service,storage:service.storage)
        let denied = try await loggedOut.resolveLink("ductdelta://session/"+id)
        XCTAssertNil(denied)
        try service.storage.save("credentials",work.profile.adding(["retired_version":appVersion]))
        try work.restore()
        let blocked = try await work.resolveLink("ductdelta://me")
        XCTAssertNil(blocked)
    }

    @MainActor func testFollowUpUsesAssignedJobAndCurrentQueue() async throws {
        let service = ServiceStub(), work = try service.restore(), current = order
        let link = "ductdelta:///job/"+job+"/follow-up"
        service.request = { [self] path,body in
            XCTAssertEqual(path,"/jobs/"+job)
            XCTAssertNil(body)
            return current
        }
        let plan = try await work.resolveLink(link)
        XCTAssertEqual(plan,Route(.plan,job,current.str("asset_id"),1))
        service.request = { _,_ in throw URLError(.notConnectedToInternet) }
        let saved = try await work.resolveLink(link)
        XCTAssertEqual(saved,plan)
        for item in [change(job,"/jobs/"+job,["asset_id":uuid7()],method:"PATCH",version:1),
                     change(id,"/sessions/"+id+"/close",[:])] {
            try work.enqueue([item])
            let destination = try await work.resolveLink(link)
            XCTAssertEqual(destination,Route(.job,job))
            XCTAssertEqual(work.queue.map(\.id),[item.id])
            try work.discard(item.str("resource_id"))
        }
        for update:Record in [["assigned_to":"other"],["status":"closed"],["asset_id":"../me"]] {
            let service = ServiceStub(), work = try service.restore(role:"lead")
            service.request = { _,_ in current.adding(update) }
            let destination = try await work.resolveLink(link)
            XCTAssertEqual(destination,Route(.job,job))
        }
        service.request = { _,_ in throw ServiceError("Removed",status:403) }
        do { _ = try await work.resolveLink(link); XCTFail() }
        catch let issue as ServiceError { XCTAssertEqual(issue.status,403) }
    }

    func testDetailsRequireAuthorizedMatchingRecords() {
        let report = uuid7(), destination = Route(.report,report,"transcript")
        let fix:Record = ["id":report,"session_id":id,"job_id":job]
        XCTAssertEqual(destination.linkDetail(fix,visit),Route(.log,id,job))
        XCTAssertNil(destination.linkDetail(fix,[:]))
        XCTAssertNil(destination.linkDetail(fix,visit.adding(["job_id":uuid7()])))
        XCTAssertNil(destination.linkDetail(fix,visit.adding(["id":uuid7()])))
        XCTAssertNil(destination.linkDetail(fix.adding(["id":uuid7()]),visit))
        let history = Route(.unit,id,"history")
        XCTAssertEqual(history.linkDetail(["id":id],[:]),history)
        XCTAssertNil(history.linkDetail(["id":job],[:]))
    }

    @MainActor func testDirectDetailsReturnToTheirParentsEvenIfTheLogWasOpen() async throws {
        let service = ServiceStub(), model = FieldModel(workspace:try service.restore(),specs:[:])
        let report = uuid7(), log = Route(.log,id,job)
        model.signedIn = true
        service.request = { [self] path,body in
            XCTAssertNil(body)
            if path == "/fix-records/"+report { return ["id":report,"job_id":job,"session_id":id] }
            if path == "/assets/"+id { return ["id":id] }
            XCTAssertEqual(path,"/sessions/"+id)
            return visit
        }
        try await model.open(log)
        try await model.openLink(Route(.report,report,"transcript"))
        XCTAssertEqual(model.route,log)
        model.back()
        while model.busy { await Task.yield() }
        XCTAssertEqual(model.route,Route(.report,report))
        let history = Route(.unit,id,"history")
        try await model.openLink(history)
        XCTAssertEqual(model.route,history)
        model.back()
        while model.busy { await Task.yield() }
        XCTAssertEqual(model.route,Route(.unit,id))
    }

    @MainActor func testRefusedTranscriptLeavesTheReportWithoutTheOldLog() async throws {
        let service = ServiceStub(), model = FieldModel(workspace:try service.restore(),specs:[:])
        let report = uuid7()
        try model.workspace.store("/sessions/"+id,visit)
        service.request = { [self] path,body in
            XCTAssertNil(body)
            if path == "/fix-records/"+report { return ["id":report,"job_id":job,"session_id":id] }
            XCTAssertEqual(path,"/sessions/"+id)
            throw ServiceError("Removed",status:403)
        }
        try await model.openLink(Route(.report,report,"transcript"))
        XCTAssertEqual(model.route,Route(.report,report))
        XCTAssertEqual(model.record.id,report)
        XCTAssertTrue(model.results.isEmpty)
        XCTAssertFalse(model.notice.isEmpty)
    }

    @MainActor func testVisitResolvesThroughCurrentJobAndOfflineQueue() async throws {
        let service = ServiceStub(), work = try service.restore(), link = "ductdelta://session/"+id
        let current = order
        var paths:[String] = []
        service.request = { [self] path,body in
            XCTAssertNil(body)
            paths.append(path)
            return path == "/sessions/"+id ? visit : current
        }
        let destination = try await work.resolveLink(link)
        XCTAssertEqual(destination,Route(.visit,id,job))
        XCTAssertEqual(paths,["/sessions/"+id,"/jobs/"+job])
        service.request = { _,_ in throw URLError(.notConnectedToInternet) }
        let help = try await work.resolveLink(link+"/help")
        XCTAssertEqual(help,Route(.help,id))
        for action in ["close","abandon"] {
            let item = change(id,"/sessions/"+id+"/"+action,[:])
            try work.enqueue([item])
            let fallback = try await work.resolveLink(link)
            XCTAssertEqual(fallback,Route(.job,job))
            XCTAssertEqual(work.queue.map(\.id),[item.id])
            try work.discard(id)
        }
        // The same technician ID in another company cannot reuse the offline visit.
        try service.storage.save("credentials",work.profile.adding(["tenant":["id":"other"]]))
        try work.restore()
        do { _ = try await work.resolveLink(link); XCTFail() }
        catch let failure as URLError { XCTAssertEqual(failure.code,.notConnectedToInternet) }
    }

    @MainActor func testReassignmentReplacementAndInvalidParentCannotOpenVisit() async throws {
        for update:Record in [["assigned_to":"another"],["session":visit.adding(["id":uuid7()])],["status":"closed"]] {
            let service = ServiceStub(), work = try service.restore(), changed = order.adding(update)
            service.request = { [self] path,_ in path == "/sessions/"+id ? visit : changed }
            let route = try await work.resolveLink("ductdelta://session/"+id+"/help")
            XCTAssertEqual(route,Route(.job,job))
        }
        let service = ServiceStub(), work = try service.restore()
        service.request = { [self] path,_ in
            XCTAssertEqual(path,"/sessions/"+id)
            return visit.adding(["job_id":"../me"])
        }
        let route = try await work.resolveLink("ductdelta://session/"+id)
        XCTAssertNil(route)
    }

    @MainActor func testManualUsesOnlyTheAuthorizedUnitModel() async throws {
        let service = ServiceStub(), work = try service.restore(), model = uuid7()
        service.request = { [self] path,_ in
            XCTAssertEqual(path,"/assets/"+id)
            return ["id":id,"equipment_model_id":model,"has_manuals":true]
        }
        let route = try await work.resolveLink("ductdelta://manual/"+id)
        XCTAssertEqual(route,Route(.library,id,model))
        service.request = { _,_ in throw ServiceError("Access removed",status:403) }
        do { _ = try await work.resolveLink("ductdelta://manual/"+id); XCTFail() }
        catch let issue as ServiceError { XCTAssertEqual(issue.status,403) }
    }
}

import XCTest
@testable import FieldKit

extension LiveTests {
    @MainActor func manualReport(_ field:Workspace,_ asset:String) async throws {
        let photo = try XCTUnwrap(Data(base64Encoded:ProcessInfo.processInfo.environment["FIELD_PHOTO"] ?? ""))
        let plate = try await field.upload(photo,kind:"photo")
        let identified = try await field.request("/assets/identify",method:"POST",body:["photo_key":plate])
        XCTAssertEqual(identified.obj("fields").obj("model").str("value"),"AR-48TC")
        func create(_ job:String,_ issue:String) async throws {
            try field.enqueue([change(job,"/jobs",["id":job,"asset_id":asset,"reported_fault":issue])])
            try await field.sync()
            XCTAssertTrue(field.queue.isEmpty)
        }
        let job = uuid7(), id = uuid7()
        try await create(job,"Controller blank")
        let fix:Record = ["id":id,"root_cause":"Worn contact","action":"Replaced contact","accepted_brain_conclusion":false,
            "service_result":"unverified","notes":"Verification: Office closed","fault_codes":["E3"],
            "refrigerant":[["refrigerant":"R-410A","charged_lb":1.25,"recovered_lb":0] as Record],
            "parts_used":[["part_number":"CT","quantity":1] as Record]]
        try field.enqueue([change(job,"/jobs/" + job + "/close",["fix_record":fix,"expected_asset_id":asset,"expected_fix_count":0])])
        try await field.sync()
        XCTAssertTrue(field.queue.isEmpty,field.queue.first?.str("error") ?? "Missing close response")
        let path = "/fix-records/" + id
        let report = try await field.get(path)
        XCTAssertEqual(report.str("job_id"),job)
        XCTAssertTrue(report.str("fsm_summary").contains("Unable to verify"))
        let patch:Record = ["action":"Replaced and checked contact","service_result":"restored","notes":"Verification: Display working"]
        try field.enqueue([change(id,path,patch,method:"PATCH",version:report.int("version"))])
        try await field.sync()
        XCTAssertTrue(field.queue.isEmpty,field.queue.first?.str("error") ?? "Missing edit response")
        let latest = try await field.get(path)
        XCTAssertGreaterThan(latest.int("version"),report.int("version"))
        XCTAssertTrue(latest.str("fsm_summary").contains("Repaired and checked"))
        try field.enqueue([change(id,path,["action":"Conflicting edit"],method:"PATCH",version:report.int("version"))])
        try await field.sync()
        XCTAssertFalse(field.queue.first?.str("error").isEmpty ?? true)
        XCTAssertEqual(try field.cached(path).str("action"),patch.str("action"))
        try field.discard(id)

        let second = uuid7(), symptom = "Outdoor fan will not start. No cooling."
        try await create(second,symptom)
        let visit = try await field.beginDiagnosis(diagnosisRequest(second,asset,symptom,[],[:]))
        try field.attach(visit,bytes:photo,kind:"photo",details:["caption":"Synthetic display"])
        let eventID = try XCTUnwrap(field.queue.first?.obj("body").id)
        try await field.sync()
        XCTAssertTrue(field.queue.isEmpty,field.queue.first?.str("error") ?? "Missing photo response")
        let events = try await field.get("/sessions/" + visit)
        XCTAssertEqual(events.rows("events").first { $0.id == eventID }?.obj("payload").str("caption"),"Synthetic display")
        let image = try await field.image(eventID,address:"/v1/sessions/\(visit)/events/\(eventID)/photos/1")
        // The API strips metadata and re-encodes each referenced photo.
        XCTAssertTrue(image.starts(with:[0xff,0xd8]))
        XCTAssertNotNil(image.range(of:Data([0xff,0xc0,0,17,8,0,64,0,80])))
        XCTAssertEqual(Array(image.suffix(2)),[0xff,0xd9])
        let saved = try await field.image(eventID,address:"/v1/sessions/\(visit)/events/\(eventID)/photos/1")
        XCTAssertEqual(saved,image)
    }
}

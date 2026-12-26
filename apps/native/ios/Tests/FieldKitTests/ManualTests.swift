import XCTest
@testable import FieldKit

final class ManualTests:XCTestCase {
    let model = "m1"
    let page:Record = ["id":"p1","document_id":"doc","document_title":"Aero Handbook","number":1,"kind":"wiring",
                       "image_url":"https://files.example.test/temporary","text":"Power supply","warnings":["Isolate power."]]
    let part:Record = ["id":"x","page_id":"p1","document_id":"doc","page_number":1,"part_number":"AR-101","description":"Fan"]
    let code:Record = ["id":"c","page_id":"p1","document_id":"doc","page_number":1,"code":"A1","meaning":"Supply",
                       "probable_causes":["Disconnect"]]
    func bundle(_ model:String, _ pages:[Record]) -> Record {
        ["equipment_model_id":model,"pages":pages,"parts":pages.isEmpty ? [] : [part],"fault_codes":pages.isEmpty ? [] : [code]]
    }
    func testAssignedUnitUsesTheLatestRevisions() {
        let asset:Record = ["id":"asset","equipment_model_id":"A","version":1]
        let job:Record = ["id":"work","status":"open","assigned_to":"tech","asset_id":"asset","version":1,"details":["asset":asset]]
        let newer = job.adding(["id":"second","status":"closed","details":["asset":asset.adding(["equipment_model_id":"B","version":2])]])
        XCTAssertEqual(manualAssignments([job,newer],"tech").map(\.model),["B"])
        let reassigned = job.adding(["version":2,"assigned_to":"someone"])
        XCTAssertTrue(manualAssignments([reassigned,job],"tech").isEmpty)
        XCTAssertTrue(manualAssignments([job,job.adding(["status":"cancelled","version":2])],"tech").isEmpty)
    }
    func testRefreshReplacesOneModelAndPreservesSharedPages() throws {
        let second = page.adding(["id":"p2","number":2])
        let first = try ManualIndex().accept(bundle(model,[page,second]),model:model,title:"Aero AR")
        XCTAssertTrue(first.page("p1").str("image_url").isEmpty)
        XCTAssertEqual(first.page("p1").strings("warnings"),["Isolate power."])
        XCTAssertEqual(first.matches(model,"fan","parts").map(\.id),["x"])
        XCTAssertEqual(first.matches(model,"DISCONNECT","fault_table").map(\.id),["c"])
        XCTAssertEqual(first.matches(model,"supply","wiring").count,2)
        XCTAssertTrue(first.matches("m2","power","").isEmpty)
        XCTAssertEqual(first.neighbour("p1",1)?.id,"p2")
        let shared = try first.accept(bundle("m2",[page]),model:"m2",title:"Other")
        XCTAssertEqual(shared.matches("","AR-101","").count,1)
        let newest = try shared.accept(bundle(model,[]),model:model,title:"Aero AR")
        XCTAssertTrue(newest.matches(model,"fan","").isEmpty)
        XCTAssertEqual(newest.page("p1").id,"p1")
        XCTAssertTrue(newest.page("p2").isEmpty)
        XCTAssertNil(newest.neighbour("p1",1))
        XCTAssertTrue(newest.removing(page:"p1").matches("","fan","").isEmpty)
    }

    func testRejectSubstitutedModelsReferencesAndAmbiguousPageNumbers() throws {
        let original = bundle(model,[page])
        for bad in [original.adding(["equipment_model_id":"another"]),
                    original.adding(["parts":[part.adding(["page_number":2])]]),
                    original.adding(["fault_codes":[code.adding(["document_id":"other"])]]),
                    bundle(model,[page,page.adding(["id":"p2"])]),bundle(model,[page,page.adding(["number":3])])] {
            XCTAssertThrowsError(try ManualIndex().accept(bad,model:model,title:"Aero"))
        }
        let extra = page.adding(["id":"p3","number":3])
        let other = page.adding(["id":"p2","document_id":"other","number":2])
        let index = try ManualIndex().accept(bundle(model,[extra,other,page]),model:model,title:"Aero")
        XCTAssertNil(index.neighbour("p1",1))
        XCTAssertNil(index.neighbour("p3",-1))
        XCTAssertEqual(index.pages(model,"doc").map(\.id),["p1","p3"])
        XCTAssertNil(index.exact(model,"doc",2))
    }

    func testStorageRechecksFilesAfterRestartAndRetainsTextWhenAScanWillNotFit() throws {
        let storage = TestStorage()
        let png = try XCTUnwrap(Data(base64Encoded:"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="))
        let store = ManualStore(storage,"demo",limit:png.count)
        let other = page.adding(["id":"p2","number":2])
        let text = try store.replace(bundle(model,[page,other]),model,"Aero")
        XCTAssertFalse(text.complete(model))
        XCTAssertFalse(try store.install("p1",Data([0,1]),protected:[]).available.contains("p1"))
        XCTAssertTrue(try store.install("p1",png,protected:[]).available.contains("p1"))
        XCTAssertFalse(try store.install("p2",png,protected:[model]).available.contains("p2"))
        XCTAssertEqual(try store.read("p1"),png)
        XCTAssertTrue(try store.install("p2",png,protected:[]).available.contains("p2"))
        XCTAssertNil(try store.read("p1"))
        store.close()
        XCTAssertThrowsError(try store.read("p2"))
        let again = ManualStore(storage,"demo")
        XCTAssertEqual(try again.load().available,["p2"])
        let copy = try again.replace(bundle(model,[page]),model,"Aero")
        XCTAssertTrue(copy.available.isEmpty)
        XCTAssertNil(try again.read("p2"))
        XCTAssertTrue(try again.install("p1",png,protected:[]).complete(model))
        storage.records = storage.records.filter { $0.value != png }
        let missing = try ManualStore(storage,"demo").load()
        XCTAssertFalse(missing.complete(model))
        XCTAssertEqual(missing.index.page("p1").str("text"),"Power supply")
    }

    func testReserveBeforeWritingAndNeverEvictProtectedScans() {
        let scans = [Scan(id:"b",bytes:4,used:2),Scan(id:"a",bytes:4,used:2),Scan(id:"c",bytes:2,used:1)]
        XCTAssertEqual(scanEvictions(scans,4,protected:["c"],limit:10),["a"])
        XCTAssertEqual(scanEvictions(scans,5,protected:["c"],limit:10),["a","b"])
        XCTAssertNil(scanEvictions(scans,9,protected:["c"],limit:10))
        XCTAssertNil(scanEvictions(scans,0,protected:[],limit:10))
    }
}

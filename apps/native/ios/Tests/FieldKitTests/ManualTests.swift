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

    func testReserveBeforeWritingAndNeverEvictProtectedScans() {
        let scans = [Scan(id:"b",bytes:4,used:2),Scan(id:"a",bytes:4,used:2),Scan(id:"c",bytes:2,used:1)]
        XCTAssertEqual(scanEvictions(scans,4,protected:["c"],limit:10),["a"])
        XCTAssertEqual(scanEvictions(scans,5,protected:["c"],limit:10),["a","b"])
        XCTAssertNil(scanEvictions(scans,9,protected:["c"],limit:10))
        XCTAssertNil(scanEvictions(scans,0,protected:[],limit:10))
    }
}

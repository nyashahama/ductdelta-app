import XCTest

@testable import FieldKit

#if canImport(SQLite3)
import SQLite3
#else
import CSQLite
#endif

final class EarlierDatabaseTests: XCTestCase {
    private let root = FileManager.default.temporaryDirectory.appendingPathComponent(uuid7())
    private let owner = earlierOwner("https://field.example.test", "tech")
    private let other = earlierOwner("https://field.example.test", "manager")
    private let elsewhere = earlierOwner("https://another.example.test", "tech")
    private let image = uuid7() + ".jpg", job = uuid7()

    override func setUpWithError() throws {
        try FileManager.default.createDirectory(
            at: root.appendingPathComponent("SQLite"), withIntermediateDirectories: true)
        try FileManager.default.createDirectory(
            at: root.appendingPathComponent("pending"), withIntermediateDirectories: true)
        try Data("test".utf8).write(to: root.appendingPathComponent("pending/" + image))
    }
    override func tearDownWithError() throws { try FileManager.default.removeItem(at: root) }

    @MainActor func testOfflineLaunchSkipsOnlyAConfirmedMissingEarlierDatabase() async throws {
        let api = ServiceStub()
        _ = try api.restore()
        let source = EarlierDatabase(root)
        let clean = Workspace(origin: api.origin, api: api, storage: api.storage, earlier: source)
        try clean.restore()
        XCTAssertTrue(clean.earlierClear)
        let file = root.appendingPathComponent("SQLite/ductdelta.db")
        XCTAssertFalse(FileManager.default.fileExists(atPath: file.path))
        try Data("unreadable".utf8).write(to: file)
        let upgrade = Workspace(origin: api.origin, api: api, storage: api.storage, earlier: source)
        try upgrade.restore()
        XCTAssertFalse(upgrade.earlierClear)
        XCTAssertEqual(try Data(contentsOf: file), Data("unreadable".utf8))
    }

    private func sql(_ source: String) throws {
        var db: OpaquePointer?
        let opened = sqlite3_open(root.appendingPathComponent("SQLite/ductdelta.db").path, &db)
        defer { sqlite3_close(db) }
        XCTAssertEqual(opened, SQLITE_OK)
        let rc = sqlite3_exec(db, source, nil, nil, nil)
        XCTAssertEqual(rc, SQLITE_OK, String(cString: sqlite3_errmsg(db)))
    }
    private func seed() throws {
        try sql(
            """
            PRAGMA user_version=5;
            CREATE TABLE outbox_mutations(seq INTEGER PRIMARY KEY,id TEXT UNIQUE,user_id TEXT,resource_id TEXT,method TEXT,path TEXT,
                if_match TEXT,idempotency_key TEXT,body_json TEXT,status TEXT,last_status_code INTEGER,unit_preview_json TEXT);
            CREATE TABLE local_attachments(mutation_id TEXT,kind TEXT,content_type TEXT,bytes INTEGER,local_ref TEXT,local_uri TEXT,uploaded_key TEXT);
            CREATE TABLE sync_meta(key TEXT PRIMARY KEY, value TEXT);
            INSERT INTO outbox_mutations VALUES
                (1,'\(job)','\(owner)','\(job)','POST','/v1/assets',NULL,NULL,'{"id":"\(uuid7())","nameplate_photo_key":"local://picture"}','pending',NULL,NULL),
                (2,'\(uuid7())','\(other)','\(job)','POST','/v1/jobs',NULL,NULL,'{"id":"\(job)"}','pending',NULL,NULL),
                (3,'\(uuid7())','\(elsewhere)','\(job)','POST','/v1/jobs',NULL,NULL,'{"id":"\(job)"}','pending',NULL,NULL),
                (4,'\(uuid7())',NULL,'\(job)','POST','/v1/jobs',NULL,NULL,'{"id":"\(job)"}','pending',NULL,NULL);
            INSERT INTO local_attachments VALUES ('\(job)','photo','image/jpeg',4,'local://picture','pending/\(image)',NULL);
            INSERT INTO sync_meta VALUES ('draft:\(owner):new-job','{"fault":"Fan"}'),
                ('draft:\(elsewhere):new-job','{"fault":"Keep separate"}'),('draft:\(other):new-job','{"fault":"Other"}');
            """)
    }

    func testAnonymousServerReminderInspectsOnlyWorkPresence() throws {
        let db = EarlierDatabase(root)
        let origin = "https://field.example.test"
        XCTAssertFalse(try db.hasOtherServerWork(origin))
        XCTAssertFalse(
            FileManager.default.fileExists(atPath: root.appendingPathComponent("SQLite/ductdelta.db").path))
        try seed()
        XCTAssertTrue(try db.hasOtherServerWork(origin))
        try sql("DELETE FROM outbox_mutations WHERE user_id='\(elsewhere)'")
        XCTAssertTrue(try db.hasOtherServerWork(origin))
        try sql("DELETE FROM sync_meta WHERE key='draft:\(elsewhere):new-job'")
        XCTAssertFalse(try db.hasOtherServerWork(origin))
        XCTAssertTrue(try db.hasOtherServerWork("https://different.example.test"))
        XCTAssertEqual(try db.read(owner).changes.count, 1)
        XCTAssertEqual(try db.read(other).notes.count, 1)
    }

    func testNoCreateAndScopedMove() throws {
        let db = EarlierDatabase(root)
        XCTAssertTrue(try db.read(owner).isEmpty)
        XCTAssertFalse(
            FileManager.default.fileExists(atPath: root.appendingPathComponent("SQLite/ductdelta.db").path))
        try seed()
        let work = try db.read(owner)
        XCTAssertEqual(work.changes.map(\.id), [job])
        XCTAssertEqual(work.notes.map { $0.str("key") }, ["new-job"])
        XCTAssertEqual(try db.bytes(XCTUnwrap(work.files[job])), Data("test".utf8))
        XCTAssertThrowsError(try db.finish(other, work))
        XCTAssertFalse(try db.read(other).isEmpty)
        XCTAssertFalse(try db.read(owner).isEmpty)
        try db.finish(owner, work)
        try db.finish(owner, work)
        XCTAssertTrue(try db.read(owner).isEmpty)
        XCTAssertEqual(try db.read(other).changes.count, 1)
        XCTAssertEqual(try db.read(elsewhere).notes.count, 1)
        XCTAssertFalse(FileManager.default.fileExists(atPath: root.appendingPathComponent("pending/" + image).path))
    }

    func testCannotRemoveEditedDraftAndCannotOpenUnsupportedSchema() throws {
        try seed()
        let db = EarlierDatabase(root)
        let before = try db.read(owner)
        try sql("UPDATE sync_meta SET value = '{}' WHERE key = 'draft:\(owner):new-job'")
        XCTAssertThrowsError(try db.finish(owner, before))
        XCTAssertEqual(try db.read(owner).changes.count, 1)
        try sql("PRAGMA user_version=8")
        XCTAssertThrowsError(try db.read(owner))
    }

    func testCrossAccountReferenceAndSymlinksNeverSupplyBytes() throws {
        try seed()
        let db = EarlierDatabase(root)
        let file = try XCTUnwrap(db.read(owner).files[job])
        try sql(
            "INSERT INTO local_attachments SELECT id,'photo','image/jpeg',4,'local://another','file:///old/Documents/pending/\(image)',NULL FROM outbox_mutations WHERE seq=2"
        )
        XCTAssertThrowsError(try db.read(owner))
        let path = root.appendingPathComponent("pending/" + image)
        try FileManager.default.moveItem(at: path, to: root.appendingPathComponent("other"))
        try FileManager.default.createSymbolicLink(
            at: path, withDestinationURL: root.appendingPathComponent("other"))
        XCTAssertThrowsError(try db.bytes(file))
    }
}

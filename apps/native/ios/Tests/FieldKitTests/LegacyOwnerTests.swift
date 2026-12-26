import XCTest

@testable import FieldKit

#if canImport(SQLite3)
import SQLite3
#else
import CSQLite
#endif

final class LegacyOwnerTests: XCTestCase {
    private let root = FileManager.default.temporaryDirectory.appendingPathComponent(uuid7())
    private let user = "018fb267-4489-7026-8890-eda258a507ca"
    private var file: URL { root.appendingPathComponent("SQLite/ductdelta.db") }
    private var source: EarlierSource { EarlierDatabase(root) }

    override func setUpWithError() throws {
        try FileManager.default.createDirectory(
            at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
    }
    override func tearDownWithError() throws { try FileManager.default.removeItem(at: root) }

    private func sql(_ statement: String) throws {
        var db: OpaquePointer?
        defer { sqlite3_close(db) }
        XCTAssertEqual(sqlite3_open(file.path, &db), SQLITE_OK)
        XCTAssertEqual(sqlite3_exec(db, statement, nil, nil, nil), SQLITE_OK, String(cString: sqlite3_errmsg(db)))
    }

    func testOnlyBareOwnerOrDraftPrefixSignalsWorkWithoutReadingContents() throws {
        let other = uuid7()
        let scoped = earlierOwner("https://other.example.test", user)
        try sql(
            """
            CREATE TABLE outbox_mutations(user_id TEXT COLLATE NOCASE);
            CREATE TABLE sync_meta(key TEXT);
            INSERT INTO outbox_mutations VALUES (NULL),(''),('\(other)'),('\(scoped)'),('\(user.uppercased())'),
                ('\(user)x'),('\(user)' || char(0) || 'x'),(CAST('\(user)' AS BLOB));
            INSERT INTO sync_meta VALUES ('owner_user_id'),('draft:\(other):new-job'),('draft:\(scoped):new-job'),
                ('draft:\(user.uppercased()):new-job'),('draft:\(user)x:new-job'),('draft:\(user)'),('draft::new-job');
            """)
        for version in 3...5 {
            try sql("PRAGMA user_version=\(version)")
            XCTAssertFalse(try source.hasUnscopedWork(user))
            try sql("INSERT INTO outbox_mutations VALUES ('\(user)')")
            let queued = try Data(contentsOf: file)
            XCTAssertTrue(try source.hasUnscopedWork(user))
            XCTAssertEqual(try Data(contentsOf: file), queued)
            try sql(
                """
                DELETE FROM outbox_mutations WHERE user_id='\(user)' COLLATE BINARY;
                INSERT INTO sync_meta VALUES ('draft:\(user):reading:step');
                """)
            let drafted = try Data(contentsOf: file)
            XCTAssertTrue(try source.hasUnscopedWork(user))
            XCTAssertEqual(try Data(contentsOf: file), drafted)
            try sql("DELETE FROM sync_meta WHERE key='draft:\(user):reading:step'")
        }
    }

    func testMissingDatabaseMalformedOwnersAndUnsupportedVersions() throws {
        XCTAssertFalse(try source.hasUnscopedWork(user))
        XCTAssertFalse(FileManager.default.fileExists(atPath: file.path))
        try sql("CREATE TABLE outbox_mutations(user_id TEXT); CREATE TABLE sync_meta(key TEXT)")
        for version in [2, 6] {
            try sql("PRAGMA user_version=\(version)")
            XCTAssertThrowsError(try source.hasUnscopedWork(user))
            for invalid in [
                "", "tech", "1-2-3-4-5", "00000000-0000-0000-0000-000000000000",
                user + ":new-job", user + "\0x", "*", earlierOwner("https://field.example.test", user),
            ] {
                XCTAssertFalse(try source.hasUnscopedWork(invalid))
            }
        }
    }

    func testMovingScopedDraftLeavesBareWorkBehind() throws {
        let scoped = earlierOwner("https://field.example.test", user)
        try sql(
            """
            PRAGMA user_version=3;
            CREATE TABLE outbox_mutations(seq,id,user_id,resource_id,method,path,if_match,idempotency_key,body_json,status,last_status_code);
            CREATE TABLE local_attachments(mutation_id,kind,content_type,bytes,local_ref,local_uri,uploaded_key);
            CREATE TABLE sync_meta(key,value);
            INSERT INTO outbox_mutations(user_id,body_json) VALUES ('\(user)','damaged');
            INSERT INTO sync_meta VALUES ('draft:\(scoped):new-job','{}'),('draft:\(user):new-job','damaged');
            """)
        let work = try source.read(scoped)
        XCTAssertTrue(work.rows.isEmpty)
        XCTAssertEqual(work.notes.map { $0.str("value") }, ["{}"])
        try source.finish(scoped, work)
        XCTAssertTrue(try source.read(scoped).isEmpty)
        XCTAssertTrue(try source.hasUnscopedWork(user))
        try sql("DELETE FROM outbox_mutations")
        XCTAssertTrue(try source.hasUnscopedWork(user))
    }
}

import Foundation

#if canImport(SQLite3)
import SQLite3
#else
import CSQLite
#endif

protocol EarlierSource {
    var confirmedAbsent: Bool { get }
    func hasOtherServerWork(_ origin: String) throws -> Bool
    func hasUnscopedWork(_ userID: String) throws -> Bool
    func read(_ owner: String) throws -> EarlierWork
    func bytes(_ file: EarlierFile) throws -> Data?
    func finish(_ owner: String, _ work: EarlierWork) throws
}

extension EarlierSource {
    var confirmedAbsent: Bool { false }
    func hasOtherServerWork(_ origin: String) throws -> Bool { false }
    func hasUnscopedWork(_ userID: String) throws -> Bool { false }
}

/// Read-only until an approved move has been committed to native storage.
/// Recheck the full snapshot under a write lock before retiring any originals.
struct EarlierDatabase: EarlierSource {
    private let root: URL
    init(_ directory: URL) { root = directory.resolvingSymlinksInPath().standardizedFileURL }

    private func checked(_ relative: String) throws -> URL {
        let path = root.appendingPathComponent(relative)
        guard path.resolvingSymlinksInPath().standardizedFileURL.path == path.path else { throw earlierFailure }
        return path
    }

    // An offline cold start can rule out a move without opening another
    // user's records. Unknown or inaccessible storage still needs review.
    var confirmedAbsent: Bool {
        do {
            let file = try checked("SQLite/ductdelta.db")
            _ = try FileManager.default.attributesOfItem(atPath: file.path)
            return false
        } catch let error as CocoaError {
            return error.code == .fileReadNoSuchFile || error.code == .fileNoSuchFile
        } catch { return false }
    }

    func bytes(_ file: EarlierFile) throws -> Data? {
        let url = try checked("pending/" + file.name)
        guard FileManager.default.fileExists(atPath: url.path) else { return nil }
        let info = try url.resourceValues(forKeys: [.fileSizeKey, .isRegularFileKey])
        guard info.isRegularFile == true, info.fileSize == file.size else { throw earlierFailure }
        let data = try Data(contentsOf: url)
        guard data.count == file.size else { throw earlierFailure }
        return data
    }

    private func connection(_ write: Bool = false) throws -> EarlierConnection? {
        let file = try checked("SQLite/ductdelta.db")
        guard FileManager.default.fileExists(atPath: file.path) else { return nil }
        return try EarlierConnection(file.path, write: write)
    }

    // The signed-out prompt needs a yes/no answer only. Do not load earlier
    // user IDs, server names or work contents to determine this.
    func hasOtherServerWork(_ origin: String) throws -> Bool {
        guard !origin.isEmpty, let db = try connection() else { return false }
        try db.run("BEGIN")
        _ = try db.supportedSchema()
        let prefix = earlierOwner(origin, "")
        let rows = try db.run(
            """
            SELECT EXISTS(SELECT 1 FROM outbox_mutations WHERE user_id GLOB '#*#?*'
                AND substr(user_id,1,length(?)) != ? COLLATE BINARY)
            OR EXISTS(SELECT 1 FROM sync_meta WHERE key GLOB 'draft:#*#?*'
                AND substr(key,1,length(?)) != ? COLLATE BINARY) AS found
            """, [prefix, prefix, "draft:" + prefix, "draft:" + prefix])
        return rows.first?.str("found") == "1"
    }

    // A bare user ID has no verified server. Only signal its presence.
    func hasUnscopedWork(_ userID: String) throws -> Bool {
        guard userID.utf8.count == 36, UUID(uuidString: userID) != nil,
            userID != "00000000-0000-0000-0000-000000000000", let db = try connection()
        else { return false }
        try db.run("BEGIN")
        _ = try db.supportedSchema()
        let prefix = "draft:" + userID + ":"
        let rows = try db.run(
            """
            SELECT EXISTS(SELECT 1 FROM outbox_mutations WHERE user_id=? COLLATE BINARY)
                OR EXISTS(SELECT 1 FROM sync_meta WHERE substr(key,1,length(?))=?) AS found
            """, [userID, prefix, prefix])
        guard let found = rows.first?.str("found") else { throw earlierFailure }
        return found == "1"
    }

    func read(_ owner: String) throws -> EarlierWork {
        guard let db = try connection() else { return try EarlierWork([], [], owner: owner) }
        try db.run("BEGIN")
        return try db.read(owner)
    }

    func finish(_ owner: String, _ work: EarlierWork) throws {
        guard owner == work.owner, !owner.isEmpty else { throw earlierFailure }
        guard let db = try connection(true) else { return }
        try db.run("BEGIN IMMEDIATE")
        let current = try db.read(owner)
        if !current.isEmpty {
            guard (current.rows as NSArray).isEqual(to: work.rows),
                (current.notes as NSArray).isEqual(to: work.notes)
            else { throw earlierFailure }
            try db.run(
                "DELETE FROM local_attachments WHERE mutation_id IN (SELECT id FROM outbox_mutations WHERE user_id=?)",
                [owner])
            try db.run("DELETE FROM outbox_mutations WHERE user_id=?", [owner])
            let prefix = "draft:" + owner + ":"
            try db.run("DELETE FROM sync_meta WHERE substr(key,1,length(?))=?", [prefix, prefix])
        }
        try db.run("COMMIT")
        for file in work.files.values where try db.references(file.name) == 0 {
            let url = try checked("pending/" + file.name)
            if FileManager.default.fileExists(atPath: url.path) { try FileManager.default.removeItem(at: url) }
        }
    }
}

private final class EarlierConnection {
    private let db: OpaquePointer
    init(_ path: String, write: Bool) throws {
        var connection: OpaquePointer?
        let status = sqlite3_open_v2(path, &connection, write ? SQLITE_OPEN_READWRITE : SQLITE_OPEN_READONLY, nil)
        guard status == SQLITE_OK, let connection else {
            sqlite3_close(connection)
            throw earlierFailure
        }
        db = connection
        sqlite3_busy_timeout(db, 1500)
    }
    deinit { sqlite3_close(db) }

    @discardableResult
    func run(_ statement: String, _ parameters: [String] = []) throws -> [Record] {
        var item: OpaquePointer?
        defer { sqlite3_finalize(item) }
        guard sqlite3_prepare_v2(db, statement, -1, &item, nil) == SQLITE_OK else { throw earlierFailure }
        for (index, value) in parameters.enumerated() {
            let transient = unsafeBitCast(-1, to: sqlite3_destructor_type.self)
            guard sqlite3_bind_text(item, Int32(index + 1), value, -1, transient) == SQLITE_OK else {
                throw earlierFailure
            }
        }
        var rows: [Record] = []
        while true {
            switch sqlite3_step(item) {
            case SQLITE_DONE: return rows
            case SQLITE_ROW:
                var row: Record = [:]
                for index in 0..<sqlite3_column_count(item) where sqlite3_column_type(item, index) != SQLITE_NULL {
                    guard let key = sqlite3_column_name(item, index), let text = sqlite3_column_text(item, index),
                        sqlite3_column_bytes(item, index) == strlen(text)
                    else { throw earlierFailure }
                    row[String(cString: key)] = String(cString: text)
                }
                rows.append(row)
            default: throw earlierFailure
            }
        }
    }

    func references(_ name: String) throws -> Int {
        let rows = try run(
            "SELECT count(*) AS n FROM local_attachments WHERE lower(substr(local_uri,-41)) = lower(?)",
            ["/" + name])
        guard let value = rows.first, let count = Int(value.str("n")) else { throw earlierFailure }
        return count
    }

    func supportedSchema() throws -> Int {
        let version = try run("PRAGMA user_version").first?.str("user_version") ?? ""
        guard let schema = Int(version), (3...5).contains(schema) else { throw earlierFailure }
        return schema
    }

    func read(_ owner: String) throws -> EarlierWork {
        let schema = try supportedSchema()
        let columns = Set(try run("PRAGMA table_info(outbox_mutations)").map { $0.str("name") })
        let optional = ["server_current", "created_at", "attempts", "last_error"].map {
            columns.contains($0) ? "m." + $0 : "NULL AS " + $0
        }.joined(separator: ",")
        let preview = schema >= 4 ? "m.unit_preview_json" : "NULL AS unit_preview_json"
        let rows = try run(
            """
            SELECT m.seq,m.id,m.resource_id,m.method,m.path,m.if_match,m.idempotency_key,m.body_json,
                   m.status,m.last_status_code,\(optional),\(preview),a.local_uri,a.local_ref,a.kind,a.content_type,a.bytes,a.uploaded_key
            FROM outbox_mutations m LEFT JOIN local_attachments a ON a.mutation_id=m.id
            WHERE m.user_id=? ORDER BY m.seq
            """, [owner])
        let prefix = "draft:" + owner + ":"
        let drafts = try run(
            """
            SELECT substr(key,length(?)+1) AS key,value FROM sync_meta
            WHERE substr(key,1,length(?))=? ORDER BY key
            """, [prefix, prefix, prefix])
        let work = try EarlierWork(rows, drafts, owner: owner)
        for file in work.files.values where try references(file.name) != 1 { throw earlierFailure }
        return work
    }
}

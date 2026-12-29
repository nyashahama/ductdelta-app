package com.ductdelta.mobile

import android.database.sqlite.SQLiteDatabase
import androidx.core.database.sqlite.transaction
import java.io.File
import java.nio.file.Files
import java.nio.file.LinkOption

interface EarlierSource {
    val confirmedAbsent: Boolean
        get() = false

    fun hasOtherServerWork(origin: String): Boolean = false

    fun hasUnscopedWork(userID: String): Boolean = false

    fun read(owner: String): EarlierWork

    fun bytes(file: EarlierFile): ByteArray?

    fun finish(owner: String, work: EarlierWork)
}

internal fun unscopedWorkParameters(userID: String): Array<String>? {
    if (!identifier.matches(userID) || userID == "00000000-0000-0000-0000-000000000000") return null
    val prefix = "draft:$userID:"
    return arrayOf(userID, prefix, prefix)
}

/**
 * Read-only until the approved move has been committed to native storage. Never let Android's
 * default corruption handler delete the previous database.
 */
class EarlierDatabase(private val directory: File) : EarlierSource {
    private fun checked(relative: String): File {
        val file = File(directory.canonicalFile, relative)
        check(file.canonicalFile == file)
        return file
    }

    // An offline cold start can rule out a move without opening another
    // user's records. Unknown or inaccessible storage still needs review.
    override val confirmedAbsent: Boolean
        get() =
            runCatching {
                    Files.notExists(
                        checked("SQLite/ductdelta.db").toPath(),
                        LinkOption.NOFOLLOW_LINKS,
                    )
                }
                .getOrDefault(false)

    override fun bytes(file: EarlierFile): ByteArray? {
        val path = checked("pending/" + file.name)
        if (!path.exists()) return null
        check(path.isFile && path.length() == file.size.toLong())
        return path.readBytes().also { check(it.size == file.size) }
    }

    private fun connection(write: Boolean = false): SQLiteDatabase? {
        val file = checked("SQLite/ductdelta.db")
        if (!file.exists()) return null
        val flags = if (write) SQLiteDatabase.OPEN_READWRITE else SQLiteDatabase.OPEN_READONLY
        return SQLiteDatabase.openDatabase(
            file.path,
            null,
            flags or SQLiteDatabase.NO_LOCALIZED_COLLATORS,
        ) { /* Preserve the original. */
        }
    }

    private fun SQLiteDatabase.supportedSchema() = version.also { check(it in 3..5) }

    // The signed-out prompt needs a yes/no answer only. No user identity,
    // server name or earlier work is read into memory.
    override fun hasOtherServerWork(origin: String): Boolean {
        if (origin.isEmpty()) return false
        val prefix = earlierOwner(origin, "")
        return connection()?.use { db ->
            db.supportedSchema()
            db.rows(
                    """
                SELECT EXISTS(SELECT 1 FROM outbox_mutations WHERE user_id GLOB '#*#?*'
                    AND substr(user_id,1,length(?)) != ? COLLATE BINARY)
                OR EXISTS(SELECT 1 FROM sync_meta WHERE key GLOB 'draft:#*#?*'
                    AND substr(key,1,length(?)) != ? COLLATE BINARY) AS found
            """,
                    prefix,
                    prefix,
                    "draft:$prefix",
                    "draft:$prefix",
                )
                .single()
                .str("found") == "1"
        } ?: false
    }

    // A bare user ID has no verified server. Only signal its presence.
    override fun hasUnscopedWork(userID: String): Boolean {
        val parameters = unscopedWorkParameters(userID) ?: return false
        return connection()?.use { db ->
            db.supportedSchema()
            db.rows(
                    """
                SELECT EXISTS(SELECT 1 FROM outbox_mutations WHERE user_id=? COLLATE BINARY)
                    OR EXISTS(SELECT 1 FROM sync_meta WHERE substr(key,1,length(?))=?) AS found
            """,
                    *parameters,
                )
                .single()
                .str("found") == "1"
        } ?: false
    }

    override fun read(owner: String): EarlierWork =
        connection()?.use { it.snapshot(owner) } ?: EarlierWork(emptyList(), emptyList(), owner)

    override fun finish(owner: String, work: EarlierWork) {
        require(owner.isNotEmpty() && owner == work.owner)
        connection(true)?.use { db ->
            db.transaction {
                val current = db.snapshot(owner)
                if (!current.isEmpty) {
                    check(equal(current.rows, work.rows) && equal(current.notes, work.notes))
                    db.delete(
                        "local_attachments",
                        "mutation_id IN (SELECT id FROM outbox_mutations WHERE user_id=?)",
                        arrayOf(owner),
                    )
                    db.delete("outbox_mutations", "user_id=?", arrayOf(owner))
                    val prefix = "draft:$owner:"
                    db.delete("sync_meta", "substr(key,1,length(?))=?", arrayOf(prefix, prefix))
                }
            }
            for (file in work.files.values) {
                if (db.references(file.name) != 0) continue
                val path = checked("pending/" + file.name)
                if (path.exists()) check(path.delete())
            }
        }
    }

    private fun equal(first: List<Record>, second: List<Record>): Boolean =
        first.size == second.size &&
            first.zip(second).all { (a, b) ->
                a.length() == b.length() &&
                    a.keys().asSequence().all { key -> b.opt(key) == a.get(key) }
            }

    private fun SQLiteDatabase.rows(sql: String, vararg parameters: String): List<Record> =
        rawQuery(sql, parameters).use { cursor ->
            val names = cursor.columnNames
            buildList {
                while (cursor.moveToNext()) {
                    val row = obj()
                    for ((index, name) in names.withIndex()) if (!cursor.isNull(index))
                        row.put(name, cursor.getString(index))
                    add(row)
                }
            }
        }

    private fun SQLiteDatabase.references(name: String): Int =
        rows(
                "SELECT count(*) AS n FROM local_attachments WHERE lower(substr(local_uri,-41)) = lower(?)",
                "/$name",
            )
            .single()
            .str("n")
            .toInt()

    private fun SQLiteDatabase.snapshot(owner: String): EarlierWork {
        val schema = supportedSchema()
        val columns = rows("PRAGMA table_info(outbox_mutations)").map { it.str("name") }
        val optional =
            listOf("server_current", "created_at", "attempts", "last_error").joinToString(",") {
                if (it in columns) "m.$it" else "NULL AS $it"
            }
        val preview = if (schema >= 4) "m.unit_preview_json" else "NULL AS unit_preview_json"
        val rows =
            rows(
                """
            SELECT m.seq,m.id,m.resource_id,m.method,m.path,m.if_match,m.idempotency_key,m.body_json,
                   m.status,m.last_status_code,$optional,$preview,a.local_uri,a.local_ref,a.kind,a.content_type,a.bytes,a.uploaded_key
            FROM outbox_mutations m LEFT JOIN local_attachments a ON a.mutation_id=m.id
            WHERE m.user_id=? ORDER BY m.seq
        """,
                owner,
            )
        val prefix = "draft:$owner:"
        val drafts =
            rows(
                """
            SELECT substr(key,length(?)+1) AS key,value FROM sync_meta
            WHERE substr(key,1,length(?))=? ORDER BY key
        """,
                prefix,
                prefix,
                prefix,
            )
        val work = EarlierWork(rows, drafts, owner)
        for (file in work.files.values) check(references(file.name) == 1)
        return work
    }
}

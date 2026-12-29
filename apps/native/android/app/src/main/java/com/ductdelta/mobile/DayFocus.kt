package com.ductdelta.mobile

// Keep the selected ID only if its latest assignment is still available.
// Otherwise follow the server's Day order, including across appended pages.
fun chooseDayJob(
    jobs: List<Record>,
    user: String,
    changes: List<Record>,
    selectedJobID: String? = null,
): Record? {
    fun current(rows: List<Record>): Record? {
        val version = rows.maxOf { it.int("version") }
        var result: Record? = null
        for (row in rows) {
            if (row.int("version") != version) continue
            if (
                row.str("status") != "in_progress" ||
                    row.str("assigned_to") != user ||
                    row.flag("pending") ||
                    row.flag("refused")
            )
                return null
            val job = runCatching { checkedJob(row) }.getOrNull() ?: return null
            if (
                job.int("version") != version ||
                    job.str("status") != row.str("status") ||
                    job.str("asset_id") != row.str("asset_id")
            )
                return null
            val visit = job.obj("session")
            if (
                !visitWritable(job, visit, user, changes) ||
                    changes.any { it.str("resource_id") == visit.id && it.has("error") }
            )
                return null
            val prior = result
            if (prior != null) {
                val summary = prior.obj("session")
                if (summary.id != visit.id || prior.str("asset_id") != job.str("asset_id"))
                    return null
                job.put("session", keepingSteps(visit, summary))
            }
            result = job
        }
        return result
    }

    val grouped = jobs.groupBy { it.id }
    selectedJobID
        ?.let { grouped[it]?.let(::current) }
        ?.let {
            return it
        }
    return grouped.entries.firstNotNullOfOrNull { (id, rows) ->
        if (id == selectedJobID) null else current(rows)
    }
}

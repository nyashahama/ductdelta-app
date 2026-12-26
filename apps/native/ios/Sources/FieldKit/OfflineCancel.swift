import Foundation

extension Workspace {
    // The account's queued POST establishes ownership before an assignment
    // exists. A site carried forward from New job is not an equipment edit.
    func canCancelNewJob(_ job:Record) -> Bool {
        let id = job.id, creation = job.str("pending_creation")
        guard !creation.isEmpty,UUID(uuidString:id) != nil,job.flag("pending"),!job.flag("refused"),
              job.str("status") == "open",job.int("version") == 1,job.str("asset_id").isEmpty,
              job.obj("asset").id.isEmpty,job.obj("session").isEmpty,job.rows("ended_diagnoses").isEmpty,
              job.str("fix_record_id").isEmpty,job.strings("fix_record_ids").isEmpty,
              signedIn,!updateRequired,validSession(origin,profile),
              let context = reportContext(id),context.job.isEmpty,!context.blocked.contains("/jobs/"+id)
        else { return false }

        let related = queue.filter { row in
            let path = row.str("path"),body = row.obj("body")
            return row.str("resource_id") == id || body.str("job_id") == id ||
                path == "/v1/jobs" && body.id == id || path == "/v1/jobs/"+id || path.hasPrefix("/v1/jobs/\(id)/")
        }
        guard related.count == 1,let row = related.first,row.id == creation,row["error"] == nil,
              row.str("resource_id") == id,row.str("method") == "POST",row.str("path") == "/v1/jobs",
              row.obj("body").id == id,row.obj("body").str("asset_id").isEmpty else { return false }
        let assignee = row.obj("body").str("assigned_to")
        guard assignee == job.str("assigned_to"),assignee.isEmpty || assignee == profile.obj("user").id else { return false }
        let site = Route(.identify,id,"",1).draft
        return !drafts.keys.contains { key in
            guard let route = Route(draft:key),route.id == id || route.context == id else { return false }
            return key != site || !jobSiteOnly(drafts.obj(key),id)
        }
    }

    // Recheck the original creation, drafts and account without suspending
    // between confirmation and the single journal write.
    func queueNewJobCancellation(_ job:Record,epoch generation:Int) throws {
        try expireIfNeeded()
        guard generation == epoch,canCancelNewJob(job) else {
            throw ServiceError("This job changed. Review it before cancelling.")
        }
        try enqueue([change(job.id,"/jobs/\(job.id)/cancel",[:],version:1)])
    }
}

extension FieldModel {
    func cancelNewJob() {
        let job = record, generation = workspace.epoch
        perform { [self] in
            guard route.page == .job,route.id == job.id else { return }
            try workspace.queueNewJobCancellation(job,epoch:generation)
            try await open(Route(.day),replace:true,cachedDay:true)
            if !workspace.offline { resume() }
        }
    }
}

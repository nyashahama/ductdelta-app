import Foundation

struct CaptureRecovery: Equatable {
    let target: CaptureTarget
    let canRetry: Bool
    var link = ""
    var report = ""

    var title: String {
        switch target {
        case .plate: return UnitStrings.reviewPhoto
        case .visit: return MediaStrings.visitPhoto
        case .step: return MediaStrings.stepPhoto
        case .audio: return MediaStrings.recording
        }
    }
}

extension Workspace {
    // A held unit link cannot go anywhere until the photo is resolved.
    // Other selected changes, including a waiting report, open directly.
    func syncSelection(_ selected: String) -> String {
        guard !selected.isEmpty, let link = queue.first(where: { $0.id == selected }),
            link.str("method") == "PATCH", !link.obj("body").str("asset_id").isEmpty,
            let plate = queue.first(where: { $0.str("resource_id") == link.str("resource_id") }),
            captureRecovery(plate)?.link == selected
        else { return selected }
        return plate.id
    }

    // Compare against confirmed records. A queued unit preview is not proof
    // that the job still belongs to this technician or accepts a first unit.
    func captureRecovery(_ row: Record) -> CaptureRecovery? {
        let id = row.str("resource_id")
        let user = profile.obj("user").id
        let tenant = profile.obj("tenant").id
        let body = row.obj("body")
        func allowed(_ value: Record) -> Bool {
            !value.flag("refused") && (value["tenant_id"] == nil || value.str("tenant_id") == tenant)
        }
        guard signedIn, !updateRequired, validSession(origin, profile),
            !row.str("capture_issue").isEmpty, captureStamp(row) == row.str("capture_issue"),
            !row.str("error").isEmpty, let target = CaptureTarget(row), allowed(body),
            queue.filter({ $0.id == row.id }).count == 1,
            let current = queue.first(where: { $0.str("resource_id") == id }), current.id == row.id,
            current.str("capture_issue") == row.str("capture_issue"),
            captureStamp(current) == row.str("capture_issue")
        else { return nil }
        if target == .plate {
            guard let context = reportContext(id), let job = try? checkedJob(context.job), job.id == id,
                assignedWork(job, user), job.str("asset_id").isEmpty, job.obj("asset").isEmpty,
                allowed(job), allowed(job.obj("assignee")), !job.flag("pending"),
                !context.blocked.contains("/jobs/" + id), !context.blocked.contains("/assets/" + body.id),
                validEditID(body.str("site_id")), !context.blocked.contains("/sites/" + body.str("site_id")),
                !body.str("manufacturer_text").trimmed.isEmpty, !body.str("model_text").trimmed.isEmpty
            else { return nil }
            let group = queue.filter { $0.str("resource_id") == id }
            guard (2...3).contains(group.count), Set(group.map(\.id)).count == group.count,
                group.dropFirst().allSatisfy({
                    validEditID($0.id) && ($0["error"] == nil || $0.int("status") == 424)
                        && !$0.flag("awaiting_confirmation") && $0["blob"] == nil
                })
            else { return nil }
            let link = group[1]
            let preview = link.obj("unit_preview")
            guard link.str("path") == "/v1/jobs/" + id, link.str("method") == "PATCH",
                link.str("if_match") == "\"\(job.int("version"))\"", link.obj("body").count == 1,
                link.obj("body").str("asset_id") == body.id,
                link["unit_preview"] == nil
                    || allowed(preview)
                        && ["id", "site_id", "manufacturer_text", "model_text", "serial"].allSatisfy({
                            body.str($0).utf8.elementsEqual(preview.str($0).utf8)
                        })
            else { return nil }
            if group.count == 3 {
                let close = group[2]
                let repair = close.obj("body")
                guard close.str("path") == "/v1/jobs/" + id + "/close", close.str("method") == "POST",
                    repair.str("expected_asset_id") == body.id, validEditID(repair.obj("fix_record").id),
                    repair.number("expected_fix_count") as? Int == 0, job.str("fix_record_id").isEmpty,
                    job.strings("fix_record_ids").isEmpty
                else { return nil }
            }
            return CaptureRecovery(
                target: target, canRetry: true, link: link.id, report: group.count == 3 ? group[2].id : "")
        }
        let sessionPath = "/sessions/" + id
        guard let visit = try? cached(sessionPath), visit.id == id, allowed(visit),
            validEditID(visit.str("job_id")), queuedAssignments()[id] != nil,
            let context = reportContext(visit.str("job_id")), let job = try? checkedJob(context.job),
            !context.blocked.contains(sessionPath), !context.blocked.contains("/jobs/" + job.id),
            !context.blocked.contains("/assets/" + job.str("asset_id")),
            visitWritable(job, visit, user, []), !visit.rows("events").contains(where: { $0.id == body.id })
        else { return nil }
        let card = body.obj("payload").int("for_card_seq")
        let retry =
            card == 0 || row.int("status") == 404 && !missingStep(visit) && currentCard(visit)?.int("seq") == card
        return CaptureRecovery(target: target, canRetry: retry)
    }
}

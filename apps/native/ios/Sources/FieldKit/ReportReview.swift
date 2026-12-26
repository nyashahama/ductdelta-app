import Foundation

/// Preserve the unsent version until explicit discard or a new close-out. A
/// flagged proposal can no longer populate a fresh report or its parts list.
func reviewRepair(_ form:[String:String],_ fingerprint:String,_ stopped:Bool) -> [String:String] {
    guard !form.isEmpty, form["_evidence"] != fingerprint else { return form }
    var next = form
    let fromProposal = !form["proposal",default:""].isEmpty || form["accepted"] == "yes" || form["_fromProposal"] == "yes"
    if stopped && fromProposal { next = form.filter { ["symptom","notes"].contains($0.key) } }
    if fromProposal && !stopped { next["_fromProposal"] = "yes" }
    for key in ["after","previousAfter","confirmAfter","result","accepted","proposal"] { next.removeValue(forKey:key) }
    next["_evidence"] = fingerprint
    let original = (try? JSONSerialization.data(withJSONObject:form,options:.sortedKeys))?.base64EncodedString()
    next["_original"] = form["_original"] ?? original
    return next
}

extension FieldModel {
    var stopped:Bool { results.rows("events").contains(where:safetyStop) }
    var evidence:RepairEvidence? { repairReading(results,specs) }
    var evidenceKey:String {
        [results.id,stopped ? "held" : "clear",acceptedIdentity(results),evidence?.identity ?? ""].joined(separator:"\n")
    }

    func prepareReport(acceptedVisit:Record? = nil) async throws {
        let closing = route.page == .repair
        let job = closing ? route.id : record.str("job_id")
        let summary = record.obj("session")
        let active = ["active","concluded"].contains(summary.str("status"))
        let id = closing ? (active ? summary.id : "") : record.str("session_id")
        results = [:]
        if let acceptedVisit,closing,acceptedVisit.id == id {
            results = acceptedVisit
        } else if !id.isEmpty {
            do {
                let visit = try await workspace.get("/sessions/" + id)
                guard visit.id == id, visit.str("job_id") == job else {
                    throw ServiceError("The visit does not match this report.")
                }
                results = closing ? workspace.displayVisit(keepingSteps(visit,summary)) : visit
                if closing && missingStep(results) { results["missing"] = true }
            } catch {
                if !workspace.signedIn || workspace.updateRequired { throw error }
                if closing {
                    // Keep manual reporting available, with no inherited recommendation.
                    results = workspace.displayVisit(["id":id,"job_id":job,"missing":true])
                }
            }
        }
        if closing, fields.isEmpty,let cause = acceptedCause(results),!missingStep(results) {
            fields = ["_evidence":evidenceKey,"root_cause":cause,"proposal":cause,"accepted":"yes"]
        } else if closing, !fields.isEmpty {
            let reviewed = reviewRepair(fields,evidenceKey,stopped || results.flag("missing"))
            if reviewed != fields {
                try workspace.saveDraft(route.draft,fields:reviewed)
                fields = reviewed
            }
        }
        if route.page == .edit && record.int("version") == route.version && record.str("asset_id") == route.context {
            let saved = fields
            prefill(record)
            originalEdit = fields
            if !saved.isEmpty { fields = saved }
        }
    }

    var editChanged:Bool { route.page == .edit && !originalEdit.isEmpty && fields != originalEdit }

    func leaveEditor() {
        perform { [self] in
            try workspace.saveDraft(route.draft,fields:nil)
            clearForm()
            try await open(Route(.report,route.id),replace:true)
        }
    }

    /// Only perform the clipboard write on the same foreground screen. A
    /// different revision is displayed for review and needs a second tap.
    func copyReport(customer:Bool,copy:@escaping @MainActor (String)->Bool) {
        let shown = route, foreground = activity, previous = record
        let text = customer ? customerReport(previous,evidence) : previous.str("fsm_summary")
        perform { [self] in
            copyResult = ""
            let marker = customer ? "Customer" : "Office"
            if workspace.offline && !customer {
                copyResult = marker + (copy(text) ? " notes copied" : " notes available to select")
                return
            }
            let latest:Record
            do { latest = try await workspace.get(shown.path,save:false) }
            catch {
                if let issue = error as? ServiceError,[403,404].contains(issue.status) { record = [:]; results = [:] }
                throw error
            }
            guard activity == foreground,route == shown else { return }
            guard !latest.id.isEmpty, latest.id == previous.id, latest.str("job_id") == previous.str("job_id"),
                  latest.str("asset_id") == previous.str("asset_id"), !latest.str("asset_id").isEmpty,
                  latest.int("version") >= previous.int("version") else { throw ServiceError("Couldn’t verify this report.") }
            try workspace.store(shown.path,latest)
            record = latest
            let current = customer ? customerReport(latest,evidence) : latest.str("fsm_summary")
            guard latest.int("version") == previous.int("version"), current == text,
                  latest.str("session_id") == previous.str("session_id"), !text.isEmpty else {
                notice = "The report changed. Review the update before copying."
                try await prepareReport()
                return
            }
            copyResult = marker + (copy(current) ? " text copied" : " text available to select")
        }
    }
}

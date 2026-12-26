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
        if !closing {
            let shown = route, original = record
            reportEquipment = [:]
            let unit = try await workspace.reportUnit(original)
            guard shown == route, record.id == original.id, workspace.signedIn, !workspace.updateRequired else { throw CancellationError() }
            if unit.id == record.str("asset_id") { reportEquipment = unit }
        }
        let job = closing ? route.id : record.str("job_id")
        let summary = record.obj("session")
        let active = ["active","concluded"].contains(summary.str("status"))
        let id = closing ? (active ? summary.id : "") : record.str("session_id")
        results = [:]
        guard id.isEmpty || validReportSession(id) else { throw ServiceError("The visit does not match this report.") }
        if let acceptedVisit,closing,acceptedVisit.id == id,acceptedVisit.str("job_id") == job {
            results = acceptedVisit
        } else if !id.isEmpty {
            do {
                let visit = try await workspace.get("/sessions/" + id)
                guard visit.id == id, visit.str("job_id") == job else {
                    throw ServiceError("The visit does not match this report.")
                }
                results = closing ? workspace.displayVisit(keepingSteps(visit,summary)) : workspace.displayVisit(visit,readOnly:true)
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
                fields = reviewed
                try workspace.saveDraft(route.draft,fields:reviewed)
            }
        }
        if !closing { editDeadline = workspace.editAccess(record,route).deadline }
        if route.page == .edit && record.int("version") == route.version && record.str("asset_id") == route.context {
            let saved = fields
            prefill(record)
            originalEdit = fields
            if !saved.isEmpty { fields = saved }
            if fields["_editContext"] == nil { fields["_editContext"] = editContext }
        }
    }

    private var editContext:String {
        ["job_id","session_id","confirmed_by"].map { record.str($0) }.joined(separator:"|")
    }

    var editProblem:String {
        guard route.page == .edit else { return "" }
        if !editFailure.isEmpty { return editFailure }
        if let context = fields["_editContext"],context != editContext {
            return "The original visit changed. Copy your edits before opening the latest report."
        }
        return workspace.editLinkIssue(record,route) ?? ""
    }

    var editChanged:Bool {
        route.page == .edit && !originalEdit.isEmpty && changedReportEdits(originalEdit,fields)
    }

    func leaveEditor() {
        perform { [self] in
            try workspace.saveDraft(route.draft,fields:nil)
            clearForm()
            try await open(reportDestination,replace:true)
        }
    }

    /// Only perform the clipboard write on the same foreground screen. A
    /// different revision is displayed for review and needs a second tap.
    func copyReport(customer:Bool,copy:@escaping @MainActor (String)->Bool) {
        let shown = route, foreground = activity, previous = ReportHandoff(record,evidence)
        guard shown.page == .report, shown.id == previous.id,
              let text = previous.text(customer:customer,offline:workspace.offline) else { return }
        perform { [self] in
            guard activity == foreground, route == shown else { return }
            copyResult = ""
            let marker = customer ? "Customer" : "Office"
            if workspace.offline {
                guard !customer else { return }
                copyResult = marker + (copy(text) ? " notes copied" : " notes available to select")
                return
            }
            let latest:Record
            do { latest = try await workspace.get(shown.path,save:false) }
            catch {
                if route == shown, let issue = error as? ServiceError, [403,404,410].contains(issue.status) {
                    record = [:]
                    results = [:]
                }
                throw error
            }
            guard activity == foreground, route == shown, previous == ReportHandoff(record,evidence) else { return }
            let fresh = ReportHandoff(latest,evidence)
            guard fresh.verifies(previous) else { throw ServiceError("Couldn’t verify this report.") }
            // A later receipt may have arrived while the request was in flight.
            let saved = try workspace.cached(shown.path)
            let local = ReportHandoff(saved,evidence)
            guard local.verifies(previous) else {
                record = [:]
                results = [:]
                throw ServiceError("Couldn’t verify this report.")
            }
            if local != previous {
                record = saved
                notice = "The saved report changed. Review it before copying."
                try await prepareReport()
                return
            }
            try workspace.store(shown.path,latest)
            record = latest
            guard fresh == previous else {
                if customer && fresh.current != true {
                    notice = fresh.current == false ? "Nothing copied. This is an earlier visit." : "Nothing copied. Couldn’t confirm this visit."
                } else { notice = "The report changed. Review the update before copying." }
                try await prepareReport()
                return
            }
            copyResult = marker + (copy(text) ? " text copied" : " text available to select")
        }
    }
}

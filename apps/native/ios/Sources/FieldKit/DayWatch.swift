import Foundation

extension FieldModel {
    var dayAction: DayResume? { workspace.dayResume(dayOrder, dayVisit, dayStage) }

    // The first observed visit can add a shortcut above or below Library.
    var awaitingDayVisit: Bool {
        let visit = dayOrder.obj("session").id
        guard !dayFailed, validReportSession(dayOrder.id), validReportSession(visit) else { return false }
        return dayVisit.id != visit || dayVisit.str("job_id") != dayOrder.id
    }

    func selectDay(_ list: Record) {
        let next = chooseDayJob(list.rows("items"), user.id, workspace.queue, preferredDayJob) ?? [:]
        let summary = next.obj("session")
        let old = dayOrder.obj("session")
        if dayOrder.id != next.id || old.id != summary.id || next.str("asset_id") != dayOrder.str("asset_id")
            || next.int("version") != dayOrder.int("version") || old.str("status") != summary.str("status")
        {
            dayGeneration += 1
            dayVisit = [:]
            dayStage = ""
            dayFailed = false
        } else if summary.int("step_count") > old.int("step_count") {
            dayGeneration += 1
        }
        dayOrder = next
        dayReceipt = next.isEmpty ? workspace.dayReport(list) : nil
        if !next.id.isEmpty { preferredDayJob = next.id }
    }

    func watchDay() async throws {
        let key = dayGeneration
        let account = workspace.epoch
        let id = dayOrder.obj("session").id
        let job = dayOrder.id
        guard validReportSession(id), validReportSession(job) else { return }
        dayFailed = false
        dayStage = ""
        do {
            try await workspace.observeVisit(
                id, job: job, initial: nil,
                progress: { [weak self] stage in
                    guard let self, !Task.isCancelled, key == dayGeneration, account == workspace.epoch else {
                        return
                    }
                    dayStage = stage
                }
            ) { visit in
                guard !Task.isCancelled, key == dayGeneration, account == workspace.epoch else { return }
                dayVisit = visit
            }
        } catch {
            if Task.isCancelled || key != dayGeneration { return }
            dayVisit = [:]
            dayFailed = true
            throw error
        }
    }
}

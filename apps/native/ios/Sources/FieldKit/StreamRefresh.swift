import Foundation

// Keep only the subscription identity while a foreground action owns the form.
// The cache may have merged another receipt or lost access in the meantime.
struct StreamRefresh: Equatable {
    let route: Route
    let epoch: Int

    func advances(_ data: Record, _ visible: Record) -> Bool {
        guard route.page == .visit, !route.id.isEmpty, !route.context.isEmpty,
            visible.id == route.id, visible.str("job_id") == route.context,
            data.id == route.id, data.str("job_id") == route.context,
            let before = visible.rows("events").last?.int("seq"),
            let after = data.rows("events").last?.int("seq")
        else { return false }
        return after > before || after == before && data.str("status") != visible.str("status")
    }

    @MainActor func latest(_ work: Workspace, _ current: Route, _ visible: Record, busy: Bool) throws -> Record? {
        guard !busy, current == route, work.epoch == epoch, work.signedIn, !work.updateRequired,
            awaitingCheck(work.displayVisit(visible))
        else { return nil }
        let saved = try work.cached(route.path)
        return advances(saved, visible) ? saved : nil
    }
}

// A nil result keeps the current timer. Replacing it at the deadline
// could postpone the write indefinitely on a busy main thread.
final class DraftSaveWindow {
    private var deadline: ContinuousClock.Instant?
    private var scheduled: ContinuousClock.Instant?

    func edit(at now: ContinuousClock.Instant) -> ContinuousClock.Instant? {
        if let scheduled, scheduled <= now { return nil }
        let limit = deadline ?? now + .seconds(1)
        let due = min(limit, now + .milliseconds(250))
        guard due != scheduled else { return nil }
        deadline = limit
        scheduled = due
        return due
    }

    func reset() {
        deadline = nil
        scheduled = nil
    }
}

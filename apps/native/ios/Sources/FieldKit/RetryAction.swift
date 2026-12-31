// The server's wait starts on receipt, not at the previous whole second.
struct ActionDelay {
    let seconds: Int
    let start: ContinuousClock.Instant

    func remaining(at now: ContinuousClock.Instant) -> Int {
        let elapsed = max(0, start.duration(to: now).components.seconds)
        return max(0, seconds - Int(elapsed))
    }
}

// Keep the action name visible when several controls share a countdown.
struct RetryAction {
    let label: String
    let enabled: Bool

    init(_ title: String, wait: Int, enabled: Bool = true) {
        label = wait > 0 ? CommonStrings.wait(title, wait) : title
        self.enabled = enabled && wait == 0
    }
}

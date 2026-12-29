/// One queue per sign-in. Only a server deadline survives a restart.
struct ReplaySchedule {
    private(set) var serverUntilMs: Int
    private var localUntilMs = 0
    private var backoffSeconds = 1

    init(serverUntilMs: Int = 0, legacyUntilSeconds: Int = 0) {
        let legacy = min(max(0, legacyUntilSeconds), Int.max / 1_000)
        self.serverUntilMs = serverUntilMs > 0 ? serverUntilMs : legacy * 1_000
    }

    /// The server wait controls the countdown and disables manual retry.
    func retryIn(nowMs: Int) -> Int {
        guard serverUntilMs > nowMs else { return 0 }
        return (serverUntilMs - nowMs - 1) / 1_000 + 1
    }

    func mayStart(nowMs: Int, interrupt: Bool = false) -> Bool {
        nowMs >= serverUntilMs && (interrupt || nowMs >= localUntilMs)
    }

    func isDue(nowMs: Int) -> Bool {
        (serverUntilMs > 0 || localUntilMs > 0) && mayStart(nowMs: nowMs)
    }

    /// Jitter is milliseconds per second, applied after capping the base delay.
    mutating func recordFailure(nowMs: Int, retryAfter: Int = 0, jitter: Int = Int.random(in: -200...200)) {
        localUntilMs = nowMs + backoffSeconds * (1_000 + jitter)
        backoffSeconds = min(60, backoffSeconds * 2)
        if retryAfter > 0 {
            serverUntilMs = max(serverUntilMs, nowMs + retryAfter * 1_000)
        }
    }

    mutating func reset() {
        self = ReplaySchedule()
    }
}

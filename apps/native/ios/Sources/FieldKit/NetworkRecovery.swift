// One foreground observation per sign-in. Startup and resume already refresh.
struct NetworkRecovery {
    private enum State { case healthy, offline, recovered }
    private var state = State.healthy
    private let epoch: Int

    init(epoch: Int) { self.epoch = epoch }

    mutating func observe(online: Bool) {
        if !online { state = .offline }
        else if state == .offline { state = .recovered }
    }

    mutating func take(epoch: Int?, busy: Bool, retryIn: Int) -> Bool {
        guard state == .recovered else { return false }
        // The existing retry countdown owns replay after a server wait.
        guard epoch == self.epoch, retryIn == 0 else {
            state = .healthy
            return false
        }
        guard !busy else { return false }
        state = .healthy
        return true
    }
}

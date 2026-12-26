// Keep the action name visible when several controls share a countdown.
struct RetryAction {
    let label: String
    let enabled: Bool

    init(_ title: String, wait: Int, enabled: Bool = true) {
        label = wait > 0 ? "\(title) in \(wait) s" : title
        self.enabled = enabled && wait == 0
    }
}

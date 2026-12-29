enum SearchStrings {
    static let mine = "My work"
    static let allJobs = "All jobs"
    static let hint = "Search by site, address, work order, issue, make, model or serial."
    static let limit = "Use 201 characters or fewer."
    static let savedVisits = "Saved visits only"
    static let savedJobs = "Saved jobs"
    static let checkingVisits = "Checking visits…"
    static let checkingJobs = "Checking jobs…"
    static let noSavedVisits = "No saved visits. Reconnect to check History."
    static let noHistory = "No completed or cancelled jobs."
    static let offlineEmpty = "No saved matches. Reconnect to search all jobs."
    static let noResults = "No matching jobs. Try a shorter search."
    static let checkUpdates = "Check for updates"

    static func checking(_ title: String) -> String {
        "\(title) · Checking…"
    }

    static func matches(_ count: Int, more: Bool) -> String {
        if more { return "\(count)+ matches" }
        return count == 1 ? "1 match" : "\(count) matches"
    }

    static func visits(_ count: Int, more: Bool) -> String {
        if more { return "\(count)+ visits" }
        return count == 1 ? "1 visit" : "\(count) visits"
    }
}

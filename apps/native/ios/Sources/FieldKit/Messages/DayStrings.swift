enum DayStrings {
    static let reviewSync = "Review sync"
    static let reviewStop = "Review safety stop"
    static let continueRepair = "Continue repair"
    static let resumeReading = "Resume reading"
    static let reviewConclusion = "Review conclusion"
    static let continueVisit = "Continue visit"
    static let draft = "Draft"
    static let savedJob = "Saved job"
    static let savedUnit = "Saved unit"
    static let savedVisit = "Saved visit"
    static let savedLog = "Saved log"
    static let assignedToYou = "Assigned to you"
    static let otherTechnician = "Assigned to another technician"
    static let todayReport = "Today’s report"
    static let inProgress = "In progress"
    static let openAssigned = "Open assigned work order"
    static let safetyStop = "Safety stop. Consult your lead."
    static let openDiagnosis = "Open the diagnosis"
    static let visitUnavailable = "Visit details unavailable."
    static let retryVisit = "Retry visit"
    static let reconnect = "Reconnect to load more jobs."
    static let unavailable = "Couldn’t check your workday. Try again."
    static let checkingSaved = "Checking saved jobs"
    static let title = "Your day"
    static let openProfile = "Open profile"
    static let reviewEarlier = "Review earlier work"
    static let earlierVersion = "Earlier version of DuctDelta"
    static let showingSaved = "Showing saved jobs."
    static let noSaved = "No jobs saved on this phone"
    static let empty = "No visits scheduled"
    static let emptyOffline = "Reconnect to check assignments or start a new job offline."
    static let tryAgain = "Refresh to check for assignments."
    static let refresh = "Refresh schedule"
    static let openJobs = "Open jobs"
    static let recent = "Recently finished"
    static let chooseJob = "Choose job"
    static let closeList = "Close job list"

    static func manual(_ status: String) -> String {
        "Manual · \(status)"
    }

    static func jobs(_ count: Int) -> String {
        count == 1 ? "1 job" : "\(count) jobs"
    }

    static func assigned(_ name: String) -> String {
        "Assigned to \(name)"
    }

    static func inactive(_ name: String) -> String {
        "Assigned to \(name) (inactive)"
    }

    static func group(_ label: String, _ count: Int) -> String {
        "\(label)   /   \(count)"
    }
}

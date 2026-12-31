enum CommonStrings {
    static let tryAgain = "Try again"
    static let cancel = "Cancel"
    static let site = "Site"
    static let answer = "Answer"
    static let decision = "Decision"
    static let reason = "Reason"
    static let work = "Work completed"
    static let reading = "Reading"
    static let serviceResult = "Service result"
    static let review = "Needs review"
    static let notes = "Service notes"
    static let faults = "Fault codes"
    static let done = "Done"
    static let noSpace = "Couldn’t save your changes. Free some space and try again."
    static let transcribing = "Transcribing recording"
    static let checkDirectory = "Check the directory and try again."
    static let offlineSearch = "Reconnect to load more results or search the saved list again."
    static let openSync = "Opens Sync to review changes"
    static let saved = "Saved"
    static let retry = "Retry"
    static let retryDraft = "Retry saving draft"
    static let retrySaving = "Retry draft"
    static let checkingPlan = "Checking the office plan…"
    static let loading = "Loading"
    static let cancelScan = "Cancel scan"
    static let stopSending = "Stop sending"
    static let hideKeyboard = "Hide keyboard"
    static let back = "Back"
    static let visit = "Visit"
    static let refresh = "Refresh"
    static let offline = "Offline"
    static let clearSearch = "Clear search"
    static let checkingUpdates = "Checking for updates…"
    static let unsupported = "Remove the unsupported character."
    static let tooLong = "Use up to 2,000 characters."
    static let connection = "No connection. Check your network and try again."
    static let actionFailed = "Couldn’t complete this action. Check your entries and try again."
    static let copied = "Copied"
    static let showMore = "Show more"
    static let previous = "Previous"
    static let next = "Next"
    static let sessionEnded = "Your session ended. Sign in again to access your work."
    static let noAccess = "You no longer have access to this record."
    static let gone = "This record is no longer available."
    static let changed = "This record changed. Review the latest version before trying again."
    static let slowDown = "Too many requests. Wait a moment before trying again."
    static let serviceUnavailable = "The service is temporarily unavailable."
    static let checkEntries = "Check your entries and try again."
    static let accessChanged = "Access changed while loading. Refresh to check again."
    static let listUnreadable = "The list could not be read."
    static let checkList = "Check this list and try again."
    static let wrongVisit = "This record does not match the requested visit."
    static let checkWork = "Check access to this work order."
    static let checkChanged = "The check changed. Return to the visit."
    static let expanded = "Expanded"
    static let collapsed = "Collapsed"
    static let goBack = "Go back"
    static let tooLarge = "This response is too large to open on the phone."
    static let invalidUpload = "Invalid upload details."
    static let retrySecond = "Try again in 1 second."
    static let actionPaused = "Try again when the countdown ends."
    static let serverAddress = "Check the server address in this build."
    static let unexpected = "Unexpected server response."
    static let mediaAddress = "Invalid media address."
    static let localError = "Could not open your saved work."

    static func position(_ index: Int, _ total: Int) -> String {
        "\(index) of \(total)"
    }

    static func limit(_ limit: Int) -> String {
        "Use \(limit) characters or fewer."
    }

    static func retryIn(_ seconds: Int) -> String {
        "Retry in \(seconds) s"
    }

    static func enter(_ field: String) -> String {
        "Enter \(field)."
    }

    static func wait(_ action: String, _ seconds: Int) -> String {
        "\(action) in \(seconds) s"
    }

    static func retrySeconds(_ seconds: Int) -> String {
        "Try again in \(seconds) seconds."
    }

    static func savedAt(_ time: String) -> String {
        "Saved \(time)"
    }
}

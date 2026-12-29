extension Page {
    var title: String {
        switch self {
        case .day: return "Day"
        case .library: return "Library"
        case .profile: return "Profile"
        case .new: return "New job"
        case .find: return "Find a job"
        case .history: return "History"
        case .job: return "Work order"
        case .unit: return "Equipment"
        case .identify: return "Identify unit"
        case .start: return "Start diagnosis"
        case .visit: return "Diagnosis"
        case .repair: return "Repair report"
        case .plan: return "Follow-up"
        case .report: return "Service report"
        case .document: return "Manual page"
        case .sync: return "Sync"
        case .devices: return "Signed-in devices"
        case .drafts: return "Saved drafts"
        case .help: return "Ask a lead"
        case .inbox: return "Lead inbox"
        case .reply: return "Visit question"
        case .evidence: return "Visit evidence"
        case .log: return "Visit log"
        case .correct: return "Unsent report"
        case .account: return "App details"
        case .signOut: return "Sign out"
        case .reading: return "Meter reading"
        case .edit: return "Edit report"
        }
    }
}

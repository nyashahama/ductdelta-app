extension Route {
    // Diagnosis start and photo review have their own attachment choices.
    var canReviewFailedDraft: Bool { [.new, .repair, .edit, .reading, .visit].contains(page) }
}

struct DraftExit: Equatable {
    let route: Route
    let fields: [String: String]
    let epoch: Int

    func matches(_ current: Route, _ values: [String: String], epoch generation: Int) -> Bool {
        route.canReviewFailedDraft && route == current && epoch == generation && fields == values
    }
}

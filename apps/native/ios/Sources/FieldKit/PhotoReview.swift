import Foundation

enum PhotoPurpose: Hashable {
    case issue, nameplate
    case visit(VisitCapture)

    var isVisitNote: Bool {
        if case .visit(let source) = self { return source.seq == nil }
        return false
    }
}

struct PhotoScope: Hashable {
    let epoch: Int
    let route: Route
    let purpose: PhotoPurpose

    fileprivate var valid: Bool {
        switch purpose {
        case .issue: return route.page == .start
        case .nameplate: return route.page == .identify
        case .visit(let source):
            return route.page == .visit && epoch == source.visit.epoch && route.id == source.visit.id
                && route.context == source.visit.job && (source.seq.map { $0 > 0 } ?? true)
        }
    }
}

extension PhotoScope {
    // The picker outlives its launching control. Rebuild its destination
    // from current permissions, even for visits without a unit snapshot.
    func currentDestination(_ job: Record, _ session: Record, _ user: String, _ queue: [Record]) -> VisitCapture? {
        guard case .visit(let source) = purpose,
            let target = visitTools(route, job, session, user, queue, epoch)
        else { return nil }
        if let seq = source.seq {
            guard job.obj("session").str("status") == "active", session.str("status") == "active",
                !missingStep(session), let card = currentCard(session),
                card.int("seq") == seq, card.str("kind") == "inspect"
            else { return nil }
        }
        return VisitCapture(target, session, source.seq)
    }
}

/// One in-memory capture, from launching the picker through saving the preview.
struct PhotoReview: Equatable {
    let token: UUID?
    let scope: PhotoScope?
    let preview: Data?
    var pending: Bool { token != nil }
    var purpose: PhotoPurpose? { scope?.purpose }
    var hasPreview: Bool { preview != nil }

    init() {
        token = nil
        scope = nil
        preview = nil
    }

    private init(_ token: UUID, _ scope: PhotoScope, _ preview: Data?) {
        self.token = token
        self.scope = scope
        self.preview = preview
    }

    func begin(_ scope: PhotoScope) -> PhotoReview {
        guard !pending, scope.valid else { return self }
        return PhotoReview(UUID(), scope, nil)
    }

    func matches(_ token: UUID, _ scope: PhotoScope) -> Bool {
        self.token == token && self.scope == scope
    }

    func complete(_ token: UUID, _ scope: PhotoScope, _ bytes: Data?) -> PhotoReview {
        guard matches(token, scope), !hasPreview else { return self }
        guard let bytes, !bytes.isEmpty else { return PhotoReview() }
        return PhotoReview(token, scope, bytes)
    }

    /// Check the current card again on every retry. Discard only after a successful local write.
    func bytesForUse(_ token: UUID, _ scope: PhotoScope, _ current: VisitCapture? = nil) -> Data? {
        guard matches(token, scope) else { return nil }
        if case .visit(let source) = scope.purpose, source != current { return nil }
        return preview
    }

    func discard(_ token: UUID, _ scope: PhotoScope) -> PhotoReview {
        matches(token, scope) ? PhotoReview() : self
    }
}

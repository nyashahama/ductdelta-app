import Foundation

enum PhotoPurpose: Hashable {
    case issue, nameplate, visitNote
    case inspect(Int)
}

struct PhotoScope: Hashable {
    let epoch: Int
    let route: Route
    let purpose: PhotoPurpose

    fileprivate var valid: Bool {
        switch purpose {
        case .issue: return route.page == .start
        case .nameplate: return route.page == .identify
        case .visitNote: return route.page == .visit
        case .inspect(let seq): return route.page == .visit && seq > 0
        }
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
    func bytesForUse(_ token: UUID, _ scope: PhotoScope, _ card: Record? = nil) -> Data? {
        guard matches(token, scope) else { return nil }
        if case .inspect(let seq) = scope.purpose {
            guard card?.str("kind") == "inspect", card?.int("seq") == seq else { return nil }
        }
        return preview
    }

    func discard(_ token: UUID, _ scope: PhotoScope) -> PhotoReview {
        matches(token, scope) ? PhotoReview() : self
    }
}

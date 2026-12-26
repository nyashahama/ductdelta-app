import Foundation

// The confirmation belongs to an exact account, sign-in and saved edit.
// A later change or receipt must invalidate the prompt, even on the same job.
struct DraftRemoval: Hashable {
    let key: String
    fileprivate let scope: String
    fileprivate let epoch: Int
    fileprivate let snapshot: Data
}

extension Workspace {
    func draftRemoval(_ key: String) -> DraftRemoval? {
        guard signedIn, !updateRequired, let value = drafts[key], let scope = profileScope(origin, profile),
            let bytes = try? JSONSerialization.data(withJSONObject: [value], options: .sortedKeys)
        else { return nil }
        return DraftRemoval(key: key, scope: scope, epoch: epoch, snapshot: bytes)
    }

    func discardDraft(_ review: DraftRemoval) throws {
        try expireIfNeeded()
        guard draftRemoval(review.key) == review else {
            throw ServiceError("The draft changed. Check the saved copy before discarding it.")
        }
        try saveDraft(review.key, fields: nil)
    }
}

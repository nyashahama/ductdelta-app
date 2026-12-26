package com.ductdelta.mobile

import org.json.JSONArray

// The confirmation belongs to an exact account, sign-in and saved edit.
// A later change or receipt must invalidate the prompt, even on the same job.
data class DraftRemoval(
    val key: String,
    private val scope: String,
    private val epoch: Long,
    private val snapshot: String,
) {
    override fun toString() = "DraftRemoval"
}

fun Workspace.draftRemoval(key: String): DraftRemoval? {
    if (!signedIn || updateRequired || !drafts.has(key)) return null
    val snapshot = JSONArray().put(drafts.opt(key)).toString()
    return DraftRemoval(key, profileScope(origin, profile), epoch, snapshot)
}

fun Workspace.discardDraft(review: DraftRemoval) {
    expireIfNeeded()
    if (draftRemoval(review.key) != review)
        throw ServiceError(0, "The draft changed. Check the saved copy before discarding it.")
    saveDraft(review.key, null)
}

package com.ductdelta.mobile

import java.util.UUID

sealed interface PhotoPurpose {
    data object Issue : PhotoPurpose

    data object Nameplate : PhotoPurpose

    data object VisitNote : PhotoPurpose

    data class Inspect(val seq: Int) : PhotoPurpose
}

data class PhotoScope(val epoch: Long, val route: Route, val purpose: PhotoPurpose) {
    internal val valid: Boolean
        get() =
            when (purpose) {
                PhotoPurpose.Issue -> route.page == Page.START
                PhotoPurpose.Nameplate -> route.page == Page.IDENTIFY
                PhotoPurpose.VisitNote -> route.page == Page.VISIT
                is PhotoPurpose.Inspect -> route.page == Page.VISIT && purpose.seq > 0
            }
}

/** One in-memory capture, from launching the picker through saving the preview. */
class PhotoReview
private constructor(val token: UUID?, val scope: PhotoScope?, private val bytes: ByteArray?) {
    constructor() : this(null, null, null)

    val pending
        get() = token != null

    val purpose
        get() = scope?.purpose

    val hasPreview
        get() = bytes != null

    val preview
        get() = bytes?.copyOf()

    fun begin(scope: PhotoScope): PhotoReview {
        if (pending || !scope.valid) return this
        return PhotoReview(UUID.randomUUID(), scope, null)
    }

    fun matches(token: UUID, scope: PhotoScope) = this.token == token && this.scope == scope

    fun complete(token: UUID, scope: PhotoScope, bytes: ByteArray?): PhotoReview {
        if (!matches(token, scope) || hasPreview) return this
        if (bytes == null || bytes.isEmpty()) return PhotoReview()
        return PhotoReview(token, scope, bytes.copyOf())
    }

    /** Check the current card again on every retry. Discard only after a successful local write. */
    fun bytesForUse(token: UUID, scope: PhotoScope, card: Record? = null): ByteArray? {
        if (!matches(token, scope)) return null
        val purpose = scope.purpose
        if (
            purpose is PhotoPurpose.Inspect &&
                (card?.str("kind") != "inspect" || card.int("seq") != purpose.seq)
        )
            return null
        return preview
    }

    fun discard(token: UUID, scope: PhotoScope) = if (matches(token, scope)) PhotoReview() else this
}

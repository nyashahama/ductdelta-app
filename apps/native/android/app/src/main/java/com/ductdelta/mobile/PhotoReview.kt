package com.ductdelta.mobile

import java.util.UUID

sealed interface PhotoPurpose {
    data object Issue : PhotoPurpose

    data object Nameplate : PhotoPurpose

    data class Visit(val source: VisitCapture) : PhotoPurpose

    val isVisitNote: Boolean
        get() = this is Visit && source.seq == null
}

data class PhotoScope(val epoch: Long, val route: Route, val purpose: PhotoPurpose) {
    internal val valid: Boolean
        get() =
            when (purpose) {
                PhotoPurpose.Issue -> route.page == Page.START
                PhotoPurpose.Nameplate -> route.page == Page.IDENTIFY
                is PhotoPurpose.Visit ->
                    route.page == Page.VISIT &&
                        epoch == purpose.source.visit.epoch &&
                        route.id == purpose.source.visit.id &&
                        route.context == purpose.source.visit.job &&
                        (purpose.source.seq == null || purpose.source.seq > 0)
            }

    // The picker outlives its launching control. Rebuild its destination
    // from current permissions, even for visits without a unit snapshot.
    fun currentDestination(
        job: Record,
        session: Record,
        user: String,
        queue: List<Record>,
    ): VisitCapture? {
        val source = (purpose as? PhotoPurpose.Visit)?.source ?: return null
        val target = visitTools(route, job, session, user, queue, epoch) ?: return null
        val seq = source.seq
        if (seq != null) {
            val card = currentCard(session)
            if (
                job.obj("session").str("status") != "active" ||
                    session.str("status") != "active" ||
                    missingStep(session) ||
                    card?.int("seq") != seq ||
                    card.str("kind") != "inspect"
            )
                return null
        }
        return visitCapture(target, session, seq)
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
    fun bytesForUse(token: UUID, scope: PhotoScope, current: VisitCapture? = null): ByteArray? {
        if (!matches(token, scope)) return null
        val purpose = scope.purpose
        if (purpose is PhotoPurpose.Visit && purpose.source != current) return null
        return preview
    }

    fun discard(token: UUID, scope: PhotoScope) = if (matches(token, scope)) PhotoReview() else this
}

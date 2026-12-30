package com.ductdelta.mobile

// Diagnosis start and photo review have their own attachment choices.
val Route.canReviewFailedDraft: Boolean
    get() =
        when (page) {
            Page.NEW, Page.REPAIR, Page.EDIT, Page.READING, Page.VISIT -> true
            else -> false
        }

data class DraftExit(val route: Route, val fields: Map<String, String>, val epoch: Long) {
    fun matches(current: Route, values: Map<String, String>, generation: Long) =
        route.canReviewFailedDraft && route == current && epoch == generation && fields == values
}

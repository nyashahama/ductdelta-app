package com.ductdelta.mobile

enum class ReportAction {
    HIDDEN,
    DONE,
    WAITING,
    SAVE,
    CLOSE,
}

// The footer lives outside the scrolling form. Tie its availability to the
// loaded equipment and revision so it cannot outlive the editable report.
fun reportAction(
    route: Route,
    data: Record,
    ready: Boolean,
    issue: String,
    changed: Boolean,
    wait: Int,
): ReportAction {
    if (
        route.id.isBlank() ||
            data.id != route.id ||
            route.context.isBlank() ||
            data.str("asset_id") != route.context ||
            data.int("version") != route.version
    )
        return ReportAction.HIDDEN
    if (route.page == Page.REPAIR) return if (ready) ReportAction.CLOSE else ReportAction.HIDDEN
    if (route.page != Page.EDIT || issue.isNotEmpty()) return ReportAction.HIDDEN
    if (!changed) return ReportAction.DONE
    return if (wait > 0) ReportAction.WAITING else ReportAction.SAVE
}

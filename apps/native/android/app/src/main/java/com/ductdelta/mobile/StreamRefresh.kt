package com.ductdelta.mobile

// Keep only the subscription identity while a foreground action owns the form.
// The cache may have merged another receipt or lost access in the meantime.
data class StreamRefresh(val route: Route, val epoch: Long) {
    fun advances(data: Record, visible: Record): Boolean {
        if (
            route.page != Page.VISIT ||
                route.id.isEmpty() ||
                route.context.isEmpty() ||
                visible.id != route.id ||
                visible.str("job_id") != route.context ||
                data.id != route.id ||
                data.str("job_id") != route.context
        )
            return false
        val before = visible.rows("events").lastOrNull()?.int("seq") ?: return false
        val after = data.rows("events").lastOrNull()?.int("seq") ?: return false
        return after > before || after == before && data.str("status") != visible.str("status")
    }

    fun latest(work: Workspace, current: Route, visible: Record, busy: Boolean): Record? {
        if (
            busy ||
                current != route ||
                work.epoch != epoch ||
                !work.signedIn ||
                work.updateRequired ||
                !awaitingCheck(work.displayVisit(visible))
        )
            return null
        return work.cached(route.path).takeIf { advances(it, visible) }
    }
}

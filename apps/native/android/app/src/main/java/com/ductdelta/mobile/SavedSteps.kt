package com.ductdelta.mobile

// A card's event sequence includes photos, notes and answers. Display
// the technician's step number and keep the sequence as the storage key.
fun savedStep(route: Route, draft: Record, session: Record): Record? {
    if (
        route.page != Page.READING ||
            route.version <= 0 ||
            route.context.isEmpty() ||
            session.id != route.id ||
            session.str("job_id") != route.context
    )
        return null
    val event = session.rows("events").firstOrNull { it.int("seq") == route.version } ?: return null
    val card = reviewedCard(event) ?: return null
    if (
        card.str("kind") != "test" ||
            convertReading(0.0, draft.str("unit"), card.obj("expected").str("unit")) == null
    )
        return null
    return card
}

fun orderedDraftKeys(drafts: Record): List<String> =
    drafts
        .keys()
        .asSequence()
        .map { key ->
            val route = Route.fromDraft(key)
            if (route?.page == Page.READING && route.draft == key)
                Triple(route.copy(version = 0).draft, route.version, key)
            else Triple(key, 0, key)
        }
        .sortedWith(compareBy({ it.first }, { it.second }, { it.third }))
        .map { it.third }
        .toList()

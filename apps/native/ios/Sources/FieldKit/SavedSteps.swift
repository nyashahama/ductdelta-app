import Foundation

/// A card's event sequence includes photos, notes and answers. Display
/// the technician's step number and keep the sequence as the storage key.
func savedStep(_ route: Route, _ draft: Record, _ session: Record) -> Record? {
    guard route.page == .reading, route.version > 0, !route.context.isEmpty,
        session.id == route.id, session.str("job_id") == route.context,
        let event = session.rows("events").first(where: { $0.int("seq") == route.version }),
        let card = reviewedCard(event), card.str("kind") == "test",
        convertReading(0, draft.str("unit"), card.obj("expected").str("unit")) != nil
    else { return nil }
    return card
}

func orderedDraftKeys(_ drafts: Record) -> [String] {
    orderedDraftKeys(Array(drafts.keys))
}

// Compare step sequences and work order versions numerically, including 9 to 10.
func orderedDraftKeys(_ keys: [String]) -> [String] {
    keys.map { key -> (String, Int, String) in
        guard let route = Route(draft: key), route.draft == key else { return (key, 0, key) }
        return (Route(route.page, route.id, route.context).draft, route.version, key)
    }.sorted { $0 < $1 }.map { $0.2 }
}

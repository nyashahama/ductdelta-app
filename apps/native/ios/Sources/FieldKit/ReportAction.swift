enum ReportAction {
    case hidden, done, waiting, save, close
}

// The footer lives outside the scrolling form. Tie its availability to the
// loaded equipment and revision so it cannot outlive the editable report.
func reportAction(_ route: Route, _ data: Record, ready: Bool, issue: String, changed: Bool, wait: Int)
    -> ReportAction
{
    guard !route.id.isEmpty, data.id == route.id, !route.context.isEmpty, data.str("asset_id") == route.context,
        data.int("version") == route.version
    else { return .hidden }
    if route.page == .repair { return ready ? .close : .hidden }
    guard route.page == .edit, issue.isEmpty else { return .hidden }
    if !changed { return .done }
    return wait > 0 ? .waiting : .save
}

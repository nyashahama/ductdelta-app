enum ManualStrings {
    static let noText = "No text saved"
    static let textSaved = "Text saved"
    static let scanSaved = "Scan saved"
    static let scanOnline = "Scan needs a connection"
    static let askLead = "Ask your lead to add the manual or check the model match."
    static let upload = "Upload a manual"
    static let signIn = "Sign in separately in your browser"
    static let cannotUpload = "Couldn’t open the upload page."
    static let contact = "Find the manual contact"
    static let checking = "Checking unit references…"
    static let matchChanged = "The manual match has changed. Check this unit before using its references."
    static let refresh = "Refresh unit"
    static let references = "Unit references"
    static let searchingSaved = "Searching this saved manual"
    static let removed = "This manual is no longer saved."
    static let searchAll = "Search all manuals"
    static let searchTitle = "Search manuals"
    static let hint = "Fault code, part or keyword"
    static let pageType = "Page type"
    static let search = "Search"
    static let limit = "Use up to 300 characters for a manual search."
    static let reconnect = "Reconnect and retry to check access to these references."
    static let results = "Search results"
    static let noResults = "No matching references. Try another code or keyword."
    static let recentText = "Showing recently opened text. Reconnect to check for updates and diagrams."
    static let savedText = "Showing the last saved copy. Reconnect to check for updates."
    static let scanUnavailable = "This scan needs a connection."
    static let previousPage = "Previous page"
    static let nextPage = "Next page"
    static let stale = "Couldn’t refresh these manuals. Saved copies may be out of date."
    static let updating = "Updating unit references…"
    static let retryDownload = "Retry download"
    static let update = "Update references"
    static let allModels = "All models"
    static let hideFilters = "Hide filters"
    static let filterByEquipment = "Filter by equipment"
    static let modelHint = "Make or model"
    static let family = "Manufacturer and family"
    static let findModel = "Find model"
    static let savedPages = "View saved pages"
    static let open = "Open manual"
    static let allSaved = "All saved manuals"
    static let manual = "Manual"
    static let goToPage = "Go to page"
    static let pageNumber = "Page number"
    static let openPage = "Open page"
    static let saved = "Saved on this phone"
    static let emptyModel = "No pages saved for this model. Connect to update its references."
    static let downloading = "Downloading unit references…"
    static let noReferences = "No pages saved on this phone. Connect to download references from a linked unit."
    static let processing = "A manual is processing. Check again when it’s ready."
    static let noManuals = "Your company hasn’t added manuals yet."
    static let noPages = "No pages saved on this phone. Search online or open a unit to save its manual."
    static let pageMissing = "That page is not saved in this manual."
    static let noSavedMatches = "No saved matches. Search online or try another keyword."
    static let noMatch = "No matching pages in this manual."
    static let checkingSaved = "Checking saved pages…"
    static let wrongPages =
        "These references don't match the unit or source pages. Refresh the unit and try again."
    static let allTypes = "All page types"
    static let wiring = "Wiring"
    static let parts = "Parts"
    static let serviceProcedure = "Service procedure"
    static let specs = "Specifications"
    static let unitManual = "Unit manual"
    static let refreshMatch = "The manual match changed. Refresh this unit."
    static let checkPage = "Check the source page and try again."
    static let reopen = "Reopen the manual page to check the scan."
    static let noMatchForUnit = "No matching manual"
    static let checkMatch = "Check manual match"
    static let none = "No pages saved"
    static let partialText = "Some text saved"
    static let textAndScans = "Text and scans saved"
    static let scansSaved = "Scans saved"
    static let scansOffline = "Scans need a connection"

    static func textCount(_ saved: Int, _ total: Int) -> String {
        "Text saved for \(saved) of \(total)"
    }

    static func scanCount(_ saved: Int, _ total: Int) -> String {
        "\(saved) of \(total) scans saved"
    }

    static func pages(_ count: Int) -> String {
        count == 1 ? "1 page" : "\(count) pages"
    }

    static func page(_ number: Int) -> String {
        "Page \(number)"
    }

    static func textAnd(_ scanStatus: String) -> String {
        "Text saved · \(scanStatus)"
    }

    static func ask(_ name: String) -> String {
        "Ask \(name) to add the manual or check the model match."
    }
}

import Foundation

#if canImport(SwiftUI)
import Observation
#endif

/// Isolate every response by login generation, including late media and sync replies.
#if canImport(SwiftUI)
@Observable
#endif
@MainActor
final class Workspace {
    let origin: String
    private let api: Transport
    private let storage: Storage
    private let earlier: EarlierSource?
    private var retiring: Record = [:]
    private var checkedEarlier = false
    private(set) var unscopedEarlier = false
    var earlierClear: Bool {
        earlier == nil || checkedEarlier && previous == nil && moveProblem.isEmpty && !unscopedEarlier
    }
    private(set) var previous: EarlierWork?
    private(set) var moveProblem = ""
    private(set) var profile: Record = [:]
    private(set) var queue: [Record] = []
    private var holds = Set<String>()
    private(set) var drafts: Record = [:]
    private(set) var offline = false
    private(set) var updateRequired = false
    private(set) var updateWork: UpdateWork?
    private var replay = ReplaySchedule()
    private var checkingConnection = false
    private var accountRead = 0
    private var nowMs: Int { Int(Date().timeIntervalSince1970 * 1000) }
    private(set) var lastSync = ""
    func retryIn() -> Int { replay.retryIn(nowMs: nowMs) }
    var replayDue: Bool {
        guard !syncing, signedIn, !updateRequired, replay.mayStart(nowMs: nowMs), !queue.isEmpty else {
            return false
        }
        let waiting = sendable(queue)
        return !waiting.isEmpty
            && (replay.isDue(nowMs: nowMs) || waiting.contains { $0.str("path").hasSuffix("/abandon") })
    }
    var canPoll: Bool { !syncing && !updateRequired && replay.mayStart(nowMs: nowMs) }
    private var reads: ReadCache?
    private(set) var manuals = ManualShelf()
    private(set) var epoch = 0
    private var syncing = false
    private var scope: String { profileScope(origin, profile) ?? "" }
    private var work: String { scope + "\nwork" }
    private var cache: String { scope + "\ncache" }
    private var token: String { profile.str("token") }
    var signedIn: Bool { !token.isEmpty }

    init(origin: String, api: Transport, storage: Storage, earlier: EarlierSource? = nil) {
        self.earlier = earlier
        self.origin = origin
        self.api = api
        self.storage = storage
    }

    var beforeExpiry: (() -> Void)?
    private var pendingCleanup = ""
    var cleanupRequired: Bool { !pendingCleanup.isEmpty }
    private(set) var serverChanged = false

    // Storage hashes path components. Keep only random installation-local
    // labels in the index so a signed-out launch never needs to open a journal
    // or retrieve an earlier account or server address.
    private func recoveryLabel(_ key: String) throws -> String {
        let saved = try storage.record(key).id
        if !saved.isEmpty { return saved }
        let label = UUID().uuidString
        try storage.save(key, ["id": label])
        return label
    }

    private func otherServerWork() throws -> Bool {
        let index = try storage.record("pendingServers")
        if !index.isEmpty {
            let here = try storage.record("serverLabel\n" + origin).id
            if index.values.contains(where: { ($0 as? String) != here }) { return true }
        }
        return (try? earlier?.hasOtherServerWork(origin)) == true
    }

    // The cleanup marker already names the original scope. Rebuild its
    // entry before clearing anything, including when retrying after a crash.
    private func updateRecovery(_ directory: String) throws -> Bool {
        let owner = String(directory.prefix { $0 != "\n" })
        let issuer = String(owner.prefix { $0 != "|" })
        let retaining = directory == owner + "\ncache"
        let state = retaining ? try storage.record(owner + "\nwork") : [:]
        let key = owner + "\nrecoveryLabel"
        var index = try storage.record("pendingServers")
        if !state.rows("queue").isEmpty || !state.obj("drafts").isEmpty {
            let label = try recoveryLabel(key)
            index[label] = try recoveryLabel("serverLabel\n" + issuer)
            try storage.save("pendingServers", index)
        } else if !index.isEmpty {
            let label = try storage.record(key).id
            if index.removeValue(forKey: label) != nil { try storage.save("pendingServers", index) }
        }
        if issuer != origin { try storage.write("proof", nil) }
        return retaining && !issuer.isEmpty && issuer != origin
    }

    // A failed Keychain update must not make a signed-out account current
    // on restart. On repeated failure use a separate installation-local marker.
    private func clearAccount(_ directory: String) throws {
        guard !directory.isEmpty else { return }
        pendingCleanup = directory
        let marker: Record = ["cleanup": directory]
        do { try storage.save("credentials", marker) } catch {
            do { try storage.save("credentials", marker) } catch {
                do { try storage.save("removal", marker) } catch {
                    try? storage.write("credentials", nil)
                    throw error
                }
            }
        }
        let changed = try updateRecovery(directory)
        try storage.clear(directory)
        try storage.write("credentials", nil)
        try storage.write("removal", nil)
        pendingCleanup = ""
        serverChanged = changed || (try? earlier?.hasOtherServerWork(origin)) == true
    }

    func restore() throws {
        let backup = try storage.record("removal").str("cleanup")
        if cleanupRequired || !backup.isEmpty {
            try clearAccount(pendingCleanup.fallback(backup))
            return
        }
        let saved = try storage.record("credentials")
        if !saved.str("cleanup").isEmpty {
            try clearAccount(saved.str("cleanup"))
            return
        }
        guard !saved.isEmpty else {
            serverChanged = try otherServerWork()
            return
        }
        guard validSession(origin, saved) else {
            let issuer = saved.str("origin").fallback(origin)
            if let old = profileScope(issuer, saved) {
                try clearAccount(old + "\ncache")
            } else {
                if issuer != origin { try storage.write("proof", nil) }
                try storage.write("credentials", nil)
                serverChanged = issuer != origin
            }
            return
        }
        try activate(saved)
    }

    private func activate(_ account: Record) throws {
        guard let directory = profileScope(origin, account) else { throw ServiceError(AccountStrings.invalid) }
        let state = try storage.record(directory + "\nwork")
        try storage.save("credentials", account)
        serverChanged = false
        epoch += 1
        replay = ReplaySchedule(serverUntilMs: state.int("retry_at_ms"), legacyUntilSeconds: state.int("retry_at"))
        lastSync = state.str("last_sync")
        queue = state.rows("queue")
        holds = Set(state.strings("safety_holds"))
        drafts = state.obj("drafts")
        retiring = state.obj("retiring")
        previous = nil
        moveProblem = ""
        checkedEarlier = retiring.isEmpty && earlier?.confirmedAbsent == true
        unscopedEarlier = false
        manuals.close()
        reads?.close()
        reads = ReadCache(storage, directory + "\ncache", account.obj("user").id)
        manuals = ManualShelf(ManualStore(storage, directory + "\ncache\nlibrary"))
        profile = account
        updateRequired = account.str("retired_version") == appVersion
        updateWork = updateRequired ? verifiedUpdateWork(state, queue, drafts) : nil
        offline = false
    }

    private func end(discard: Bool) throws {
        guard signedIn else { return }
        if !discard { beforeExpiry?() }
        let directory = discard ? scope : cache
        epoch += 1
        manuals.close()
        reads?.close()
        reads = nil
        manuals = ManualShelf()
        profile = [:]
        updateRequired = false
        updateWork = nil
        replay.reset()
        lastSync = ""
        queue = []
        holds = []
        drafts = [:]
        previous = nil
        retiring = [:]
        moveProblem = ""
        checkedEarlier = false
        unscopedEarlier = false
        offline = false
        try clearAccount(directory)
    }

    func expireIfNeeded() throws {
        if signedIn && !validSession(origin, profile) { try end(discard: false) }
    }

    func signOut() async throws -> Bool {
        let previous = token
        do { try end(discard: true) } catch {
            _ = try? await sendWithRetry(epoch, "/auth/sign-out", "POST", previous, nil, "", 0)
            throw error
        }
        do {
            _ = try await sendWithRetry(epoch, "/auth/sign-out", "POST", previous, nil, "", 0)
            return true
        } catch let issue as ServiceError { return issue.status == 401 } catch { return false }
    }

    func authenticate(_ email: String, code: String = "") async throws {
        guard !cleanupRequired else { throw ServiceError(AccountStrings.previous) }
        let proof = try storage.record("proof")
        var body: Record = ["email": email]
        if proof.str("origin") == origin && proof.str("email") == email && !proof.str("device_proof").isEmpty {
            body["device_proof"] = proof.str("device_proof")
        }
        if code.isEmpty {
            _ = try await request("/auth/email/start", method: "POST", body: body, anonymous: true)
            return
        }
        body["client"] = "mobile"
        body["code"] = code
        var account = try await request("/auth/email/verify", method: "POST", body: body, anonymous: true)
        account["origin"] = origin
        guard validSession(origin, account), account.obj("user").str("email").lowercased() == email.lowercased()
        else {
            throw ServiceError(AccountStrings.unconfirmed, status: 401)
        }
        try storage.save("proof", ["origin": origin, "email": email, "device_proof": account.str("device_proof")])
        account.removeValue(forKey: "device_proof")
        try activate(account)
    }

    @discardableResult
    func request(
        _ path: String, method: String = "GET", body: Record? = nil, key: String = "",
        version: Int = 0, anonymous: Bool = false, readCurrent: (() -> Bool)? = nil
    ) async throws -> Record {
        if updateRequired && path != "/me" { throw ServiceError(refusal(426, [:]), status: 426) }
        if !anonymous {
            try expireIfNeeded()
            guard signedIn else { throw ServiceError(refusal(401, [:]), status: 401) }
        }
        let session = epoch
        let started = reads?.begin() ?? 0
        do {
            let data = try await sendWithRetry(session, path, method, anonymous ? "" : token, body, key, version)
            guard epoch == session else { throw CancellationError() }
            if readCurrent?() != false { offline = false }
            return data
        } catch let error as ServiceError {
            guard epoch == session else { throw CancellationError() }
            if readCurrent?() != false { offline = false }
            if error.status == 401 && !anonymous { try end(discard: false) }
            if error.status == 426 { try requireUpdate() }
            if [403, 404, 410].contains(error.status), signedIn, method == "GET", let cache = reads {
                try await Task.detached { try cache.invalidate(path, started) }.value
            }
            throw error
        } catch let error as URLError {
            guard epoch == session, error.code != .cancelled else { throw CancellationError() }
            if readCurrent?() != false { offline = true }
            throw error
        }
    }

    private func requireUpdate() throws {
        epoch += 1
        updateRequired = true
        updateWork = nil
        if signedIn {
            updateWork = (try? storage.record(work)).flatMap { verifiedUpdateWork($0, queue, drafts) }
            profile["retired_version"] = appVersion
            try storage.save("credentials", profile)
        }
    }

    private func sendWithRetry(
        _ session: Int, _ path: String, _ method: String, _ bearer: String, _ body: Record?, _ key: String,
        _ version: Int
    ) async throws -> Record {
        let replayable =
            method == "GET" || path == "/auth/sign-out" || path == "/sessions" || (path == "/uploads" && !syncing)
            || (method == "PATCH" && !key.isEmpty)
        var attempt = 0
        while true {
            try Task.checkCancellation()
            guard session == epoch else { throw CancellationError() }
            do {
                return try await api.send(
                    path, method: method, token: bearer, body: body, key: key, version: version)
            } catch let issue as ServiceError {
                guard replayable, attempt < 2, issue.status == 429, issue.retryAfter == 1 else { throw issue }
                attempt += 1
                try await Task.sleep(for: .seconds(attempt))
                try expireIfNeeded()
            }
        }
    }

    // A visible screen owns the subscription. A stream message never supplies a
    // check directly. Auth, ordering and safety are re-evaluated on every GET.
    func observeVisit(
        _ id: String, job: String, initial: Record?, progress: @escaping @MainActor (String) -> Void,
        update: (Record) -> Void
    ) async throws {
        let session = epoch
        var wait = 1
        var snapshot = initial
        while signedIn && !updateRequired && session == epoch {
            try Task.checkCancellation()
            if let snapshot {
                let view = displayVisit(snapshot)
                guard view.id == id, view.str("job_id") == job else { return }
                update(snapshot)
                guard awaitingCheck(view), !offline, let cursor = snapshot.rows("events").last?.int("seq") else {
                    return
                }
                let ticket = reads?.begin() ?? 0
                do {
                    try await api.follow(id, after: cursor, token: token) { [weak self] stage in
                        if self?.epoch == session { progress(stage) }
                    }
                } catch let issue as ServiceError where [401, 403, 404, 410, 426].contains(issue.status) {
                    guard session == epoch else { throw CancellationError() }
                    if issue.status == 401 {
                        try end(discard: false)
                    } else if issue.status == 426 {
                        try requireUpdate()
                    } else if let cache = reads {
                        try await Task.detached { try cache.invalidate("/sessions/" + id, ticket) }.value
                    }
                    throw issue
                } catch {
                    try await Task.sleep(for: .seconds(wait))
                }
                try Task.checkCancellation()
                guard session == epoch, signedIn, !updateRequired else { return }
            }
            let previous = snapshot
            snapshot = try await get("/sessions/" + id)
            try Task.checkCancellation()
            if let previous, snapshot?.rows("events").last?.int("seq") == previous.rows("events").last?.int("seq") {
                try await Task.sleep(for: .seconds(wait))
                wait = min(15, wait * 2)
            } else {
                wait = 1
            }
        }
    }

    // The scheduled check can overlap a tap, resume or explicit refresh.
    // A newer check owns the account details. Revocation still takes effect.
    func refreshAccount(while current: @escaping () -> Bool = { true }) async throws {
        accountRead += 1
        let ticket = accountRead
        let accept = { self.accountRead == ticket && current() }
        let latest = try await request("/me", readCurrent: accept)
        var updated = profile.adding(latest)
        guard profileScope(origin, latest) == scope,
            latest.obj("user").str("role") == profile.obj("user").str("role"),
            validSession(origin, updated)
        else {
            try end(discard: false)
            throw ServiceError(refusal(401, [:]), status: 401)
        }
        guard accept() else { throw CancellationError() }
        updated.removeValue(forKey: "retired_version")
        try storage.save("credentials", updated)
        profile = updated
        updateRequired = false
        updateWork = nil
        try await checkEarlier()
    }

    func pollAccount(while current: @escaping () -> Bool) async throws -> Bool {
        guard signedIn, canPoll, !checkingConnection, current(), offline || !sendable(queue).isEmpty else {
            return false
        }
        checkingConnection = true
        defer { checkingConnection = false }
        let login = epoch
        try await refreshAccount(while: current)
        guard login == epoch, canPoll, current() else { return false }
        try await sync(interrupt: false)
        return login == epoch && !updateRequired && current()
    }

    private func persist(_ changes: [Record], _ proposed: Record) throws {
        let edits = newWorkDrafts(queue, changes, proposed)
        guard signedIn else { throw ServiceError(AccountStrings.signInAgain) }
        let stops = changes.filter { safetyStop($0.obj("body")) }.map { $0.str("resource_id") }
        let next = holds.union(stops)
        try storage.save(
            work,
            [
                "queue": changes, "drafts": edits, "retry_at_ms": replay.serverUntilMs, "last_sync": lastSync,
                "safety_holds": Array(next), "retiring": retiring,
            ])
        let removed = draftFiles(drafts).subtracting(draftFiles(edits))
        holds = next
        drafts = edits
        for file in removed { try? storage.write(scope + "\nstaged\n" + file, nil) }
        queue = changes
    }

    // A verified receipt can report another phone's stop without its event.
    // Keep the hold in memory even if the journal fails, and retry the write
    // before publishing the receipt or removing the original mutation.
    func rememberSafetyHold(_ session: String, _ card: Record) throws {
        guard !session.isEmpty, card.flag("technician_stopped") else { return }
        holds.insert(session)
        try persist(queue, drafts)
    }

    // Removing an unsent mutation cannot make the disputed instruction safe again.
    func displayVisit(_ record: Record, readOnly: Bool = false) -> Record {
        let view = sessionView(record, readOnly ? [] : queue)
        guard holds.contains(record.id) else { return view }
        var log = view.rows("events")
        if !log.contains(where: safetyStop) {
            log.append([
                "kind": "local_safety_stop", "seq": localSequence(after: log.last?.int("seq") ?? 0),
                "payload": ["validation": ["technician_stopped": true]],
            ])
            return view.adding(["events": log])
        }
        return view
    }

    func movePlanRepair(_ source: String, _ target: String, _ fields: Record) throws {
        guard drafts[source] != nil, drafts[target] == nil else { throw CancellationError() }
        var edits = drafts
        edits.removeValue(forKey: source)
        edits[target] = fields
        try persist(queue, edits)
    }

    func saveDraft(_ name: String, fields: Record?) throws {
        var edits = drafts
        edits[name] = draftForSave(name, fields, drafts)
        try persist(latestReadingDrafts(queue, editing: name), edits)
    }

    func enqueue(_ changes: [Record], draft: String = "", retaining: Record? = nil) throws {
        guard Set((queue + changes).map(\.id)).count == queue.count + changes.count else {
            throw ServiceError(SyncStrings.alreadyQueued)
        }
        let file = drafts.obj(draft).str("_plate")
        if !file.isEmpty, let asset = changes.first(where: { $0.str("path") == "/v1/assets" && $0["blob"] == nil })
        {
            guard let bytes = try stagedMedia(file) else {
                throw ServiceError(SyncStrings.nameplateMissing)
            }
            return try enqueueWithCapture(
                changes, row: asset.id, bytes: bytes, kind: "photo", draft: draft, retaining: retaining)
        }
        var edits = drafts
        let source = Route(draft: draft)
        if source?.page != .reading { edits[draft] = retaining }
        let pending = try changes.map { try queueReadingDraft($0, source, retaining, &edits) }.map {
            try bindEnding($0, source, edits)
        }
        try persist(latestReadingDrafts(queue + pending), edits)
    }

    // Recheck reassignment and document versions before replacing a rejected
    // request. The outbox and the editable draft must survive or move together.
    func correction(_ id: String, job expected: String = "") -> CheckCorrection? {
        guard signedIn, !updateRequired, validSession(origin, profile),
            let row = queue.first(where: { $0.id == id }), refusedCheck(row),
            let target = conflictReview(row)
        else { return nil }
        do {
            let visit = target.session.isEmpty ? [:] : try cached("/sessions/" + target.session)
            let job = target.job.fallback(visit.str("job_id")).fallback(expected)
            guard !job.isEmpty, expected.isEmpty || job == expected else { return nil }
            let assignment = try cached("/jobs/" + job)
            return checkCorrection(row, queue, profile.obj("user").id, assignment, visit)
        } catch { return nil }
    }

    func corrections(for job: String = "") -> [CheckCorrection] {
        queue.compactMap { $0.int("status") == 422 ? correction($0.id, job: job) : nil }
    }

    /// No suspension between checking the refusal and updating this account's journal.
    @discardableResult func correct(_ review: CheckCorrection, _ generation: Int, _ result: String, _ check: String)
        throws -> Record
    {
        guard !syncing, generation == epoch, correction(review.id, job: review.job) == review else {
            throw ServiceError(SyncStrings.unsentChanged)
        }
        let job = try cached("/jobs/" + review.job)
        let visit = review.session.isEmpty ? [:] : try cached("/sessions/" + review.session)
        guard let row = correctedCheck(review, queue, profile.obj("user").id, job, visit, result, check) else {
            throw ServiceError(SyncStrings.chooseResult)
        }
        try persist(queue.map { $0.id == review.id ? row : $0 }, drafts)
        return row
    }

    func reviewPlate(_ confirmation: UnitApproval) throws -> Data? {
        guard let match = unitReplacement(confirmation.queue.resource), match.approval == confirmation,
            match.hasPhoto
        else { return nil }
        return try storage.read(scope + "\nfiles\n" + match.creation.id)
    }

    // Check both records online. The link and optional draft are saved in
    // one journal write. No close request or old request ID can pass through.
    @discardableResult func replaceUnit(_ confirmation: UnitApproval) async throws -> Record {
        let changed = ServiceError(SyncStrings.jobChanged)
        let id = confirmation.queue.resource
        func reviewed() throws -> UnitReplacement {
            try expireIfNeeded()
            try Task.checkCancellation()
            guard !syncing, !offline, let review = unitReplacement(id),
                review.approval == confirmation
            else { throw changed }
            return review
        }
        let shown = try reviewed()
        guard let cache = reads else { throw changed }
        let ticket = cache.begin()
        let path = "/assets/" + shown.existing.id
        let fresh = try await get(path, save: false)
        guard !fresh.flag("saved"), let verified = unitConflict(shown.creation, fresh),
            samePreview(shown.existing, verified)
        else { throw changed }
        _ = try reviewed()
        let job = try await get("/jobs/" + id, validating: { $0.id == id })
        guard !job.flag("saved"), job.id == id, job.int("version") == shown.target.version - 1,
            assignedWork(job, profile.obj("user").id), firstRepairHistory(job), job.str("asset_id").isEmpty,
            job.obj("asset").isEmpty
        else { throw changed }
        let patch = change(
            id, "/jobs/" + id, ["asset_id": verified.id], method: "PATCH", version: job.int("version")
        )
        .adding(["unit_preview": verified])
        try cache.withCurrentAccess(ticket) {
            let review = try reviewed()
            let cached = try cache.read(path)
            guard cached.int("version") <= verified.int("version"),
                cached.int("site_version") <= verified.int("site_version"),
                samePreview(review.existing, verified)
            else { throw changed }
            var edits = drafts
            if let source = confirmation.draft, !review.earlierCopy { edits.removeValue(forKey: source.key) }
            if let fields = review.fields { edits[review.target.draft] = fields }
            let other = queue.filter { $0.str("resource_id") != id }
            try persist(other + [patch], edits)
            if review.hasPhoto { try? storage.write(scope + "\nfiles\n" + review.creation.id, nil) }
        }
        return patch
    }

    func recoverChange(_ row: Record, generation: Int) async throws -> Route {
        let changed = ServiceError(
            SyncStrings.workChanged)
        func check() throws {
            try expireIfNeeded()
            guard signedIn, !updateRequired, !syncing, epoch == generation else { throw changed }
        }
        try check()
        guard let cache = reads, let review = conflictReview(row), review.canRecover,
            queue.contains(where: { $0.id == row.id })
        else { throw changed }
        // A session read must remain valid while its job is loading.
        let ticket = cache.begin()
        func current(_ base: String, _ id: String) async throws -> Record {
            if id.isEmpty { return [:] }
            try check()
            guard id.range(of: #"^[A-Za-z0-9_-]{1,100}\z"#, options: .regularExpression) != nil else {
                throw changed
            }
            let record = try await get(base + id, save: false)
            try cache.withCurrentAccess(ticket) {
                guard record.id == id, !record.flag("saved"),
                    try cache.read(base + id).int("version") <= record.int("version")
                else { throw changed }
            }
            return record
        }
        let visit = try await current("/sessions/", review.session)
        let report = try await current("/fix-records/", review.report)
        let jobID = review.job.fallback(visit.str("job_id"))
        let job = try await current("/jobs/", jobID)
        try check()
        guard
            let plan = conflictDraft(
                row, queue, drafts, profile.obj("user").id, job, visit, report, access: { self.editAccess($0, $1) })
        else { throw changed }
        var edits = drafts
        if !plan.removeDraft.isEmpty { edits.removeValue(forKey: plan.removeDraft) }
        edits[plan.route.draft] = plan.fields
        try cache.withCurrentAccess(ticket) {
            try persist(queue.filter { !plan.removeIDs.contains($0.id) }, edits)
        }
        return plan.route
    }

    func discardReport(_ id: String, epoch generation: Int) throws {
        try expireIfNeeded()
        guard generation == epoch, signedIn, !updateRequired, !syncing,
            let row = queue.first(where: { $0.id == id }), repairConflict(row) != nil
        else { throw ServiceError(SyncStrings.changed) }
        try persist(queue.filter { $0.id != id }, drafts)
    }

    func dismissCancellation(_ id: String, _ jobID: String) throws {
        try expireIfNeeded()
        guard !syncing, signedIn, !updateRequired,
            let row = queue.first(where: { $0.id == id }), refusedCancellation(row, jobID)
        else {
            throw ServiceError(SyncStrings.changed)
        }
        try persist(queue.filter { $0.id != id }, drafts)
    }

    func discardRefusedEvent(_ review: RefusedEvent) throws {
        try expireIfNeeded()
        guard !syncing, let row = queue.first(where: { $0.id == review.id }), refusedEvent(row) == review else {
            throw ServiceError(SyncStrings.changed)
        }
        try persist(review.remaining(queue), restoringReadings([row], drafts))
        if row["blob"] != nil { try storage.write(scope + "\nfiles\n" + row.id, nil) }
    }

    func discardHeldReport(_ review: QueueReview) throws {
        try expireIfNeeded()
        guard !syncing, !review.heldReport.isEmpty, queueReview(review.resource) == review,
            queue.filter({ $0.id == review.heldReport }).count == 1
        else { throw ServiceError(SyncStrings.changed) }
        try persist(queue.filter { $0.id != review.heldReport }, drafts)
    }

    func discard(_ resource: String) throws {
        guard !syncing else { throw ServiceError(SyncStrings.wait) }
        let removed = queue.filter { $0.str("resource_id") == resource }
        guard heldUnitReport(removed).isEmpty else { throw ServiceError(SyncStrings.checkRepair) }
        let edits = try restoringReadings(removed, discardingJobSite(removed, drafts))
        try persist(queue.filter { $0.str("resource_id") != resource }, edits)
        for row in removed where row["blob"] != nil { try storage.write(scope + "\nfiles\n" + row.id, nil) }
    }

    func retry(_ id: String, _ expected: QueueReview? = nil, withoutPhoto: Bool = false) throws {
        try expireIfNeeded()
        let current = queue.first(where: { $0.id == id })
        guard !syncing, !id.isEmpty, let current, let review = queueReview(current.str("resource_id")),
            expected == nil || expected == review, review.retryID == id
        else {
            if expected == nil && !withoutPhoto { return }
            throw ServiceError(SyncStrings.changed)
        }
        var link = ""
        if withoutPhoto {
            guard expected != nil, !offline, let recovery = captureRecovery(current), recovery.target == .plate,
                !recovery.link.isEmpty, recovery.report == review.heldReport, try capture(current) == nil
            else { throw ServiceError(SyncStrings.unitChanged) }
            link = recovery.link
        } else if current["capture_issue"] != nil {
            guard !offline else { throw ServiceError(SyncStrings.reconnectUpload) }
            guard let bytes = try capture(current), !bytes.isEmpty else {
                throw ServiceError(SyncStrings.missingFile)
            }
        }
        try persist(
            queue.map { item in
                var row = item
                if withoutPhoto && row.id == id {
                    row = replacingCaptureKey(row, nil)
                    row.removeValue(forKey: "blob")
                }
                if withoutPhoto && row.id == link, var preview = row["unit_preview"] as? Record {
                    preview.removeValue(forKey: "nameplate_photo_key")
                    row["unit_preview"] = preview
                }
                if review.releases.contains(row.id) {
                    row.removeValue(forKey: "capture_issue")
                    row.removeValue(forKey: "error")
                    row.removeValue(forKey: "status")
                    row.removeValue(forKey: "speech_after")
                }
                return row
            }, drafts)
    }

    func savedDirectoryPage(_ path: String) async throws -> Record {
        guard ReadFilter(path).directory else { throw CancellationError() }
        return try await savedRead(path)
    }

    func detailPreview(_ route: Route) async throws -> DetailPreview? {
        guard signedIn, !updateRequired, validEditID(route.id),
            [.job, .report, .visit, .log].contains(route.page)
        else { return nil }
        let row = try await savedRead(route.path)
        return previewFacts(route, row)
    }

    private func savedRead(_ path: String) async throws -> Record {
        let generation = epoch
        guard let cache = reads, signedIn, !updateRequired else {
            throw CancellationError()
        }
        let ticket = cache.begin()
        let page = try await Task.detached { try cache.read(path) }.value
        try Task.checkCancellation()
        try expireIfNeeded()
        guard generation == epoch, signedIn, !updateRequired else { throw CancellationError() }
        try cache.withCurrentAccess(ticket) {}
        return page
    }

    func cached(_ path: String) throws -> Record { try reads?.read(path) ?? [:] }
    func pageRefusal(_ id: String) -> Int { reads?.pageRefusal(id) ?? 0 }

    func queuedAssignments() -> [String: String] {
        guard signedIn, !updateRequired, !queue.isEmpty, validSession(origin, profile) else { return [:] }
        return (try? reads?.queueAssignments(Set(queue.map { $0.str("resource_id") }), profile)) ?? [:]
    }

    func reportContext(_ jobID: String) -> (job: Record, blocked: Set<String>)? {
        try? reads?.reportContext(jobID)
    }
    func restored(_ path: String, _ previous: Record) throws -> Record {
        try reads?.restored(path, previous) ?? [:]
    }
    func store(_ path: String, _ data: Record) throws {
        guard let reads else { throw CancellationError() }
        try reads.write(path, data)
    }

    func get(_ path: String, save: Bool = true, validating: ((Record) -> Bool)? = nil) async throws -> Record {
        try await loadRecord(path, save: save, recheck: true, validating: validating)
    }

    func get(_ path: String, while current: @escaping () -> Bool, validating: @escaping (Record) -> Bool)
        async throws -> Record
    {
        try await loadRecord(path, save: true, recheck: true, current: current, validating: validating)
    }

    private func loadRecord(
        _ path: String, save: Bool, recheck: Bool, current: (() -> Bool)? = nil, validating: ((Record) -> Bool)?
    ) async throws -> Record {
        guard current?() != false else { throw CancellationError() }
        let keep = save && cacheAllowed(path)
        guard let cache = reads else { throw ServiceError(refusal(401, [:]), status: 401) }
        let generation = epoch
        let start = cache.begin()
        let filter = ReadFilter(path)
        let result: Record
        do {
            if keep && filter.savedCursor {
                let copy = try await Task.detached { try cache.read(path) }.value
                guard generation == epoch else { throw CancellationError() }
                return copy
            }
            result = try await request(path, readCurrent: current)
        } catch {
            guard current?() != false else { throw CancellationError() }
            let status = (error as? ServiceError)?.status ?? 0
            if keep && signedIn && !updateRequired && (offline || status >= 500 || status == 429) {
                let copy = try await Task.detached { try cache.read(path) }.value
                guard generation == epoch else { throw CancellationError() }
                if !copy.isEmpty { return copy.adding(["saved": true]) }
            }
            throw error
        }
        guard current?() != false else { throw CancellationError() }
        // Never install a mismatched response in the shared offline directory.
        guard validating?(result) != false else { throw ServiceError(SyncStrings.mismatchedRecord) }
        if filter.path == "/library/search" { return try cache.restored(path, result, ticket: start) }
        guard keep else { return result }
        let visit = helpVisit(path)
        let copy = visit.map { helpCopy(result, $0, profile.obj("user").id) } ?? result
        let saved = try await Task.detached { try cache.write(path, copy, ticket: start) }.value
        try Task.checkCancellation()
        guard generation == epoch else { throw CancellationError() }
        if recheck, visit == nil, path.hasPrefix("/sessions/"), missingStep(saved) {
            return try await loadRecord(path, save: save, recheck: false, current: current, validating: validating)
        }
        return visit == nil ? saved : result
    }

    // Private evidence has no disk cache. Manual scans are managed separately
    // by the manual shelf, which validates the document and enforces its quota.
    func image(_ address: String) async throws -> Data {
        try expireIfNeeded()
        guard signedIn, !updateRequired, let cache = reads else { throw CancellationError() }
        let start = cache.begin()
        let session = epoch
        let authorized = address.hasPrefix("/v1/")
        let image = EvidenceImage(address)
        if authorized && image == nil && !address.hasPrefix("/v1/library/pages/") {
            throw ServiceError(CommonStrings.mediaAddress)
        }
        var attempt = 0
        while true {
            try Task.checkCancellation()
            try expireIfNeeded()
            guard session == epoch, !updateRequired else { throw CancellationError() }
            if let image { try cache.checkPreview(image, ticket: start) }
            do {
                let data = try await api.download(address, token: authorized ? token : "")
                try Task.checkCancellation()
                guard session == epoch, !updateRequired else { throw CancellationError() }
                if let image { try cache.checkPreview(image, ticket: start) }
                return data
            } catch let issue as ServiceError {
                guard epoch == session else { throw CancellationError() }
                if authorized {
                    if issue.status == 401 { try end(discard: false) }
                    if issue.status == 426 { try requireUpdate() }
                    if let image, [403, 410].contains(issue.status) {
                        try await Task.detached { try cache.invalidate(image.parent, start) }.value
                    }
                }
                guard issue.status == 429, issue.retryAfter == 1, attempt < 2 else { throw issue }
                attempt += 1
                try await Task.sleep(for: .seconds(attempt))
            }
        }
    }

    func upload(_ bytes: Data, kind: String) async throws -> String {
        let mime = kind == "audio" ? "audio/mp4" : "image/jpeg"
        let start = epoch
        let slot = try await request(
            "/uploads", method: "POST",
            body: ["kind": kind, "content_type": mime, "bytes": bytes.count])
        try Task.checkCancellation()
        try await api.upload(bytes, slot: slot)
        try Task.checkCancellation()
        guard start == epoch, !slot.str("key").isEmpty else { throw CancellationError() }
        return slot.str("key")
    }

    @discardableResult
    func attach(
        _ session: String, bytes: Data, kind: String, details: Record, draft: String = "",
        fields: [String: String] = [:]
    ) throws -> Record {
        let row = event(session, kind, details)
        let remaining = remainingVisitFields(fields, row)
        try enqueueWithCapture(
            [row], row: row.id, bytes: bytes, kind: kind, draft: draft,
            retaining: remaining.isEmpty ? nil : remaining)
        return row
    }

    func stageNameplate(_ draft: String, fields: [String: String], bytes: Data) throws -> [String: String] {
        try stageMedia(draft, fields: fields, bytes: bytes, key: "plate")
    }

    func stageMedia(_ draft: String, fields: [String: String], bytes: Data, key: String) throws -> [String: String]
    {
        guard signedIn, !updateRequired, !draft.isEmpty, !bytes.isEmpty, mediaFields.contains(key) else {
            throw ServiceError(SyncStrings.attachmentError)
        }
        var updated = fields
        updated.removeValue(forKey: key)
        updated.removeValue(forKey: "_time" + key)
        if key == "issueAudio" {
            updated.removeValue(forKey: "pendingAudio")
            updated.removeValue(forKey: "transcript")
        }
        let id = uuid7()
        updated["_" + key] = id
        let file = scope + "\nstaged\n" + id
        try storage.write(file, bytes)
        do { try saveDraft(draft, fields: updated) } catch {
            try? storage.write(file, nil)
            throw error
        }
        return updated
    }

    func stagedMedia(_ id: String) throws -> Data? {
        guard signedIn, !updateRequired, UUID(uuidString: id) != nil, draftFiles(drafts).contains(id) else {
            return nil
        }
        return try storage.read(scope + "\nstaged\n" + id)
    }

    func capture(_ row: Record) throws -> Data? {
        guard signedIn, !updateRequired, validSession(origin, profile),
            let saved = queue.first(where: { $0.id == row.id && $0["blob"] != nil }),
            saved["existing_unit"] == nil,
            saved["capture_issue"] == nil && row["capture_issue"] == nil || captureRecovery(row) != nil
        else { return nil }
        return try storage.read(scope + "\nfiles\n" + row.id)
    }

    // Looking at a local file never needs the network. Sending it again
    // requires a current assignment, including any intervening visit change.
    func retryCapture(_ review: QueueReview, withoutPhoto: Bool = false) async throws {
        let changed = ServiceError(SyncStrings.assignmentChanged)
        guard !offline, let cache = reads, let row = queue.first(where: { $0.id == review.retryID }),
            queueReview(review.resource) == review, let recovery = captureRecovery(row), recovery.canRetry
        else { throw changed }
        let start = cache.begin()
        let visit = "/sessions/" + review.resource
        let job = recovery.target == .plate ? review.resource : try cached(visit).str("job_id")
        guard validEditID(job) else { throw changed }
        let latest = try await get("/jobs/" + job, validating: { $0.id == job })
        guard !latest.flag("saved"), queueReview(review.resource) == review else { throw changed }
        if recovery.target != .plate {
            let live = try await get(visit, validating: { $0.id == review.resource && $0.str("job_id") == job })
            guard !live.flag("saved") else { throw changed }
        }
        try cache.withCurrentAccess(start) {
            try retry(row.id, review, withoutPhoto: withoutPhoto)
        }
    }

    func enqueueWithCapture(
        _ changes: [Record], row: String, bytes: Data, kind: String, draft: String = "", retaining: Record? = nil
    ) throws {
        guard signedIn, !bytes.isEmpty, ["photo", "audio"].contains(kind),
            changes.contains(where: { $0.id == row }),
            !queue.contains(where: { $0.id == row })
        else { throw ServiceError(SyncStrings.attachmentError) }
        let file = scope + "\nfiles\n" + row
        try storage.write(file, bytes)
        do {
            try enqueue(
                changes.map { $0.id == row ? $0.adding(["blob": kind]) : $0 }, draft: draft, retaining: retaining)
        } catch {
            try? storage.write(file, nil)
            throw error
        }
    }

    // Copy one staged file at a time before committing the whole group. A failed
    // copy or journal write leaves the draft and its files intact for a retry.
    func enqueuePhotos(_ rows: [Record], files: [String: String], draft: String) throws {
        guard signedIn, !updateRequired, !draft.isEmpty else { throw CancellationError() }
        let current = draftFiles([draft: drafts.obj(draft)])
        var written: [String] = []
        do {
            for row in rows {
                guard let id = files[row.id] else { continue }
                guard current.contains(id), !queue.contains(where: { $0.id == row.id }),
                    let data = try stagedMedia(id), !data.isEmpty
                else {
                    throw ServiceError(SyncStrings.photoUnavailable)
                }
                let file = scope + "\nfiles\n" + row.id
                try storage.write(file, data)
                written.append(file)
            }
            try enqueue(rows, draft: draft)
        } catch {
            for file in written { try? storage.write(file, nil) }
            throw error
        }
    }

    var waitingOnSpeech: Bool {
        !queue.isEmpty && queue.allSatisfy { $0["speech_after"] != nil && $0["error"] == nil }
    }
    func retrySpeech() throws {
        guard queue.contains(where: { $0["speech_after"] != nil }) else { return }
        try persist(
            queue.map { item in
                var row = item
                row.removeValue(forKey: "speech_after")
                return row
            }, drafts)
    }

    func sync(interrupt: Bool = true) async throws {
        guard signedIn, !updateRequired, !syncing, replay.mayStart(nowMs: nowMs, interrupt: interrupt) else {
            return
        }
        syncing = true
        defer { syncing = false }
        let session = epoch
        do {
            while signedIn && session == epoch && !updateRequired {
                let batch = sendable(queue)
                if batch.isEmpty {
                    replay.reset()
                    break
                }
                try await syncBatch(batch)
                guard session == epoch else { return }
                let ids = Set(batch.map(\.id))
                // Retry unconfirmed rows, excluding a rejected resource's dependants
                // and recordings that are waiting for speech service recovery.
                if sendable(queue).contains(where: { ids.contains($0.id) }) {
                    replay.recordFailure(nowMs: nowMs)
                    break
                }
                replay.reset()
            }
        } catch {
            if session == epoch && signedIn && !updateRequired && !Task.isCancelled {
                let wait = (error as? ServiceError)?.retryAfter ?? 0
                replay.recordFailure(nowMs: nowMs, retryAfter: wait)
                if wait > 0 { try persist(queue, drafts) }
            }
            throw error
        }
    }

    private func syncBatch(_ batch: [Record]) async throws {
        var sending: [Record] = []
        var blocked = Set<String>()
        for row in batch where !blocked.contains(row.str("resource_id")) {
            var next = row
            if row.str("method") == "PATCH", row.str("path").hasPrefix("/v1/fix-records/") {
                guard let edit = try await preparedEdit(row) else {
                    blocked.insert(row.str("resource_id"))
                    let failed = row.adding([
                        "error": ReportStrings.originalUnavailable
                    ])
                    try persist(queue.map { $0.id == row.id ? failed : $0 }, drafts)
                    continue
                }
                if row["edit_source"] == nil { try persist(queue.map { $0.id == row.id ? edit : $0 }, drafts) }
                next = edit
            }
            if row["blob"] != nil && captureKey(row).isEmpty {
                guard let bytes = try capture(row), !bytes.isEmpty else {
                    blocked.insert(row.str("resource_id"))
                    let failed = row.adding([
                        "error": SyncStrings.attachmentUnavailable
                    ])
                    try persist(queue.map { $0.id == row.id ? failed : $0 }, drafts)
                    continue
                }
                let key = try await upload(bytes, kind: row.str("blob"))
                next = replacingCaptureKey(row, key)
                try persist(queue.map { $0.id == row.id ? next : $0 }, drafts)
            }
            sending.append(next)
        }
        let wire = sending.map(wireMutation)
        if wire.isEmpty { return }
        // A lost reply (including process death during the request) is
        // different from a change that has never left this phone.
        let ids = Set(wire.map(\.id))
        if sending.contains(where: { !$0.flag("awaiting_confirmation") }) {
            try persist(queue.map { ids.contains($0.id) ? $0.adding(["awaiting_confirmation": true]) : $0 }, drafts)
        }
        let response = try await request("/sync", method: "POST", body: ["mutations": wire])
        let incoming = response.rows("results").filter { ids.contains($0.id) }
        let counts = Dictionary(grouping: incoming, by: \.id)
        let results = incoming.filter { counts[$0.id]?.count == 1 }
        let confirmed = try results.filter { receipt -> Bool in
            guard (200...299).contains(receipt.int("status")) else { return true }
            guard let row = sending.first(where: { $0.id == receipt.id }),
                validReceipt(
                    row, receipt.obj("body"), user: profile.obj("user").id, status: receipt.int("status")),
                confirmsReadingDraft(row, receipt.obj("body"))
            else { return false }
            return try rememberReceipt(row, receipt.obj("body"))
        }
        let remaining = reconcile(queue, confirmed)
        if remaining.count < queue.count { lastSync = ISO8601DateFormatter().string(from: Date()) }
        try persist(remaining, confirmedDrafts(drafts, sending, confirmed))
        for row in batch where !remaining.contains(where: { $0.id == row.id }) {
            if row["blob"] != nil { try storage.write(scope + "\nfiles\n" + row.id, nil) }
        }
    }
}

extension Workspace {
    private var owner: String { earlierOwner(origin, profile.obj("user").id) }

    // Revalidate the account and inspect the old database without sending
    // native changes. Only the explicit move action can import earlier work.
    func retryEarlier() async throws {
        guard signedIn, !updateRequired else { throw earlierFailure }
        checkedEarlier = false
        try await refreshAccount()
    }

    // The work file is the journal. A crash after commit resumes cleanup only.
    private func checkEarlier() async throws {
        guard let earlier, !checkedEarlier else { return }
        let session = epoch
        let account = owner
        do {
            if !retiring.isEmpty {
                guard retiring.str("owner") == account else { throw earlierFailure }
                let work = try EarlierWork(retiring.rows("rows"), retiring.rows("notes"), owner: account)
                try await Task.detached { try earlier.finish(account, work) }.value
                guard session == epoch else { throw CancellationError() }
                let receipt = retiring
                retiring = [:]
                do { try persist(queue, drafts) } catch {
                    retiring = receipt
                    throw error
                }
            }
            let userID = profile.obj("user").id
            let work = try await Task.detached { try earlier.read(account) }.value
            guard session == epoch else { throw CancellationError() }
            guard work.owner == account else { throw earlierFailure }
            // An unsent warning still applies while its owner reviews the move.
            // Remember only the visit IDs. Leave all old mutations untouched.
            let stopped = work.changes.compactMap { row -> String? in
                let visit = row.str("resource_id")
                let body = row.obj("body")
                guard row.str("path") == "/v1/sessions/" + visit + "/events",
                    ["skip", "feedback"].contains(body.str("kind")), safetyStop(body)
                else { return nil }
                return visit
            }
            if !stopped.isEmpty {
                holds.formUnion(stopped)
                try persist(queue, drafts)
            }
            try Task.checkCancellation()
            let older = try await Task.detached { try earlier.hasUnscopedWork(userID) }.value
            try Task.checkCancellation()
            guard session == epoch else { throw CancellationError() }
            unscopedEarlier = older
            previous = work.isEmpty ? nil : work
            checkedEarlier = true
            moveProblem = ""
        } catch {
            guard session == epoch else { throw CancellationError() }
            previous = nil
            moveProblem =
                retiring.isEmpty
                ? earlierFailure.message : SyncStrings.moved
        }
    }

    func moveEarlier() async throws {
        try expireIfNeeded()
        guard let earlier, let old = previous, signedIn, !updateRequired, owner == old.owner, !syncing,
            Set(old.changes.map(\.id)).isDisjoint(with: queue.map(\.id))
        else { throw earlierFailure }
        let session = epoch
        let directory = scope
        var saved: [String] = []
        var changes = old.changes
        do {
            for index in changes.indices {
                let row = changes[index]
                guard let file = old.files[row.id] else { continue }
                let data = try await Task.detached { try earlier.bytes(file) }.value
                guard session == epoch else { throw CancellationError() }
                if let data {
                    let path = directory + "\nfiles\n" + row.id
                    try storage.write(path, data)
                    saved.append(path)
                } else if captureKey(row).isEmpty {
                    changes[index]["error"] = SyncStrings.earlierMissing
                }
            }
            try expireIfNeeded()
            guard session == epoch, !syncing, Set(changes.map(\.id)).isDisjoint(with: queue.map(\.id)) else {
                throw earlierFailure
            }
            retiring = ["owner": old.owner, "rows": old.rows, "notes": old.notes]
            try persist(changes + queue, old.mergeDrafts(drafts))
        } catch {
            if session == epoch { retiring = [:] }
            for path in saved { try? storage.write(path, nil) }
            throw error
        }
        previous = nil
        checkedEarlier = false
        unscopedEarlier = false
        try await checkEarlier()
    }
}

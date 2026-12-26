import Foundation

struct DevicePrompt {
    var review: DeviceReview?
    private var until = Date.distantPast
    private(set) var wait = 0

    mutating func pause(_ seconds: Int, now: Date = Date()) {
        until = max(until, now.addingTimeInterval(TimeInterval(max(1, seconds))))
        tick(now: now)
    }

    mutating func tick(now: Date = Date()) {
        wait = max(0, Int(ceil(until.timeIntervalSince(now))))
    }

    func canConfirm(_ device: DeviceReview, _ offline: Bool) -> Bool {
        review == device && !offline && wait == 0
    }
}

extension FieldModel {
    func deviceDetail(_ device: SignedDevice) -> String {
        let precise = "d MMM yyyy · HH:mm:ss z"
        return ["Signed in " + format(device.signedIn, precise), device.distinction].joinedNonEmpty()
            + "\nLast active " + format(device.active, precise)
    }

    func selectDevice(_ id: String) {
        guard route.page == .devices, !busy else { return }
        devices.review = workspace.deviceReview(record, id)
        error = devices.review == nil ? "Refresh signed-in devices to continue." : ""
        notice = ""
    }

    func signOutDevice(_ selection: DeviceReview) {
        guard route.page == .devices, devices.canConfirm(selection, workspace.offline) else { return }
        perform { [self] in
            do {
                let updated = try await workspace.revokeDevice(selection, record)
                guard route.page == .devices, devices.review == selection else { return }
                record = updated
                devices.review = nil
                notice = selection.target.name + " signed out."
            } catch let issue as ServiceError where issue.status == 429 {
                devices.pause(issue.retryAfter)
                error = "Too many requests. Review this device before trying again."
            } catch {
                // If the response is uncertain, offer a read before any further removal.
                devices.review = nil
                record = [:]
                throw error
            }
        }
    }
}

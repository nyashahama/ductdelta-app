import Foundation

/// Temporary recordings belong to a process, not the signed-in account's durable work.
struct VoiceScratch: Sendable {
    static let current = VoiceScratch()
    private let launch = UUID()

    func next(in directory: URL) -> URL {
        directory.appendingPathComponent("dd-voice.\(launch).\(UUID()).m4a")
    }

    // Startup can overlap a new take. Only discard recordings left by an earlier launch.
    func clean(in directory: URL) {
        let manager = FileManager.default
        guard
            let entries = try? manager.contentsOfDirectory(
                at: directory, includingPropertiesForKeys: [.isRegularFileKey, .isSymbolicLinkKey])
        else { return }
        for url in entries {
            let parts = url.lastPathComponent.components(separatedBy: ".")
            guard parts.count == 4, parts[0] == "dd-voice", parts[3] == "m4a",
                let process = UUID(uuidString: parts[1]), process != launch,
                UUID(uuidString: parts[2]) != nil,
                let values = try? url.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey]),
                values.isRegularFile == true, values.isSymbolicLink != true
            else { continue }
            try? manager.removeItem(at: url)
        }
    }
}

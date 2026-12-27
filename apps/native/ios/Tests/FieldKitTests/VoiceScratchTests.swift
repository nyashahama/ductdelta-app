import XCTest

@testable import FieldKit

final class VoiceScratchTests: XCTestCase {
    func testRestartOnlyRemovesAbandonedNativeTakes() throws {
        let manager = FileManager.default
        let root = manager.temporaryDirectory.appendingPathComponent(uuid7())
        try manager.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? manager.removeItem(at: root) }
        let old = VoiceScratch()
        let active = VoiceScratch.current
        let abandoned = old.next(in: root)
        let now = active.next(in: root)
        let changed = abandoned.appendingPathExtension("saved")
        let unrelated = root.appendingPathComponent(uuid7() + ".m4a")
        let folder = old.next(in: root)
        try manager.createDirectory(at: folder, withIntermediateDirectories: false)
        let invalid = root.appendingPathComponent("dd-voice.1-1-1-1-1." + uuid7() + ".m4a")
        let kept = [now, changed, unrelated, invalid, folder.appendingPathComponent("evidence")]
        let bytes = Data([5, 0, 9])
        for url in kept + [abandoned] { try bytes.write(to: url) }
        let link = old.next(in: root)
        try manager.createSymbolicLink(at: link, withDestinationURL: now)
        XCTAssertNotEqual(now, active.next(in: root))
        VoiceScratch.current.clean(in: root)
        XCTAssertFalse(manager.fileExists(atPath: abandoned.path))
        active.clean(in: root)
        XCTAssertEqual(try manager.destinationOfSymbolicLink(atPath: link.path), now.path)
        for url in kept { XCTAssertEqual(try Data(contentsOf: url), bytes) }
    }
}

import CryptoKit
import Foundation
import Security

// Keychain holds the login and device proof. Separate protected directories
// let expiry remove read copies without removing the owner's outstanding work.
struct PrivateStorage: Storage {
    private func digest(_ name: String) -> String {
        SHA256.hash(data: Data(name.utf8)).map { String(format: "%02x", $0) }.joined()
    }

    func reconcileFiles(_ folder: String, _ expected: [String: Int]) throws -> Set<String> {
        let root = try location(folder)
        guard FileManager.default.fileExists(atPath: root.path) else { return [] }
        let names = Dictionary(uniqueKeysWithValues: expected.keys.map { (digest($0), $0) })
        let files = try FileManager.default.contentsOfDirectory(
            at: root, includingPropertiesForKeys: [.fileSizeKey])
        var available = Set<String>()
        for file in files {
            if let id = names[file.lastPathComponent],
                try file.resourceValues(forKeys: [.fileSizeKey]).fileSize == expected[id]
            {
                available.insert(id)
            } else {
                try FileManager.default.removeItem(at: file)
            }
        }
        return available
    }

    private func location(_ key: String) throws -> URL {
        var base = try FileManager.default.url(
            for: .applicationSupportDirectory, in: .userDomainMask,
            appropriateFor: nil, create: true)
        var flags = URLResourceValues()
        flags.isExcludedFromBackup = true
        try base.setResourceValues(flags)
        for part in key.components(separatedBy: "\n") {
            base.appendPathComponent(digest(part))
        }
        return base
    }

    // Keychain items may survive deletion of an app. Pair each item with a
    // random marker stored only in this installation's non-backed-up container.
    private func installation(create: Bool) throws -> Data? {
        let url = try location("installation")
        if FileManager.default.fileExists(atPath: url.path) {
            let marker = try Data(contentsOf: url)
            guard marker.count == 36 else { throw ServiceError("Could not verify this installation.") }
            return marker
        }
        guard create else { return nil }
        let marker = Data(UUID().uuidString.utf8)
        try marker.write(to: url, options: [.atomic, .completeFileProtection])
        return marker
    }

    private func query(_ key: String) -> Record {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: Bundle.main.bundleIdentifier ?? "com.ductdelta.mobile",
            kSecAttrAccount as String: "field." + key + ".v2",
        ]
    }

    func read(_ key: String) throws -> Data? {
        if key == "credentials" || key == "proof" {
            guard let marker = try installation(create: false) else { return nil }
            let query = query(key)
            var result: CFTypeRef?
            let status = SecItemCopyMatching(
                query.adding([kSecReturnData as String: true]) as CFDictionary, &result)
            if status == errSecItemNotFound { return nil }
            guard status == errSecSuccess, let data = result as? Data else {
                throw ServiceError("Unlock your phone to access DuctDelta.")
            }
            guard data.starts(with: marker) else {
                try write(key, nil)
                return nil
            }
            return Data(data.dropFirst(marker.count))
        }
        let url = try location(key)
        guard FileManager.default.fileExists(atPath: url.path) else { return nil }
        return try Data(contentsOf: url)
    }

    func write(_ key: String, _ data: Data?) throws {
        if key == "credentials" || key == "proof" {
            let query = query(key)
            var status: OSStatus
            if let data {
                guard let marker = try installation(create: true) else {
                    throw ServiceError("Could not secure this installation.")
                }
                let fields: Record = [
                    kSecValueData as String: marker + data,
                    kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
                ]
                status = SecItemUpdate(query as CFDictionary, fields as CFDictionary)
                if status == errSecItemNotFound { status = SecItemAdd(query.adding(fields) as CFDictionary, nil) }
            } else {
                status = SecItemDelete(query as CFDictionary)
                if status == errSecItemNotFound { return }
            }
            guard status == errSecSuccess else { throw ServiceError("Couldn't update your secure login.") }
            return
        }
        guard let data else { return try clear(key) }
        let url = try location(key)
        try FileManager.default.createDirectory(
            at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try data.write(to: url, options: [.atomic, .completeFileProtection])
    }

    func clear(_ scope: String) throws {
        let url = try location(scope)
        if FileManager.default.fileExists(atPath: url.path) { try FileManager.default.removeItem(at: url) }
    }
}

import Foundation

#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

let appVersion = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "2.0.0"

struct ServiceError: LocalizedError {
    let status: Int
    let message: String
    var errorDescription: String? { message }
    let retryAfter: Int
    let code: String
    private let conflict: Data?
    var current: Record {
        guard let conflict else { return [:] }
        return (try? JSONSerialization.jsonObject(with: conflict)) as? Record ?? [:]
    }
    init(_ message: String, status: Int = 0, retryAfter: Int = 0, code: String = "", current: Record = [:]) {
        self.conflict =
            status == 412 && JSONSerialization.isValidJSONObject(current)
            ? try? JSONSerialization.data(withJSONObject: current) : nil
        switch retryAfter {
        case 1: self.message = "Try again in 1 second."
        case 2...: self.message = "Try again in \(retryAfter) seconds."
        default: self.message = message
        }
        self.status = status
        self.code = code
        self.retryAfter = retryAfter
    }
}

private func serverDelay(_ header: String?) -> Int {
    guard let raw = header?.trimmed else { return 0 }
    if let delay = Int(raw) { return max(0, min(delay, Int(Int32.max))) }
    let formatter = DateFormatter()
    formatter.locale = Locale(identifier: "en_US_POSIX")
    formatter.timeZone = .gmt
    formatter.dateFormat = "EEE, dd MMM yyyy HH:mm:ss z"
    return max(0, Int(ceil(formatter.date(from: raw)?.timeIntervalSinceNow ?? 0)))
}

protocol Transport {
    func follow(_ id: String, after: Int, token: String, progress: @escaping @MainActor (String) -> Void)
        async throws
    func send(_ path: String, method: String, token: String, body: Record?, key: String, version: Int) async throws
        -> Record
    func download(_ address: String, token: String) async throws -> Data
    func upload(_ data: Data, slot: Record) async throws
}

final class API: NSObject, Transport, URLSessionTaskDelegate, @unchecked Sendable {
    func follow(_ id: String, after: Int, token: String, progress: @escaping @MainActor (String) -> Void)
        async throws
    {
        #if canImport(Darwin)
        var req = try request("/sessions/" + id + "/stream", token: token)
        req.setValue("text/event-stream", forHTTPHeaderField: "Accept")
        req.setValue(String(after), forHTTPHeaderField: "Last-Event-ID")
        req.timeoutInterval = 45
        let config = URLSessionConfiguration.ephemeral
        config.httpCookieStorage = nil
        config.urlCache = nil
        let connection = URLSession(configuration: config, delegate: self, delegateQueue: nil)
        defer { connection.invalidateAndCancel() }
        let (bytes, response) = try await connection.bytes(for: req)
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard status == 200 else { throw ServiceError(refusal(status, [:]), status: status) }
        var kind = ""
        for try await line in bytes.lines {
            try Task.checkCancellation()
            if line.hasPrefix("event:") { kind = String(line.dropFirst(6)).trimmed }
            guard line.hasPrefix("data:") else { continue }
            // A frame is only an invalidation. Always reload and validate the durable log.
            if ["card", "error", "superseded"].contains(kind) { return }
            if kind == "progress",
                let payload = try? JSONSerialization.jsonObject(with: Data(line.dropFirst(5).utf8)) as? Record
            {
                await progress(payload.str("stage"))
            }
        }
        #else
        throw URLError(.unsupportedURL)
        #endif
    }

    let origin: String
    let debug: Bool
    init(origin: String, debug: Bool) {
        self.origin = origin
        self.debug = debug
    }

    func urlSession(
        _ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void
    ) {
        completionHandler(nil)
    }

    private func execute(_ request: URLRequest, limit: Int = 24 * 1024 * 1024) async throws -> Data {
        let (data, response) = try await Transfer(limit: limit).run(request)
        let status = response.statusCode
        guard (200..<300).contains(status) else {
            let problem = (try? JSONSerialization.jsonObject(with: data)) as? Record ?? [:]
            let wait = serverDelay(response.value(forHTTPHeaderField: "Retry-After"))
            throw ServiceError(
                refusal(status, problem), status: status, retryAfter: wait, code: problem.str("code"),
                current: problem.obj("current"))
        }
        return data
    }

    private func request(_ path: String, token: String) throws -> URLRequest {
        guard allowedOrigin(origin, debug: debug), path.hasPrefix("/"), !path.contains(".."),
            let url = URL(string: origin + "/v1" + path)
        else {
            throw ServiceError("Check the server address in this build.")
        }
        var request = URLRequest(url: url, timeoutInterval: 35)
        request.setValue(appVersion, forHTTPHeaderField: "X-App-Version")
        request.setValue("DuctDelta/" + appVersion + " (iPhone)", forHTTPHeaderField: "User-Agent")
        request.setValue(uuid7(), forHTTPHeaderField: "X-Request-ID")
        if !token.isEmpty { request.setValue("Bearer " + token, forHTTPHeaderField: "Authorization") }
        return request
    }

    func send(_ path: String, method: String, token: String, body: Record?, key: String, version: Int) async throws
        -> Record
    {
        var req = try request(path, token: token)
        req.httpMethod = method
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        if !key.isEmpty { req.setValue(key, forHTTPHeaderField: "Idempotency-Key") }
        if version > 0 { req.setValue("\"\(version)\"", forHTTPHeaderField: "If-Match") }
        if let body {
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            req.httpBody = try JSONSerialization.data(withJSONObject: body, options: [.sortedKeys])
        }
        let data = try await execute(req)
        if data.isEmpty { return [:] }
        guard let result = try JSONSerialization.jsonObject(with: data) as? Record else {
            throw ServiceError("Unexpected server response.")
        }
        return result
    }

    private func mediaURL(_ address: String) throws -> URL {
        guard let url = URL(string: address), url.host != nil, url.user == nil, url.password == nil,
            url.scheme == "https" || (debug && url.host == "127.0.0.1" && url.scheme == "http")
        else {
            throw ServiceError("Invalid media address.")
        }
        return url
    }

    func download(_ address: String, token: String) async throws -> Data {
        if address.hasPrefix("/v1/") {
            return try await execute(request(String(address.dropFirst(3)), token: token))
        }
        // Object storage uses a signed URL. Never forward a DuctDelta bearer.
        return try await execute(URLRequest(url: mediaURL(address), timeoutInterval: 45))
    }

    func upload(_ data: Data, slot: Record) async throws {
        var req = URLRequest(url: try mediaURL(slot.str("put_url")), timeoutInterval: 60)
        req.httpMethod = "PUT"
        for (key, text) in try uploadHeaders(slot.obj("required_headers")) {
            req.setValue(text, forHTTPHeaderField: key)
        }
        req.httpBody = data
        _ = try await execute(req, limit: 128 * 1024)
    }
}

protocol Storage {
    func read(_ key: String) throws -> Data?
    func write(_ key: String, _ data: Data?) throws
    func clear(_ scope: String) throws
    func reconcileFiles(_ folder: String, _ expected: [String: Int]) throws -> Set<String>
}

extension Storage {
    func reconcileFiles(_ folder: String, _ expected: [String: Int]) throws -> Set<String> {
        var available = Set<String>()
        for (id, size) in expected where try read(folder + "\n" + id)?.count == size { available.insert(id) }
        return available
    }

    func record(_ key: String) throws -> Record {
        guard let data = try read(key) else { return [:] }
        guard let value = try JSONSerialization.jsonObject(with: data) as? Record else {
            throw ServiceError("Could not open your saved work.")
        }
        return value
    }

    func save(_ key: String, _ record: Record) throws {
        try write(key, JSONSerialization.data(withJSONObject: record))
    }
}

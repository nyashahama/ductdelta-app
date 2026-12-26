import Foundation

#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

struct TransferBuffer {
    let limit: Int
    private(set) var data = Data()

    init(limit: Int, length: Int64) throws {
        guard length <= limit else { throw ServiceError("This response is too large to open on the phone.") }
        self.limit = limit
    }

    mutating func append(_ bytes: Data) throws {
        guard bytes.count <= limit - data.count else {
            throw ServiceError("This response is too large to open on the phone.")
        }
        data.append(bytes)
    }
}

// One task per ephemeral session. Callbacks arrive on a serial delegate queue.
// Enforce the limit on delivered (decompressed) bytes as well as Content-Length.
final class Transfer: NSObject, URLSessionDataDelegate, @unchecked Sendable {
    private let limit: Int
    private var buffer: TransferBuffer?
    private var failure: Error?
    private var result: CheckedContinuation<(Data, HTTPURLResponse), Error>?

    init(limit: Int) { self.limit = limit }

    func run(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        let config = URLSessionConfiguration.ephemeral
        config.httpCookieStorage = nil
        config.urlCache = nil
        let session = URLSession(configuration: config, delegate: self, delegateQueue: nil)
        defer { session.invalidateAndCancel() }
        return try await withTaskCancellationHandler {
            try Task.checkCancellation()
            return try await withCheckedThrowingContinuation { continuation in
                result = continuation
                // Register the continuation before the task is visible to cancellation.
                let task = session.dataTask(with: request)
                if Task.isCancelled { task.cancel() } else { task.resume() }
            }
        } onCancel: {
            session.getAllTasks { tasks in tasks.forEach { $0.cancel() } }
        }
    }

    func urlSession(
        _ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void
    ) {
        completionHandler(nil)
    }

    func urlSession(
        _ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse,
        completionHandler: @escaping (URLSession.ResponseDisposition) -> Void
    ) {
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        do {
            buffer = try TransferBuffer(
                limit: (200...299).contains(status) ? limit : 128 * 1024,
                length: response.expectedContentLength)
            completionHandler(.allow)
        } catch {
            failure = error
            completionHandler(.cancel)
        }
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        do { try buffer?.append(data) } catch {
            failure = error
            dataTask.cancel()
        }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        defer { result = nil }
        guard let response = task.response as? HTTPURLResponse else {
            result?.resume(throwing: failure ?? error ?? URLError(.badServerResponse))
            return
        }
        // A refused request stays refused even if its problem document is oversized.
        if !(200...299).contains(response.statusCode) {
            result?.resume(returning: (failure == nil ? buffer?.data ?? Data() : Data(), response))
        } else if let problem = failure ?? error {
            result?.resume(throwing: problem)
        } else {
            result?.resume(returning: (buffer?.data ?? Data(), response))
        }
    }
}

func uploadHeaders(_ headers: Record) throws -> [String: String] {
    var names = Set<String>()
    var accepted = [String: String]()
    for (key, value) in headers {
        let name = key.lowercased()
        guard names.insert(name).inserted,
            ["content-type", "if-none-match", "content-md5"].contains(name)
                || (name.hasPrefix("x-amz-")
                    && name.utf8.allSatisfy { (97...122).contains($0) || (48...57).contains($0) || $0 == 45 }),
            let text = value as? String, text.utf8.allSatisfy({ (32...126).contains($0) })
        else {
            throw ServiceError("Invalid upload details.")
        }
        accepted[key] = text
    }
    return accepted
}

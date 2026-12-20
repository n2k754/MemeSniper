import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

enum HTTPError: LocalizedError, Equatable {
    case badStatus(Int, String)
    case invalidURL(String)
    case invalidResponse

    var errorDescription: String? {
        switch self {
        case let .badStatus(code, body): return "HTTP \(code): \(body.prefix(200))"
        case let .invalidURL(url): return "Invalid URL: \(url)"
        case .invalidResponse: return "Invalid server response."
        }
    }
}

/// Abstraction over the network so API clients can be tested with canned responses.
protocol HTTPTransport {
    func send(_ request: URLRequest) async throws -> Data
}

struct URLSessionTransport: HTTPTransport {
    var session: URLSession = .shared

    func send(_ request: URLRequest) async throws -> Data {
        let (data, response): (Data, URLResponse) = try await withCheckedThrowingContinuation { cont in
            session.dataTask(with: request) { data, response, error in
                if let error { cont.resume(throwing: error) } else { cont.resume(returning: (data ?? Data(), response!)) }
            }.resume()
        }
        guard let http = response as? HTTPURLResponse else { throw HTTPError.invalidResponse }
        guard (200..<300).contains(http.statusCode) else {
            throw HTTPError.badStatus(http.statusCode, String(decoding: data, as: UTF8.self))
        }
        return data
    }
}

extension URLRequest {
    static func get(_ url: URL, headers: [String: String] = [:]) -> URLRequest {
        var r = URLRequest(url: url, timeoutInterval: 15)
        r.httpMethod = "GET"
        r.setValue("application/json", forHTTPHeaderField: "Accept")
        headers.forEach { r.setValue($1, forHTTPHeaderField: $0) }
        return r
    }

    static func postJSON(_ url: URL, body: Data, headers: [String: String] = [:]) -> URLRequest {
        var r = URLRequest(url: url, timeoutInterval: 20)
        r.httpMethod = "POST"
        r.httpBody = body
        r.setValue("application/json", forHTTPHeaderField: "Content-Type")
        r.setValue("application/json", forHTTPHeaderField: "Accept")
        headers.forEach { r.setValue($1, forHTTPHeaderField: $0) }
        return r
    }
}

import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

struct RPCError: LocalizedError, Equatable {
    let code: Int
    let message: String
    var errorDescription: String? { "RPC error \(code): \(message)" }
}

struct TokenBalance: Equatable, Identifiable {
    var id: String { mint }
    let mint: String
    /// Raw amount in base units.
    let amount: UInt64
    let decimals: Int

    var uiAmount: Double { Double(amount) / pow(10, Double(decimals)) }
}

enum ConfirmationStatus: Equatable {
    case pending
    case confirmed
    case failed(String)
}

/// Minimal Solana JSON-RPC client: balances, token accounts, send and confirm.
struct SolanaRPCClient {
    static let tokenProgram = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
    static let token2022Program = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"

    var endpoint: URL
    var transport: HTTPTransport = URLSessionTransport()

    private struct Envelope<T: Decodable>: Decodable {
        struct Err: Decodable { let code: Int; let message: String }
        let result: T?
        let error: Err?
    }

    private struct Valued<T: Decodable>: Decodable { let value: T }

    func call<T: Decodable>(_ method: String, _ params: [Any], as type: T.Type) async throws -> T {
        let body: [String: Any] = ["jsonrpc": "2.0", "id": 1, "method": method, "params": params]
        let data = try await transport.send(.postJSON(endpoint, body: try JSONSerialization.data(withJSONObject: body)))
        let envelope = try JSONDecoder().decode(Envelope<T>.self, from: data)
        if let err = envelope.error { throw RPCError(code: err.code, message: err.message) }
        guard let result = envelope.result else { throw RPCError(code: -1, message: "empty result") }
        return result
    }

    func balanceLamports(of address: String) async throws -> UInt64 {
        try await call("getBalance", [address, ["commitment": "confirmed"]], as: Valued<UInt64>.self).value
    }

    func tokenBalances(owner: String) async throws -> [TokenBalance] {
        struct Account: Decodable {
            struct Inner: Decodable {
                struct DataField: Decodable {
                    struct Parsed: Decodable {
                        struct Info: Decodable {
                            struct Amount: Decodable { let amount: String; let decimals: Int }
                            let mint: String
                            let tokenAmount: Amount
                        }
                        let info: Info
                    }
                    let parsed: Parsed
                }
                let data: DataField
            }
            let account: Inner
        }
        var merged: [String: TokenBalance] = [:]
        for program in [Self.tokenProgram, Self.token2022Program] {
            let accounts = try await call("getTokenAccountsByOwner",
                                          [owner, ["programId": program], ["encoding": "jsonParsed", "commitment": "confirmed"]],
                                          as: Valued<[Account]>.self).value
            for acc in accounts {
                let info = acc.account.data.parsed.info
                let amount = UInt64(info.tokenAmount.amount) ?? 0
                let existing = merged[info.mint]?.amount ?? 0
                merged[info.mint] = TokenBalance(mint: info.mint, amount: existing + amount, decimals: info.tokenAmount.decimals)
            }
        }
        return merged.values.filter { $0.amount > 0 }.sorted { $0.mint < $1.mint }
    }

    /// Decimals of a mint, from its supply account.
    func tokenDecimals(mint: String) async throws -> Int {
        struct Supply: Decodable { let decimals: Int }
        return try await call("getTokenSupply", [mint], as: Valued<Supply>.self).value.decimals
    }

    /// Submits a signed transaction and returns its signature.
    func sendTransaction(base64: String) async throws -> String {
        try await call("sendTransaction",
                       [base64, ["encoding": "base64", "skipPreflight": false, "preflightCommitment": "confirmed", "maxRetries": 3]],
                       as: String.self)
    }

    func status(of signature: String) async throws -> ConfirmationStatus {
        struct Status: Decodable {
            let confirmationStatus: String?
            let err: AnyDecodable?
        }
        let statuses = try await call("getSignatureStatuses", [[signature], ["searchTransactionHistory": false]],
                                      as: Valued<[Status?]>.self).value
        guard let status = statuses.first ?? nil else { return .pending }
        if let err = status.err, !err.isNull { return .failed(err.description) }
        switch status.confirmationStatus {
        case "confirmed", "finalized": return .confirmed
        default: return .pending
        }
    }

    /// Polls until the transaction is confirmed, fails, or `timeout` elapses.
    func waitForConfirmation(_ signature: String, timeout: TimeInterval = 60, pollInterval: TimeInterval = 1.5) async throws -> ConfirmationStatus {
        let deadline = Date().addingTimeInterval(timeout)
        while Date() < deadline {
            let s = try await status(of: signature)
            if s != .pending { return s }
            try await Task.sleep(nanoseconds: UInt64(pollInterval * 1_000_000_000))
        }
        return .pending
    }
}

/// Decodes any JSON value, used for opaque RPC error objects.
struct AnyDecodable: Decodable, CustomStringConvertible {
    let description: String
    let isNull: Bool

    init(from decoder: Decoder) throws {
        let c = try decoder.singleValueContainer()
        if c.decodeNil() { description = "null"; isNull = true; return }
        isNull = false
        if let s = try? c.decode(String.self) { description = s }
        else if let d = try? c.decode(Double.self) { description = String(d) }
        else if let b = try? c.decode(Bool.self) { description = String(b) }
        else if let o = try? c.decode([String: AnyDecodable].self) {
            description = "{" + o.map { "\($0): \($1.description)" }.sorted().joined(separator: ", ") + "}"
        } else if let a = try? c.decode([AnyDecodable].self) {
            description = "[" + a.map(\.description).joined(separator: ", ") + "]"
        } else { description = "?" }
    }
}

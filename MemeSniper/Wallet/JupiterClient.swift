import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

struct JupiterQuote: Equatable {
    let inputMint: String
    let outputMint: String
    let inAmount: UInt64
    let outAmount: UInt64
    /// Minimum output after slippage.
    let otherAmountThreshold: UInt64
    let priceImpactPercent: Double
    let slippageBps: Int
    /// The quote exactly as returned, sent back unchanged to build the swap.
    let raw: Data
}

/// Jupiter swap aggregator (Swap API v1). Builds unsigned swap transactions; signing happens on device.
struct JupiterClient {
    var baseURL: URL
    var apiKey: String?
    var transport: HTTPTransport = URLSessionTransport()

    private var headers: [String: String] { apiKey.map { ["x-api-key": $0] } ?? [:] }

    func quote(inputMint: String, outputMint: String, amount: UInt64, slippageBps: Int) async throws -> JupiterQuote {
        guard amount > 0 else { throw TradingError.invalidAmount }
        var comps = URLComponents(url: baseURL.appendingPathComponent("quote"), resolvingAgainstBaseURL: false)!
        comps.queryItems = [
            URLQueryItem(name: "inputMint", value: inputMint),
            URLQueryItem(name: "outputMint", value: outputMint),
            URLQueryItem(name: "amount", value: String(amount)),
            URLQueryItem(name: "slippageBps", value: String(slippageBps)),
            URLQueryItem(name: "restrictIntermediateTokens", value: "true"),
        ]
        guard let url = comps.url else { throw HTTPError.invalidURL(baseURL.absoluteString) }
        let data = try await transport.send(.get(url, headers: headers))
        return try Self.parseQuote(data)
    }

    /// Returns the base64 unsigned transaction for `quote`, paid and signed by `userPublicKey`.
    func swapTransaction(for quote: JupiterQuote, userPublicKey: String, maxPriorityFeeLamports: UInt64) async throws -> String {
        let quoteObject = try JSONSerialization.jsonObject(with: quote.raw)
        let body: [String: Any] = [
            "quoteResponse": quoteObject,
            "userPublicKey": userPublicKey,
            "wrapAndUnwrapSol": true,
            "dynamicComputeUnitLimit": true,
            "dynamicSlippage": false,
            "prioritizationFeeLamports": [
                "priorityLevelWithMaxLamports": ["maxLamports": maxPriorityFeeLamports, "priorityLevel": "veryHigh"],
            ],
        ]
        let data = try await transport.send(.postJSON(baseURL.appendingPathComponent("swap"),
                                                      body: try JSONSerialization.data(withJSONObject: body), headers: headers))
        struct SwapResponse: Decodable { let swapTransaction: String }
        return try JSONDecoder().decode(SwapResponse.self, from: data).swapTransaction
    }

    static func parseQuote(_ data: Data) throws -> JupiterQuote {
        struct Wire: Decodable {
            let inputMint: String
            let outputMint: String
            let inAmount: String
            let outAmount: String
            let otherAmountThreshold: String
            let priceImpactPct: String?
            let slippageBps: Int
        }
        let w = try JSONDecoder().decode(Wire.self, from: data)
        guard let inAmount = UInt64(w.inAmount), let outAmount = UInt64(w.outAmount),
              let threshold = UInt64(w.otherAmountThreshold) else { throw HTTPError.invalidResponse }
        // priceImpactPct is a fraction ("0.0123" = 1.23 %).
        let impact = (Double(w.priceImpactPct ?? "0") ?? 0) * 100
        return JupiterQuote(inputMint: w.inputMint, outputMint: w.outputMint, inAmount: inAmount, outAmount: outAmount,
                            otherAmountThreshold: threshold, priceImpactPercent: abs(impact), slippageBps: w.slippageBps, raw: data)
    }
}

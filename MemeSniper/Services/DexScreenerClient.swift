import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

/// Public, keyless DexScreener API (https://docs.dexscreener.com). Read-only market data for Solana pairs.
struct DexScreenerClient {
    static let wrappedSOLMint = "So11111111111111111111111111111111111111112"

    var baseURL = URL(string: "https://api.dexscreener.com")!
    var transport: HTTPTransport = URLSessionTransport()

    // MARK: Wire types

    struct Pair: Decodable {
        struct TokenInfo: Decodable { let address: String; let name: String?; let symbol: String? }
        struct Txn: Decodable { let buys: Int?; let sells: Int? }
        struct Liquidity: Decodable { let usd: Double?; let base: Double?; let quote: Double? }
        struct Info: Decodable { let imageUrl: String? }

        let chainId: String
        let dexId: String?
        let pairAddress: String?
        let baseToken: TokenInfo
        let quoteToken: TokenInfo
        let priceNative: String?
        let priceUsd: String?
        let txns: [String: Txn]?
        let volume: [String: Double]?
        let priceChange: [String: Double]?
        let liquidity: Liquidity?
        let fdv: Double?
        let marketCap: Double?
        let pairCreatedAt: Double?
        let info: Info?
    }

    struct Profile: Decodable {
        let chainId: String
        let tokenAddress: String
    }

    private struct SearchResponse: Decodable { let pairs: [Pair]? }

    // MARK: Endpoints

    /// Latest token profiles on Solana (new and promoted tokens).
    func latestSolanaTokenAddresses() async throws -> [String] {
        let data = try await transport.send(.get(baseURL.appendingPathComponent("token-profiles/latest/v1")))
        let profiles = try JSONDecoder().decode([Profile].self, from: data)
        var seen = Set<String>()
        return profiles.filter { $0.chainId == "solana" && seen.insert($0.tokenAddress).inserted }.map(\.tokenAddress)
    }

    /// Pairs for up to 30 token addresses.
    func pairs(forTokens addresses: [String]) async throws -> [Pair] {
        guard !addresses.isEmpty else { return [] }
        var all: [Pair] = []
        for chunk in stride(from: 0, to: addresses.count, by: 30).map({ Array(addresses[$0..<min($0 + 30, addresses.count)]) }) {
            let url = baseURL.appendingPathComponent("tokens/v1/solana/" + chunk.joined(separator: ","))
            let data = try await transport.send(.get(url))
            all += try JSONDecoder().decode([Pair].self, from: data)
        }
        return all
    }

    func search(_ query: String) async throws -> [Pair] {
        var comps = URLComponents(url: baseURL.appendingPathComponent("latest/dex/search"), resolvingAgainstBaseURL: false)!
        comps.queryItems = [URLQueryItem(name: "q", value: query)]
        guard let url = comps.url else { throw HTTPError.invalidURL(query) }
        let data = try await transport.send(.get(url))
        return try JSONDecoder().decode(SearchResponse.self, from: data).pairs ?? []
    }

    /// SOL price in USD from the most liquid SOL pair quoted in a stablecoin.
    func solPriceUSD() async throws -> Double {
        let pairs = try await pairs(forTokens: [Self.wrappedSOLMint])
        let best = pairs
            .filter { $0.chainId == "solana" && $0.baseToken.address == Self.wrappedSOLMint && Double($0.priceUsd ?? "") != nil }
            .max { ($0.liquidity?.usd ?? 0) < ($1.liquidity?.usd ?? 0) }
        guard let price = best.flatMap({ Double($0.priceUsd ?? "") }), price > 0 else { throw HTTPError.invalidResponse }
        return price
    }

    // MARK: Mapping

    /// Converts pairs to tokens, keeping for each token its most liquid Solana pair.
    static func tokens(from pairs: [Pair], solPriceUSD: Double, detectedAt: Date, previous: [String: Token] = [:]) -> [Token] {
        var best: [String: Pair] = [:]
        for pair in pairs where pair.chainId == "solana" && pair.baseToken.address != wrappedSOLMint {
            let key = pair.baseToken.address
            if let current = best[key], (current.liquidity?.usd ?? 0) >= (pair.liquidity?.usd ?? 0) { continue }
            best[key] = pair
        }
        return best.values.compactMap { token(from: $0, solPriceUSD: solPriceUSD, detectedAt: previous[$0.baseToken.address]?.detectedAt ?? detectedAt) }
    }

    static func token(from pair: Pair, solPriceUSD: Double, detectedAt: Date) -> Token? {
        guard let priceUSD = Double(pair.priceUsd ?? ""), priceUSD > 0, solPriceUSD > 0 else { return nil }
        let priceSOL: Double
        if pair.quoteToken.address == wrappedSOLMint, let native = Double(pair.priceNative ?? ""), native > 0 {
            priceSOL = native
        } else {
            priceSOL = priceUSD / solPriceUSD
        }
        let created = pair.pairCreatedAt.map { Date(timeIntervalSince1970: $0 / 1000) } ?? detectedAt
        func txn(_ key: String) -> TxnCounts {
            TxnCounts(buys: pair.txns?[key]?.buys ?? 0, sells: pair.txns?[key]?.sells ?? 0)
        }
        return Token(
            address: pair.baseToken.address,
            name: pair.baseToken.name ?? "Unknown",
            symbol: pair.baseToken.symbol ?? "???",
            imageURL: pair.info?.imageUrl.flatMap(URL.init(string:)),
            pairAddress: pair.pairAddress, dexID: pair.dexId,
            createdAt: created, detectedAt: detectedAt,
            priceSOL: priceSOL, priceUSD: priceUSD,
            marketCapUSD: pair.marketCap ?? pair.fdv ?? 0,
            liquidityUSD: pair.liquidity?.usd ?? 0,
            volume24hUSD: pair.volume?["h24"] ?? 0,
            volume5mUSD: pair.volume?["m5"] ?? 0,
            priceChange5m: pair.priceChange?["m5"] ?? 0,
            priceChange1h: pair.priceChange?["h1"] ?? 0,
            priceChange24h: pair.priceChange?["h24"] ?? 0,
            txns5m: txn("m5"), txns24h: txn("h24"),
            source: .dexScreener, decimals: nil,
            topHoldersPercent: nil, mintAuthorityRevoked: nil, freezeAuthorityRevoked: nil, lpBurned: nil)
    }
}

import Foundation

/// Where a token's market data comes from. Simulated data is never presented as live.
enum MarketDataSource: String, Codable, CaseIterable, Identifiable {
    case simulated
    case dexScreener

    var id: String { rawValue }

    var isLive: Bool { self == .dexScreener }

    var badge: String {
        switch self {
        case .simulated: return "SIMULATED DATA"
        case .dexScreener: return "LIVE · DEXSCREENER"
        }
    }

    var title: String {
        switch self {
        case .simulated: return "Market simulator"
        case .dexScreener: return "DexScreener (public, live)"
        }
    }
}

struct TxnCounts: Codable, Hashable {
    var buys: Int
    var sells: Int

    static let zero = TxnCounts(buys: 0, sells: 0)

    var total: Int { buys + sells }

    /// Share of buys among all transactions, 0.5 when there is no activity.
    var buyRatio: Double { total == 0 ? 0.5 : Double(buys) / Double(total) }
}

/// Minimal identity of a token, used by the ledger so trades stay readable after a token disappears from the feed.
struct TokenRef: Codable, Hashable {
    let address: String
    let symbol: String
    let name: String
}

struct Token: Identifiable, Codable, Hashable {
    var id: String { address }

    /// Mint address. Simulated tokens start with "SIM", which is not valid base58, so they can never reach a real swap.
    let address: String
    var name: String
    var symbol: String
    var imageURL: URL?
    var pairAddress: String?
    var dexID: String?
    var createdAt: Date
    var detectedAt: Date

    /// Price of one token in SOL.
    var priceSOL: Double
    var priceUSD: Double
    var marketCapUSD: Double
    var liquidityUSD: Double
    var volume24hUSD: Double
    var volume5mUSD: Double
    /// Percent changes, e.g. 12.5 means +12.5 %.
    var priceChange5m: Double
    var priceChange1h: Double
    var priceChange24h: Double
    var txns5m: TxnCounts
    var txns24h: TxnCounts
    var source: MarketDataSource
    var decimals: Int?

    // Risk inputs. nil means "unknown" (the live feed does not provide them).
    var topHoldersPercent: Double?
    var mintAuthorityRevoked: Bool?
    var freezeAuthorityRevoked: Bool?
    var lpBurned: Bool?

    var ref: TokenRef { TokenRef(address: address, symbol: symbol, name: name) }

    func age(at now: Date) -> TimeInterval { max(0, now.timeIntervalSince(createdAt)) }

    var isSimulated: Bool { source == .simulated }
}

struct PricePoint: Codable, Hashable, Identifiable {
    var id: TimeInterval { timestamp.timeIntervalSinceReferenceDate }
    let timestamp: Date
    let priceSOL: Double
    /// Volume traded during the interval that ends at `timestamp`, in USD.
    let volumeUSD: Double
}

enum TokenSort: String, Codable, CaseIterable, Identifiable {
    case newest
    case volume
    case liquidity
    case movers
    case recentlyDetected

    var id: String { rawValue }

    var title: String {
        switch self {
        case .newest: return "Newest"
        case .volume: return "Volume"
        case .liquidity: return "Liquidity"
        case .movers: return "Movers"
        case .recentlyDetected: return "Detected"
        }
    }

    func sorted(_ tokens: [Token]) -> [Token] {
        switch self {
        case .newest: return tokens.sorted { $0.createdAt > $1.createdAt }
        case .volume: return tokens.sorted { $0.volume24hUSD > $1.volume24hUSD }
        case .liquidity: return tokens.sorted { $0.liquidityUSD > $1.liquidityUSD }
        case .movers: return tokens.sorted { abs($0.priceChange5m) > abs($1.priceChange5m) }
        case .recentlyDetected: return tokens.sorted { $0.detectedAt > $1.detectedAt }
        }
    }
}

extension Array where Element == Token {
    func matching(search: String) -> [Token] {
        let q = search.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard !q.isEmpty else { return self }
        return filter {
            $0.name.lowercased().contains(q) || $0.symbol.lowercased().contains(q) || $0.address.lowercased().hasPrefix(q)
        }
    }
}

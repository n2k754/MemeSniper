import Foundation

enum TradeSide: String, Codable {
    case buy
    case sell
}

/// Paper = simulated against virtual SOL. Live = real on-chain swap from the imported wallet.
enum TradingMode: String, Codable, CaseIterable, Identifiable {
    case paper
    case live

    var id: String { rawValue }
    var title: String { self == .paper ? "PAPER" : "LIVE" }
}

enum TradeReason: String, Codable {
    case manual
    case strategyEntry
    case takeProfit
    case stopLoss
    case maxHoldTime

    var title: String {
        switch self {
        case .manual: return "Manual"
        case .strategyEntry: return "Sniper entry"
        case .takeProfit: return "Take profit"
        case .stopLoss: return "Stop loss"
        case .maxHoldTime: return "Max hold time"
        }
    }
}

/// One executed fill. Immutable once recorded.
struct Trade: Identifiable, Codable, Hashable {
    let id: UUID
    let timestamp: Date
    let side: TradeSide
    let mode: TradingMode
    let positionID: UUID
    let token: TokenRef
    /// Number of tokens bought or sold.
    let quantity: Double
    /// Reference market price when the order was filled (SOL per token).
    let marketPriceSOL: Double
    /// Effective fill price after slippage (SOL per token).
    let fillPriceSOL: Double
    /// quantity × fill price.
    let grossSOL: Double
    let feeSOL: Double
    /// Buy: SOL debited (gross + fee). Sell: SOL credited (gross − fee).
    let netSOL: Double
    /// Sells only: net proceeds minus the cost basis released by this sale.
    let realizedPNLSOL: Double?
    let reason: TradeReason
    let signalID: String?
    /// Live trades only: the Solana transaction signature.
    let txSignature: String?
}

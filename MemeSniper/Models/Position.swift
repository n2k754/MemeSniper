import Foundation

enum PositionStatus: String, Codable {
    case open
    case closed
}

/// A position in one token. Buying a token you already hold adds to the open position (average entry).
///
/// Accounting model:
/// - `costBasisSOL` is the SOL still "invested" in the remaining quantity, entry fees included.
/// - Selling a fraction releases the same fraction of the cost basis; realized PNL = net proceeds − released cost.
/// - Unrealized PNL = quantity × current price − remaining cost basis (mark-to-market, before exit fees/slippage).
struct Position: Identifiable, Codable, Hashable {
    let id: UUID
    let mode: TradingMode
    let token: TokenRef
    var openedAt: Date
    var closedAt: Date?
    var status: PositionStatus

    /// Tokens still held.
    var quantity: Double
    /// Total tokens ever bought into this position.
    var boughtQuantity: Double
    var soldQuantity: Double

    var costBasisSOL: Double
    /// Total SOL spent on buys (gross + fees).
    var totalInvestedSOL: Double
    /// Σ quantity × fill price over buys.
    var boughtGrossSOL: Double
    /// Σ quantity × fill price over sells.
    var soldGrossSOL: Double
    /// Net SOL received from sells.
    var proceedsSOL: Double
    var realizedPNLSOL: Double
    var feesPaidSOL: Double

    var openedBy: TradeReason
    var closeReason: TradeReason?
    var signalID: String?

    var isOpen: Bool { status == .open }

    /// Average entry fill price (SOL per token), excluding fees.
    var entryPriceSOL: Double { boughtQuantity > 0 ? boughtGrossSOL / boughtQuantity : 0 }

    /// Average exit fill price (SOL per token), nil before any sale.
    var exitPriceSOL: Double? { soldQuantity > 0 ? soldGrossSOL / soldQuantity : nil }

    func marketValue(at priceSOL: Double) -> Double { quantity * priceSOL }

    func unrealizedPNL(at priceSOL: Double) -> Double { isOpen ? marketValue(at: priceSOL) - costBasisSOL : 0 }

    func unrealizedPNLPercent(at priceSOL: Double) -> Double {
        costBasisSOL > 0 ? unrealizedPNL(at: priceSOL) / costBasisSOL * 100 : 0
    }

    var realizedPNLPercent: Double { totalInvestedSOL > 0 ? realizedPNLSOL / totalInvestedSOL * 100 : 0 }

    func duration(now: Date) -> TimeInterval { (closedAt ?? now).timeIntervalSince(openedAt) }

    var isWin: Bool { realizedPNLSOL > 0 }
}

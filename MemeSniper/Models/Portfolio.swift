import Foundation

struct EquityPoint: Codable, Hashable, Identifiable {
    var id: TimeInterval { timestamp.timeIntervalSinceReferenceDate }
    let timestamp: Date
    let equitySOL: Double
}

/// Complete persisted state of the paper-trading account.
struct PortfolioState: Codable, Equatable {
    var startingBalanceSOL: Double
    var cashSOL: Double
    var ledger: PositionLedger
    var equityHistory: [EquityPoint]
    var createdAt: Date

    init(startingBalanceSOL: Double, now: Date) {
        self.startingBalanceSOL = startingBalanceSOL
        self.cashSOL = startingBalanceSOL
        self.ledger = PositionLedger(mode: .paper)
        self.equityHistory = [EquityPoint(timestamp: now, equitySOL: startingBalanceSOL)]
        self.createdAt = now
    }

    var positions: [Position] { ledger.positions }
    var trades: [Trade] { ledger.trades }
    var openPositions: [Position] { ledger.openPositions }
    var closedPositions: [Position] { ledger.closedPositions }
}

/// Derived figures shown on the dashboard. Prices are SOL per token keyed by mint address.
struct PortfolioMetrics: Equatable {
    var cashSOL: Double
    var positionsValueSOL: Double
    var totalValueSOL: Double
    var unrealizedPNLSOL: Double
    var realizedPNLSOL: Double
    var totalPNLSOL: Double
    var totalPNLPercent: Double
    var dailyPNLSOL: Double
    var dailyRealizedPNLSOL: Double
    var tradeCount: Int
    var closedCount: Int
    var wins: Int
    var losses: Int
    var winRate: Double

    static func compute(state: PortfolioState, prices: [String: Double], now: Date, calendar: Calendar = .current) -> PortfolioMetrics {
        let open = state.openPositions
        // A position whose token left the feed is valued at its last fill price.
        let positionsValue = open.reduce(0.0) { $0 + $1.marketValue(at: prices[$1.token.address] ?? lastPrice(of: $1, in: state)) }
        let costBasis = open.reduce(0.0) { $0 + $1.costBasisSOL }
        let realized = state.positions.reduce(0.0) { $0 + $1.realizedPNLSOL }
        let total = state.cashSOL + positionsValue
        let totalPNL = total - state.startingBalanceSOL
        let closed = state.closedPositions
        let wins = closed.filter { $0.realizedPNLSOL > 0 }.count
        let dayStart = calendar.startOfDay(for: now)
        let dailyRealized = state.trades
            .filter { $0.timestamp >= dayStart }
            .reduce(0.0) { $0 + ($1.realizedPNLSOL ?? 0) }
        let dayOpenEquity = equity(atStartOf: dayStart, state: state)

        return PortfolioMetrics(
            cashSOL: state.cashSOL,
            positionsValueSOL: positionsValue,
            totalValueSOL: total,
            unrealizedPNLSOL: positionsValue - costBasis,
            realizedPNLSOL: realized,
            totalPNLSOL: totalPNL,
            totalPNLPercent: state.startingBalanceSOL > 0 ? totalPNL / state.startingBalanceSOL * 100 : 0,
            dailyPNLSOL: total - dayOpenEquity,
            dailyRealizedPNLSOL: dailyRealized,
            tradeCount: state.trades.count,
            closedCount: closed.count,
            wins: wins,
            losses: closed.count - wins,
            winRate: closed.isEmpty ? 0 : Double(wins) / Double(closed.count) * 100
        )
    }

    /// Equity at the start of the day: the last recorded point before midnight,
    /// or the starting balance if the account was created today.
    static func equity(atStartOf dayStart: Date, state: PortfolioState) -> Double {
        if let last = state.equityHistory.last(where: { $0.timestamp < dayStart }) { return last.equitySOL }
        if state.createdAt >= dayStart { return state.startingBalanceSOL }
        return state.equityHistory.first?.equitySOL ?? state.startingBalanceSOL
    }

    static func lastPrice(of position: Position, in state: PortfolioState) -> Double {
        state.trades.last(where: { $0.positionID == position.id })?.fillPriceSOL ?? position.entryPriceSOL
    }
}

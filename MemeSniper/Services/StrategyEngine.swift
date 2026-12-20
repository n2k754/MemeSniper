import Foundation

enum StrategyAction: Equatable {
    case enter(token: TokenRef, amountSOL: Double, priceSOL: Double, signalID: String)
    case exit(positionID: UUID, priceSOL: Double, reason: TradeReason)
}

struct StrategyEvaluation: Equatable {
    var actions: [StrategyAction] = []
    var dailyLossLimitReached = false
    /// Number of tokens that passed every entry filter this round.
    var eligibleCount = 0
    /// Why candidates were skipped (for the activity log), keyed by token symbol.
    var skipped: [String: String] = [:]

    var entries: [StrategyAction] { actions.filter { if case .enter = $0 { return true } else { return false } } }
    var exits: [StrategyAction] { actions.filter { if case .exit = $0 { return true } else { return false } } }
}

/// Pure decision logic of the sniper. It reads market data and the account, and returns actions;
/// executing them is the job of `PaperTradingEngine` (or the live service).
struct StrategyEngine {
    var config: StrategyConfig
    var execution: ExecutionSettings

    static func entrySignalID(for token: Token) -> String { "entry:\(token.address)" }

    /// Evaluates exits first, then entries.
    /// - Parameters:
    ///   - ledger: positions of the mode being traded.
    ///   - availableSOL: spendable balance (virtual cash, or wallet balance for live).
    ///   - equitySOL: total account value used for the exposure limit.
    func evaluate(tokens: [Token], ledger: PositionLedger, availableSOL: Double, equitySOL: Double,
                  allowEntries: Bool, now: Date, calendar: Calendar = .current) -> StrategyEvaluation {
        var result = StrategyEvaluation()
        let prices = Dictionary(tokens.map { ($0.address, $0.priceSOL) }, uniquingKeysWith: { a, _ in a })

        // Exits: take profit, stop loss, max hold time.
        var exitingIDs = Set<UUID>()
        for position in ledger.openPositions {
            guard let price = prices[position.token.address], price > 0 else { continue }
            if let reason = exitReason(for: position, price: price, now: now) {
                result.actions.append(.exit(positionID: position.id, priceSOL: price, reason: reason))
                exitingIDs.insert(position.id)
            }
        }

        // Daily loss limit uses realized PNL of the current calendar day.
        let dayStart = calendar.startOfDay(for: now)
        let dailyRealized = ledger.realizedPNL(since: dayStart)
        if config.maxDailyLossSOL > 0 && dailyRealized <= -config.maxDailyLossSOL {
            result.dailyLossLimitReached = true
        }

        guard config.isEnabled, allowEntries, !result.dailyLossLimitReached else { return result }

        let size = config.entrySizeSOL
        guard size > 0 else { return result }

        var openCount = ledger.openPositions.filter { !exitingIDs.contains($0.id) }.count
        var cash = availableSOL
        var exposure = ledger.openPositions
            .filter { !exitingIDs.contains($0.id) }
            .reduce(0.0) { $0 + $1.marketValue(at: prices[$1.token.address] ?? $1.entryPriceSOL) }
        let held = Set(ledger.openPositions.map(\.token.address))

        // Strongest momentum first.
        let candidates = tokens.sorted { $0.priceChange5m > $1.priceChange5m }
        for token in candidates {
            if let reason = entryRejection(token: token, held: held, ledger: ledger, now: now) {
                result.skipped[token.symbol] = reason
                continue
            }
            result.eligibleCount += 1
            if openCount >= config.maxOpenPositions {
                result.skipped[token.symbol] = "max open positions"
                continue
            }
            let cost = size + max(0, execution.feeSOL)
            if cost > cash + 1e-12 {
                result.skipped[token.symbol] = "insufficient balance"
                continue
            }
            if equitySOL <= 0 || (exposure + size) / equitySOL * 100 > config.maxExposurePercent + 1e-9 {
                result.skipped[token.symbol] = "max exposure"
                continue
            }
            result.actions.append(.enter(token: token.ref, amountSOL: size, priceSOL: token.priceSOL,
                                         signalID: Self.entrySignalID(for: token)))
            openCount += 1
            cash -= cost
            exposure += size
        }
        return result
    }

    func exitReason(for position: Position, price: Double, now: Date) -> TradeReason? {
        let pnl = position.unrealizedPNLPercent(at: price)
        if config.takeProfitPercent > 0 && pnl >= config.takeProfitPercent { return .takeProfit }
        if config.stopLossPercent > 0 && pnl <= -config.stopLossPercent { return .stopLoss }
        if config.maxHoldMinutes > 0 && now.timeIntervalSince(position.openedAt) >= config.maxHoldMinutes * 60 {
            return .maxHoldTime
        }
        return nil
    }

    /// nil when the token passes every entry filter.
    func entryRejection(token: Token, held: Set<String>, ledger: PositionLedger, now: Date) -> String? {
        if ledger.hasProcessed(signalID: Self.entrySignalID(for: token)) { return "already traded" }
        if held.contains(token.address) { return "already held" }
        guard token.priceSOL.isFinite, token.priceSOL > 0 else { return "no price" }
        if token.liquidityUSD < config.minLiquidityUSD { return "liquidity too low" }
        if config.maxTokenAgeMinutes > 0 && token.age(at: now) > config.maxTokenAgeMinutes * 60 { return "too old" }
        if token.volume24hUSD < config.minVolumeUSD { return "volume too low" }
        if token.priceChange5m < config.minPriceChange5mPercent { return "momentum too low" }
        if token.priceChange5m > config.maxPriceChange5mPercent { return "already pumped" }
        if token.txns5m.total < config.minTxns5m { return "too few transactions" }
        if token.txns5m.buyRatio < config.minBuyRatio { return "sell pressure" }
        return nil
    }
}

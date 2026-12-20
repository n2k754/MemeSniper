import Foundation

/// Estimated result of a simulated order, shown before confirming.
struct OrderQuote: Equatable {
    let side: TradeSide
    let quantity: Double
    let marketPriceSOL: Double
    let fillPriceSOL: Double
    let grossSOL: Double
    let feeSOL: Double
    /// Buy: total debited. Sell: total credited.
    let netSOL: Double
}

/// Executes simulated orders against a virtual SOL balance. It never touches a blockchain.
///
/// Fill model:
/// - Buy `amountSOL`: fill = market × (1 + slippage), quantity = amountSOL / fill, debit = amountSOL + fee.
/// - Sell `q` tokens: fill = market × (1 − slippage), gross = q × fill, credit = gross − min(fee, gross).
struct PaperTradingEngine {
    private(set) var state: PortfolioState
    var execution: ExecutionSettings

    /// Minimum spacing between automatic equity snapshots.
    static let equitySnapshotInterval: TimeInterval = 15
    static let maxEquityPoints = 3_000

    init(state: PortfolioState, execution: ExecutionSettings) {
        self.state = state
        self.execution = execution
    }

    var cashSOL: Double { state.cashSOL }

    // MARK: Quotes

    func quoteBuy(amountSOL: Double, marketPriceSOL: Double) throws -> OrderQuote {
        guard amountSOL.isFinite, amountSOL > 0 else { throw TradingError.invalidAmount }
        guard marketPriceSOL.isFinite, marketPriceSOL > 0 else { throw TradingError.invalidPrice }
        let fill = marketPriceSOL * (1 + slippage)
        let fee = max(0, execution.feeSOL)
        return OrderQuote(side: .buy, quantity: amountSOL / fill, marketPriceSOL: marketPriceSOL,
                          fillPriceSOL: fill, grossSOL: amountSOL, feeSOL: fee, netSOL: amountSOL + fee)
    }

    func quoteSell(quantity: Double, marketPriceSOL: Double) throws -> OrderQuote {
        guard quantity.isFinite, quantity > 0 else { throw TradingError.invalidQuantity }
        guard marketPriceSOL.isFinite, marketPriceSOL > 0 else { throw TradingError.invalidPrice }
        let fill = marketPriceSOL * (1 - slippage)
        let gross = quantity * fill
        let fee = min(max(0, execution.feeSOL), gross)
        return OrderQuote(side: .sell, quantity: quantity, marketPriceSOL: marketPriceSOL,
                          fillPriceSOL: fill, grossSOL: gross, feeSOL: fee, netSOL: gross - fee)
    }

    /// Largest amount that can be spent once the fee is paid.
    var maxBuyAmountSOL: Double { max(0, state.cashSOL - max(0, execution.feeSOL)) }

    // MARK: Orders

    @discardableResult
    mutating func buy(token: TokenRef, amountSOL: Double, marketPriceSOL: Double, reason: TradeReason,
                      signalID: String? = nil, at now: Date) throws -> Trade {
        let quote = try quoteBuy(amountSOL: amountSOL, marketPriceSOL: marketPriceSOL)
        // Small tolerance so "max" buys are not rejected because of floating-point noise.
        guard quote.netSOL <= state.cashSOL + 1e-12 else {
            throw TradingError.insufficientBalance(required: quote.netSOL, available: state.cashSOL)
        }
        let trade = try state.ledger.recordBuy(
            token: token, quantity: quote.quantity, grossSOL: quote.grossSOL, feeSOL: quote.feeSOL,
            marketPriceSOL: marketPriceSOL, reason: reason, signalID: signalID, at: now)
        state.cashSOL = max(0, state.cashSOL - trade.netSOL)
        return trade
    }

    /// Sells a fraction (0, 1] of an open position.
    @discardableResult
    mutating func sell(positionID: UUID, fraction: Double, marketPriceSOL: Double, reason: TradeReason,
                       at now: Date) throws -> Trade {
        guard fraction.isFinite, fraction > 0, fraction <= 1 else { throw TradingError.invalidQuantity }
        guard let position = state.ledger.position(id: positionID) else { throw TradingError.positionNotFound }
        guard position.isOpen else { throw TradingError.positionClosed }
        let quantity = fraction >= 1 ? position.quantity : position.quantity * fraction
        return try sell(positionID: positionID, quantity: quantity, marketPriceSOL: marketPriceSOL, reason: reason, at: now)
    }

    @discardableResult
    mutating func sell(positionID: UUID, quantity: Double, marketPriceSOL: Double, reason: TradeReason,
                       at now: Date) throws -> Trade {
        guard let position = state.ledger.position(id: positionID) else { throw TradingError.positionNotFound }
        guard position.mode == .paper else { throw TradingError.modeMismatch }
        guard position.isOpen else { throw TradingError.positionClosed }
        guard quantity <= position.quantity * (1 + PositionLedger.dustTolerance) else {
            throw TradingError.quantityExceedsPosition(requested: quantity, available: position.quantity)
        }
        let quote = try quoteSell(quantity: min(quantity, position.quantity), marketPriceSOL: marketPriceSOL)
        let trade = try state.ledger.recordSell(
            positionID: positionID, quantity: quote.quantity, grossSOL: quote.grossSOL, feeSOL: quote.feeSOL,
            marketPriceSOL: marketPriceSOL, reason: reason, at: now)
        state.cashSOL += trade.netSOL
        return trade
    }

    /// Marks a signal as consumed without trading.
    mutating func consume(signalID: String) { state.ledger.markProcessed(signalID: signalID) }

    // MARK: Equity

    func equity(prices: [String: Double]) -> Double {
        PortfolioMetrics.compute(state: state, prices: prices, now: Date()).totalValueSOL
    }

    /// Appends an equity snapshot, at most one per `minInterval` unless `force` is set.
    mutating func recordEquity(prices: [String: Double], at now: Date, force: Bool = false,
                               minInterval: TimeInterval = PaperTradingEngine.equitySnapshotInterval) {
        if !force, let last = state.equityHistory.last, now.timeIntervalSince(last.timestamp) < minInterval { return }
        let value = PortfolioMetrics.compute(state: state, prices: prices, now: now).totalValueSOL
        state.equityHistory.append(EquityPoint(timestamp: now, equitySOL: value))
        if state.equityHistory.count > Self.maxEquityPoints {
            state.equityHistory = Self.downsample(state.equityHistory, to: Self.maxEquityPoints * 2 / 3)
        }
    }

    // MARK: Reset

    mutating func reset(startingBalanceSOL: Double, at now: Date) {
        state = PortfolioState(startingBalanceSOL: max(0, startingBalanceSOL), now: now)
    }

    mutating func replaceState(_ newState: PortfolioState) { state = newState }

    private var slippage: Double { max(0, min(execution.slippagePercent, 50)) / 100 }

    /// Keeps the first and last points and evenly thins the rest.
    static func downsample(_ points: [EquityPoint], to target: Int) -> [EquityPoint] {
        guard points.count > target, target >= 2 else { return points }
        let step = Double(points.count - 1) / Double(target - 1)
        return (0..<target).map { points[Int((Double($0) * step).rounded())] }
    }
}

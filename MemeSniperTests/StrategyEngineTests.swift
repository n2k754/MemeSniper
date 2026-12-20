import XCTest
#if SWIFT_PACKAGE
@testable import MemeSniperCore
#else
@testable import MemeSniper
#endif

final class StrategyEngineTests: XCTestCase {
    let t0 = Fixtures.t0
    var config = StrategyConfig()
    let execution = ExecutionSettings(slippagePercent: 0, feeSOL: 0.001)

    override func setUp() {
        config = StrategyConfig()
        config.buyAmountSOL = 0.5
        config.maxPositionSizeSOL = 1
        config.maxOpenPositions = 3
        config.maxExposurePercent = 100
        config.takeProfitPercent = 50
        config.stopLossPercent = 20
        config.maxDailyLossSOL = 1
        config.minLiquidityUSD = 10_000
        config.maxTokenAgeMinutes = 60
        config.minVolumeUSD = 5_000
        config.minPriceChange5mPercent = 5
        config.maxPriceChange5mPercent = 300
        config.minBuyRatio = 0.55
        config.minTxns5m = 10
    }

    private func evaluate(_ tokens: [Token], _ engine: PaperTradingEngine, allowEntries: Bool = true) -> StrategyEvaluation {
        let prices = Dictionary(uniqueKeysWithValues: tokens.map { ($0.address, $0.priceSOL) })
        let equity = PortfolioMetrics.compute(state: engine.state, prices: prices, now: t0).totalValueSOL
        return StrategyEngine(config: config, execution: execution)
            .evaluate(tokens: tokens, ledger: engine.state.ledger, availableSOL: engine.cashSOL, equitySOL: equity,
                      allowEntries: allowEntries, now: t0)
    }

    // MARK: Entries

    func testEligibleTokenProducesEntry() {
        let token = Fixtures.token("GOOD")
        let result = evaluate([token], Fixtures.engine())
        XCTAssertEqual(result.actions, [.enter(token: token.ref, amountSOL: 0.5, priceSOL: token.priceSOL, signalID: "entry:SIMGOOD")])
        XCTAssertEqual(result.eligibleCount, 1)
    }

    func testEntrySizeIsCappedByMaxPositionSize() {
        config.buyAmountSOL = 2
        config.maxPositionSizeSOL = 0.75
        let result = evaluate([Fixtures.token()], Fixtures.engine())
        guard case let .enter(_, amount, _, _)? = result.actions.first else { return XCTFail("no entry") }
        XCTAssertEqual(amount, 0.75)
    }

    func testFiltersRejectIneligibleTokens() {
        let tokens = [
            Fixtures.token("LOWLIQ", liquidity: 5_000),
            Fixtures.token("OLD", ageMinutes: 120),
            Fixtures.token("LOWVOL", volume: 1_000),
            Fixtures.token("FLAT", change5m: 1),
            Fixtures.token("PUMPED", change5m: 900),
            Fixtures.token("DUMPY", buys: 10, sells: 30),
            Fixtures.token("QUIET", buys: 3, sells: 2),
            Fixtures.token("NOPRICE", price: 0),
        ]
        let result = evaluate(tokens, Fixtures.engine())
        XCTAssertTrue(result.actions.isEmpty)
        XCTAssertEqual(result.skipped["LOWLIQ"], "liquidity too low")
        XCTAssertEqual(result.skipped["OLD"], "too old")
        XCTAssertEqual(result.skipped["LOWVOL"], "volume too low")
        XCTAssertEqual(result.skipped["FLAT"], "momentum too low")
        XCTAssertEqual(result.skipped["PUMPED"], "already pumped")
        XCTAssertEqual(result.skipped["DUMPY"], "sell pressure")
        XCTAssertEqual(result.skipped["QUIET"], "too few transactions")
        XCTAssertEqual(result.skipped["NOPRICE"], "no price")
    }

    func testMaxOpenPositions() throws {
        var engine = Fixtures.engine()
        for s in ["A", "B", "C"] { try engine.buy(token: Fixtures.ref(s), amountSOL: 0.5, marketPriceSOL: 1e-6, reason: .manual, at: t0) }
        let held = ["A", "B", "C"].map { Fixtures.token($0, change5m: 0) }   // no exits, no re-entries
        let result = evaluate(held + [Fixtures.token("D"), Fixtures.token("E")], engine)
        XCTAssertTrue(result.entries.isEmpty)
        XCTAssertEqual(result.skipped["D"], "max open positions")
    }

    func testEntriesInOneRoundRespectMaxOpenPositions() {
        let tokens = (1...6).map { Fixtures.token("T\($0)", change5m: Double(10 + $0)) }
        let result = evaluate(tokens, Fixtures.engine())
        XCTAssertEqual(result.entries.count, 3)
        // Highest momentum first.
        guard case let .enter(first, _, _, _) = result.entries[0] else { return XCTFail() }
        XCTAssertEqual(first.symbol, "T6")
    }

    func testMaxExposure() throws {
        config.maxExposurePercent = 10           // 10 % of 10 SOL = 1 SOL
        var engine = Fixtures.engine(balance: 10, fee: 0, slippage: 0)
        try engine.buy(token: Fixtures.ref("A"), amountSOL: 0.8, marketPriceSOL: 1e-6, reason: .manual, at: t0)
        let result = evaluate([Fixtures.token("A", price: 1e-6, change5m: 0), Fixtures.token("B")], engine)
        XCTAssertTrue(result.entries.isEmpty, "0.8 + 0.5 SOL exceeds the 1 SOL exposure limit")
        XCTAssertEqual(result.skipped["B"], "max exposure")

        config.maxExposurePercent = 15
        XCTAssertEqual(evaluate([Fixtures.token("A", price: 1e-6, change5m: 0), Fixtures.token("B")], engine).entries.count, 1)
    }

    func testInsufficientBalanceBlocksEntry() {
        let result = evaluate([Fixtures.token()], Fixtures.engine(balance: 0.4))
        XCTAssertTrue(result.entries.isEmpty)
        XCTAssertEqual(result.skipped["TEST"], "insufficient balance")
    }

    func testDuplicateSignalNotReEntered() throws {
        var engine = Fixtures.engine()
        let token = Fixtures.token()
        let buy = try engine.buy(token: token.ref, amountSOL: 0.5, marketPriceSOL: token.priceSOL, reason: .strategyEntry,
                                 signalID: StrategyEngine.entrySignalID(for: token), at: t0)
        try engine.sell(positionID: buy.positionID, fraction: 1, marketPriceSOL: token.priceSOL, reason: .manual, at: t0)
        let result = evaluate([token], engine)
        XCTAssertTrue(result.entries.isEmpty)
        XCTAssertEqual(result.skipped["TEST"], "already traded")
    }

    func testAlreadyHeldTokenNotBoughtAgain() throws {
        var engine = Fixtures.engine()
        let token = Fixtures.token()
        try engine.buy(token: token.ref, amountSOL: 0.5, marketPriceSOL: token.priceSOL, reason: .manual, at: t0)
        XCTAssertEqual(evaluate([token], engine).skipped["TEST"], "already held")
    }

    func testDisabledStrategyOrStoppedBotOpensNothing() {
        config.isEnabled = false
        XCTAssertTrue(evaluate([Fixtures.token()], Fixtures.engine()).entries.isEmpty)
        config.isEnabled = true
        XCTAssertTrue(evaluate([Fixtures.token()], Fixtures.engine(), allowEntries: false).entries.isEmpty)
    }

    // MARK: Exits

    func testTakeProfitTriggersAtThreshold() throws {
        var engine = Fixtures.engine(fee: 0, slippage: 0)
        let buy = try engine.buy(token: Fixtures.ref(), amountSOL: 1, marketPriceSOL: 1e-6, reason: .manual, at: t0)
        XCTAssertTrue(evaluate([Fixtures.token(price: 1.49e-6, change5m: 0)], engine).exits.isEmpty)
        let result = evaluate([Fixtures.token(price: 1.5001e-6, change5m: 0)], engine)
        XCTAssertEqual(result.exits, [.exit(positionID: buy.positionID, priceSOL: 1.5001e-6, reason: .takeProfit)])
    }

    func testStopLossTriggersAtThreshold() throws {
        var engine = Fixtures.engine(fee: 0, slippage: 0)
        let buy = try engine.buy(token: Fixtures.ref(), amountSOL: 1, marketPriceSOL: 1e-6, reason: .manual, at: t0)
        XCTAssertTrue(evaluate([Fixtures.token(price: 0.81e-6, change5m: 0)], engine).exits.isEmpty)
        let result = evaluate([Fixtures.token(price: 0.7999e-6, change5m: 0)], engine)
        XCTAssertEqual(result.exits, [.exit(positionID: buy.positionID, priceSOL: 0.7999e-6, reason: .stopLoss)])
    }

    func testStopLossAccountsForEntryFees() throws {
        // Fees are part of the cost basis, so a flat price is already a small loss.
        var engine = Fixtures.engine(fee: 0.3, slippage: 0)   // cost 1.3, value 1 → −23 %
        config.stopLossPercent = 20
        try engine.buy(token: Fixtures.ref(), amountSOL: 1, marketPriceSOL: 1e-6, reason: .manual, at: t0)
        XCTAssertEqual(evaluate([Fixtures.token(price: 1e-6, change5m: 0)], engine).exits.count, 1)
    }

    func testMaxHoldTimeExit() throws {
        config.maxHoldMinutes = 10
        var engine = Fixtures.engine(fee: 0, slippage: 0)
        try engine.buy(token: Fixtures.ref(), amountSOL: 1, marketPriceSOL: 1e-6, reason: .manual, at: t0.addingTimeInterval(-601))
        guard case .exit(_, _, .maxHoldTime)? = evaluate([Fixtures.token(change5m: 0)], engine).exits.first else {
            return XCTFail("expected time exit")
        }
    }

    func testExitsStillEvaluatedWhenEntriesBlocked() throws {
        var engine = Fixtures.engine(fee: 0, slippage: 0)
        try engine.buy(token: Fixtures.ref(), amountSOL: 1, marketPriceSOL: 1e-6, reason: .manual, at: t0)
        let result = evaluate([Fixtures.token(price: 2e-6)], engine, allowEntries: false)
        XCTAssertEqual(result.exits.count, 1)
    }

    // MARK: Daily loss

    func testDailyLossLimitBlocksEntries() throws {
        var engine = Fixtures.engine(fee: 0, slippage: 0)
        let buy = try engine.buy(token: Fixtures.ref("L"), amountSOL: 2, marketPriceSOL: 1e-6, reason: .manual, at: t0)
        try engine.sell(positionID: buy.positionID, fraction: 1, marketPriceSOL: 0.45e-6, reason: .stopLoss, at: t0)   // −1.1 SOL
        let result = evaluate([Fixtures.token("NEW")], engine)
        XCTAssertTrue(result.dailyLossLimitReached)
        XCTAssertTrue(result.entries.isEmpty)
    }

    func testDailyLossBelowLimitAllowsEntries() throws {
        var engine = Fixtures.engine(fee: 0, slippage: 0)
        let buy = try engine.buy(token: Fixtures.ref("L"), amountSOL: 2, marketPriceSOL: 1e-6, reason: .manual, at: t0)
        try engine.sell(positionID: buy.positionID, fraction: 1, marketPriceSOL: 0.6e-6, reason: .stopLoss, at: t0)    // −0.8 SOL
        let result = evaluate([Fixtures.token("NEW")], engine)
        XCTAssertFalse(result.dailyLossLimitReached)
        XCTAssertEqual(result.entries.count, 1)
    }

    func testYesterdaysLossesDoNotCount() throws {
        var engine = Fixtures.engine(fee: 0, slippage: 0)
        let yesterday = t0.addingTimeInterval(-86_400 * 2)
        let buy = try engine.buy(token: Fixtures.ref("L"), amountSOL: 3, marketPriceSOL: 1e-6, reason: .manual, at: yesterday)
        try engine.sell(positionID: buy.positionID, fraction: 1, marketPriceSOL: 0.1e-6, reason: .stopLoss, at: yesterday)
        XCTAssertFalse(evaluate([Fixtures.token("NEW")], engine).dailyLossLimitReached)
    }

    // MARK: End to end

    func testExecutingActionsThroughEngineKeepsLimits() throws {
        var engine = Fixtures.engine(balance: 2, fee: 0.001, slippage: 1)
        let tokens = (1...5).map { Fixtures.token("T\($0)", change5m: Double(10 + $0)) }
        let result = evaluate(tokens, engine)
        for case let .enter(token, amount, price, signal) in result.actions {
            try engine.buy(token: token, amountSOL: amount, marketPriceSOL: price, reason: .strategyEntry, signalID: signal, at: t0)
        }
        XCTAssertEqual(engine.state.openPositions.count, 3)
        XCTAssertGreaterThanOrEqual(engine.cashSOL, 0)
        // Running the same evaluation again opens nothing new.
        XCTAssertTrue(evaluate(tokens, engine).entries.isEmpty)
    }
}

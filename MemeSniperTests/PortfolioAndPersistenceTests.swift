import XCTest
#if SWIFT_PACKAGE
@testable import MemeSniperCore
#else
@testable import MemeSniper
#endif

final class PortfolioMetricsTests: XCTestCase {
    let t0 = Fixtures.t0

    func testWinRateAndCounts() throws {
        var engine = Fixtures.engine(fee: 0, slippage: 0)
        for (sym, exit) in [("A", 2.0), ("B", 0.5), ("C", 1.5)] {
            let b = try engine.buy(token: Fixtures.ref(sym), amountSOL: 1, marketPriceSOL: 1, reason: .manual, at: t0)
            try engine.sell(positionID: b.positionID, fraction: 1, marketPriceSOL: exit, reason: .manual, at: t0)
        }
        try engine.buy(token: Fixtures.ref("OPEN"), amountSOL: 1, marketPriceSOL: 1, reason: .manual, at: t0)
        let m = PortfolioMetrics.compute(state: engine.state, prices: [Fixtures.ref("OPEN").address: 1.2], now: t0)
        XCTAssertEqual(m.tradeCount, 7)
        XCTAssertEqual(m.closedCount, 3)
        XCTAssertEqual(m.wins, 2)
        XCTAssertEqual(m.losses, 1)
        XCTAssertClose(m.winRate, 200.0 / 3)
        XCTAssertClose(m.realizedPNLSOL, 1.0)            // +1 −0.5 +0.5
        XCTAssertClose(m.unrealizedPNLSOL, 0.2)
        XCTAssertClose(m.totalPNLSOL, 1.2)
        XCTAssertClose(m.totalPNLPercent, 12)
        XCTAssertClose(m.totalValueSOL, 11.2)
    }

    func testEmptyAccountMetrics() {
        let m = PortfolioMetrics.compute(state: Fixtures.engine().state, prices: [:], now: t0)
        XCTAssertEqual(m.winRate, 0)
        XCTAssertEqual(m.totalPNLSOL, 0)
        XCTAssertEqual(m.dailyPNLSOL, 0)
    }

    func testDailyPNLUsesEquityAtStartOfDay() throws {
        let cal = Calendar(identifier: .gregorian)
        let dayStart = cal.startOfDay(for: t0)
        var state = PortfolioState(startingBalanceSOL: 10, now: dayStart.addingTimeInterval(-86_400))
        state.equityHistory.append(EquityPoint(timestamp: dayStart.addingTimeInterval(-60), equitySOL: 12))
        var engine = PaperTradingEngine(state: state, execution: ExecutionSettings(slippagePercent: 0, feeSOL: 0))
        let b = try engine.buy(token: Fixtures.ref(), amountSOL: 1, marketPriceSOL: 1, reason: .manual, at: dayStart.addingTimeInterval(60))
        try engine.sell(positionID: b.positionID, fraction: 1, marketPriceSOL: 1.5, reason: .manual, at: dayStart.addingTimeInterval(120))
        let m = PortfolioMetrics.compute(state: engine.state, prices: [:], now: dayStart.addingTimeInterval(200), calendar: cal)
        XCTAssertClose(m.totalValueSOL, 10.5)
        XCTAssertClose(m.dailyPNLSOL, 10.5 - 12)
        XCTAssertClose(m.dailyRealizedPNLSOL, 0.5)
    }

    func testPositionWhoseTokenLeftFeedIsValuedAtLastFill() throws {
        var engine = Fixtures.engine(fee: 0, slippage: 0)
        try engine.buy(token: Fixtures.ref(), amountSOL: 1, marketPriceSOL: 0.5, reason: .manual, at: t0)
        let m = PortfolioMetrics.compute(state: engine.state, prices: [:], now: t0)
        XCTAssertClose(m.positionsValueSOL, 1)
        XCTAssertClose(m.totalValueSOL, 10)
    }
}

/// The SwiftData layer stores exactly these Codable values; these tests check they survive a round trip.
final class PersistenceRoundTripTests: XCTestCase {
    let t0 = Fixtures.t0

    func testPortfolioStateRoundTrip() throws {
        var engine = Fixtures.engine()
        let b = try engine.buy(token: Fixtures.ref("A"), amountSOL: 1, marketPriceSOL: 1e-5, reason: .strategyEntry, signalID: "entry:A", at: t0)
        try engine.sell(positionID: b.positionID, fraction: 0.5, marketPriceSOL: 2e-5, reason: .takeProfit, at: t0.addingTimeInterval(30))
        try engine.buy(token: Fixtures.ref("B"), amountSOL: 0.3, marketPriceSOL: 3e-7, reason: .manual, at: t0.addingTimeInterval(40))
        engine.recordEquity(prices: [:], at: t0.addingTimeInterval(60), force: true)

        let data = try JSONEncoder().encode(engine.state)
        let restored = try JSONDecoder().decode(PortfolioState.self, from: data)
        XCTAssertEqual(restored, engine.state)
        XCTAssertTrue(restored.ledger.hasProcessed(signalID: "entry:A"))

        // The restored engine keeps trading consistently.
        var resumed = PaperTradingEngine(state: restored, execution: engine.execution)
        try resumed.sell(positionID: b.positionID, fraction: 1, marketPriceSOL: 2e-5, reason: .manual, at: t0.addingTimeInterval(90))
        XCTAssertEqual(resumed.state.closedPositions.count, 1)
        XCTAssertThrowsError(try resumed.buy(token: Fixtures.ref("A"), amountSOL: 1, marketPriceSOL: 1e-5, reason: .strategyEntry,
                                             signalID: "entry:A", at: t0))
    }

    func testLedgerRebuiltFromRecordsMatchesOriginal() throws {
        var engine = Fixtures.engine()
        let b = try engine.buy(token: Fixtures.ref("A"), amountSOL: 1, marketPriceSOL: 1e-5, reason: .manual, signalID: "s", at: t0)
        try engine.sell(positionID: b.positionID, fraction: 0.3, marketPriceSOL: 2e-5, reason: .manual, at: t0.addingTimeInterval(1))
        let original = engine.state.ledger
        // Persistence stores rows unordered; the ledger initializer must restore a stable order.
        let rebuilt = PositionLedger(mode: .paper, positions: original.positions.reversed(), trades: original.trades.reversed(),
                                     processedSignalIDs: original.processedSignalIDs)
        XCTAssertEqual(rebuilt, original)
    }

    func testSettingsDecodeToleratesMissingAndUnknownKeys() throws {
        let json = #"{"strategy":{"isEnabled":false,"buyAmountSOL":0.3,"maxPositionSizeSOL":1,"maxOpenPositions":2,"maxExposurePercent":40,"takeProfitPercent":80,"stopLossPercent":10,"maxHoldMinutes":0,"maxDailyLossSOL":2,"minLiquidityUSD":1,"maxTokenAgeMinutes":5,"minVolumeUSD":1,"minPriceChange5mPercent":1,"maxPriceChange5mPercent":100,"minBuyRatio":0.5,"minTxns5m":1},"futureField":123}"#
        let settings = try JSONDecoder().decode(AppSettings.self, from: Data(json.utf8))
        XCTAssertFalse(settings.strategy.isEnabled)
        XCTAssertEqual(settings.strategy.takeProfitPercent, 80)
        XCTAssertEqual(settings.execution, .default)
        XCTAssertFalse(settings.live.isEnabled, "live trading must default to off")
        XCTAssertEqual(settings.dataSource, .simulated)

        let encoded = try JSONEncoder().encode(settings)
        XCTAssertEqual(try JSONDecoder().decode(AppSettings.self, from: encoded), settings)
    }

    func testDemoDataIsConsistent() throws {
        let sim = MarketSimulator(seed: 5, now: t0)
        let state = DemoDataFactory.makeState(startingBalanceSOL: 10, currentTokens: sim.tokens, execution: .default, now: t0)
        XCTAssertGreaterThan(state.closedPositions.count, 5)
        XCTAssertFalse(state.openPositions.isEmpty)
        XCTAssertGreaterThanOrEqual(state.cashSOL, 0)
        let debits = state.trades.filter { $0.side == .buy }.reduce(0) { $0 + $1.netSOL }
        let credits = state.trades.filter { $0.side == .sell }.reduce(0) { $0 + $1.netSOL }
        XCTAssertClose(state.cashSOL, 10 - debits + credits, accuracy: 1e-9)
        XCTAssertEqual(state.equityHistory.map(\.timestamp), state.equityHistory.map(\.timestamp).sorted())
        XCTAssertTrue(state.trades.allSatisfy { $0.timestamp <= t0 })
    }
}

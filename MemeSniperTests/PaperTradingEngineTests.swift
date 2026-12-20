import XCTest
#if SWIFT_PACKAGE
@testable import MemeSniperCore
#else
@testable import MemeSniper
#endif

final class PaperTradingEngineTests: XCTestCase {
    let t0 = Fixtures.t0

    // MARK: Virtual balance

    func testStartingBalance() {
        let engine = Fixtures.engine(balance: 10)
        XCTAssertEqual(engine.cashSOL, 10)
        XCTAssertEqual(engine.state.startingBalanceSOL, 10)
        XCTAssertTrue(engine.state.positions.isEmpty)
        XCTAssertEqual(engine.state.equityHistory.count, 1)
    }

    func testMaxBuyAmountLeavesRoomForFee() {
        let engine = Fixtures.engine(balance: 1, fee: 0.01)
        XCTAssertClose(engine.maxBuyAmountSOL, 0.99)
    }

    // MARK: Buy

    func testBuyDebitsAmountPlusFeeAndAppliesSlippage() throws {
        var engine = Fixtures.engine(balance: 10, fee: 0.001, slippage: 2)
        let trade = try engine.buy(token: Fixtures.ref(), amountSOL: 1, marketPriceSOL: 0.001, reason: .manual, at: t0)

        XCTAssertEqual(trade.side, .buy)
        XCTAssertClose(trade.fillPriceSOL, 0.00102)           // 2 % worse than market
        XCTAssertClose(trade.quantity, 1 / 0.00102, accuracy: 1e-6)
        XCTAssertClose(trade.grossSOL, 1)
        XCTAssertClose(trade.feeSOL, 0.001)
        XCTAssertClose(trade.netSOL, 1.001)
        XCTAssertClose(engine.cashSOL, 8.999)

        let position = try XCTUnwrap(engine.state.openPositions.first)
        XCTAssertClose(position.costBasisSOL, 1.001)
        XCTAssertClose(position.entryPriceSOL, 0.00102)
        XCTAssertEqual(position.quantity, trade.quantity)
    }

    func testBuyRejectsInsufficientBalance() {
        var engine = Fixtures.engine(balance: 1, fee: 0.01)
        XCTAssertThrowsError(try engine.buy(token: Fixtures.ref(), amountSOL: 1, marketPriceSOL: 1, reason: .manual, at: t0)) {
            XCTAssertEqual($0 as? TradingError, .insufficientBalance(required: 1.01, available: 1))
        }
        XCTAssertEqual(engine.cashSOL, 1, "a rejected order must not change the balance")
        XCTAssertTrue(engine.state.trades.isEmpty)
    }

    func testBuyExactlyMaxAmountLeavesZeroNotNegative() throws {
        var engine = Fixtures.engine(balance: 0.3, fee: 0.0015)
        try engine.buy(token: Fixtures.ref(), amountSOL: engine.maxBuyAmountSOL, marketPriceSOL: 1e-6, reason: .manual, at: t0)
        XCTAssertGreaterThanOrEqual(engine.cashSOL, 0)
        XCTAssertClose(engine.cashSOL, 0, accuracy: 1e-12)
        XCTAssertThrowsError(try engine.buy(token: Fixtures.ref("B"), amountSOL: 0.0001, marketPriceSOL: 1e-6, reason: .manual, at: t0))
    }

    func testBuyRejectsInvalidInputs() {
        var engine = Fixtures.engine()
        for amount in [0, -1, .nan, .infinity] {
            XCTAssertThrowsError(try engine.buy(token: Fixtures.ref(), amountSOL: amount, marketPriceSOL: 1, reason: .manual, at: t0))
        }
        for price in [0, -1, .nan] {
            XCTAssertThrowsError(try engine.buy(token: Fixtures.ref(), amountSOL: 1, marketPriceSOL: price, reason: .manual, at: t0))
        }
        XCTAssertEqual(engine.cashSOL, 10)
    }

    func testSecondBuyAveragesIntoSamePosition() throws {
        var engine = Fixtures.engine(balance: 10, fee: 0, slippage: 0)
        try engine.buy(token: Fixtures.ref(), amountSOL: 1, marketPriceSOL: 0.001, reason: .manual, at: t0)   // 1000 tokens
        try engine.buy(token: Fixtures.ref(), amountSOL: 1, marketPriceSOL: 0.002, reason: .manual, at: t0)   // 500 tokens
        XCTAssertEqual(engine.state.openPositions.count, 1)
        let p = engine.state.openPositions[0]
        XCTAssertClose(p.quantity, 1_500)
        XCTAssertClose(p.costBasisSOL, 2)
        XCTAssertClose(p.entryPriceSOL, 2.0 / 1_500)
    }

    // MARK: Duplicate signals

    func testDuplicateSignalIsRejected() throws {
        var engine = Fixtures.engine()
        try engine.buy(token: Fixtures.ref(), amountSOL: 0.5, marketPriceSOL: 1e-6, reason: .strategyEntry, signalID: "entry:X", at: t0)
        XCTAssertThrowsError(try engine.buy(token: Fixtures.ref(), amountSOL: 0.5, marketPriceSOL: 1e-6, reason: .strategyEntry,
                                            signalID: "entry:X", at: t0)) {
            XCTAssertEqual($0 as? TradingError, .duplicateSignal("entry:X"))
        }
        XCTAssertEqual(engine.state.trades.count, 1)
    }

    func testDuplicateSignalSurvivesFullExit() throws {
        var engine = Fixtures.engine()
        let buy = try engine.buy(token: Fixtures.ref(), amountSOL: 0.5, marketPriceSOL: 1e-6, reason: .strategyEntry, signalID: "s1", at: t0)
        try engine.sell(positionID: buy.positionID, fraction: 1, marketPriceSOL: 2e-6, reason: .takeProfit, at: t0)
        XCTAssertThrowsError(try engine.buy(token: Fixtures.ref(), amountSOL: 0.5, marketPriceSOL: 1e-6, reason: .strategyEntry, signalID: "s1", at: t0))
    }

    func testConsumedSignalCannotTrade() {
        var engine = Fixtures.engine()
        engine.consume(signalID: "s2")
        XCTAssertThrowsError(try engine.buy(token: Fixtures.ref(), amountSOL: 0.5, marketPriceSOL: 1e-6, reason: .strategyEntry, signalID: "s2", at: t0))
    }

    // MARK: Sell & PNL

    func testFullSellRealizesExactPNL() throws {
        var engine = Fixtures.engine(balance: 10, fee: 0.01, slippage: 0)
        let buy = try engine.buy(token: Fixtures.ref(), amountSOL: 1, marketPriceSOL: 0.001, reason: .manual, at: t0)
        // 1000 tokens, cost basis 1.01. Price doubles: gross 2, fee 0.01, net 1.99, PNL 0.98.
        let sell = try engine.sell(positionID: buy.positionID, fraction: 1, marketPriceSOL: 0.002, reason: .manual, at: t0.addingTimeInterval(60))

        XCTAssertClose(sell.grossSOL, 2)
        XCTAssertClose(sell.netSOL, 1.99)
        XCTAssertClose(sell.realizedPNLSOL ?? .nan, 0.98)
        XCTAssertClose(engine.cashSOL, 10 - 1.01 + 1.99)

        let p = try XCTUnwrap(engine.state.closedPositions.first)
        XCTAssertEqual(p.status, .closed)
        XCTAssertEqual(p.quantity, 0)
        XCTAssertEqual(p.costBasisSOL, 0)
        XCTAssertClose(p.realizedPNLSOL, 0.98)
        XCTAssertClose(p.realizedPNLPercent, 0.98 / 1.01 * 100)
        XCTAssertClose(p.exitPriceSOL ?? 0, 0.002)
        XCTAssertEqual(p.closeReason, .manual)
        XCTAssertEqual(p.duration(now: t0.addingTimeInterval(999)), 60)
        XCTAssertTrue(engine.state.openPositions.isEmpty)
    }

    func testLosingSellSlippageReducesProceeds() throws {
        var engine = Fixtures.engine(balance: 5, fee: 0, slippage: 1)
        let buy = try engine.buy(token: Fixtures.ref(), amountSOL: 1, marketPriceSOL: 1, reason: .manual, at: t0)
        // Bought at 1.01, sold at market 1 → fill 0.99. Quantity = 1/1.01.
        let sell = try engine.sell(positionID: buy.positionID, fraction: 1, marketPriceSOL: 1, reason: .manual, at: t0)
        XCTAssertClose(sell.fillPriceSOL, 0.99)
        XCTAssertClose(sell.realizedPNLSOL ?? 0, 0.99 / 1.01 - 1)
        XCTAssertLessThan(sell.realizedPNLSOL ?? 0, 0)
    }

    func testPartialSellReleasesProportionalCost() throws {
        var engine = Fixtures.engine(balance: 10, fee: 0, slippage: 0)
        let buy = try engine.buy(token: Fixtures.ref(), amountSOL: 2, marketPriceSOL: 0.01, reason: .manual, at: t0)   // 200 tokens
        let sell = try engine.sell(positionID: buy.positionID, fraction: 0.25, marketPriceSOL: 0.02, reason: .manual, at: t0)
        XCTAssertClose(sell.quantity, 50)
        XCTAssertClose(sell.netSOL, 1)
        XCTAssertClose(sell.realizedPNLSOL ?? 0, 0.5)           // 1 − 0.25 × 2

        let p = try XCTUnwrap(engine.state.openPositions.first)
        XCTAssertClose(p.quantity, 150)
        XCTAssertClose(p.costBasisSOL, 1.5)
        XCTAssertClose(p.unrealizedPNL(at: 0.02), 1.5)          // 150 × 0.02 − 1.5
        XCTAssertClose(p.unrealizedPNLPercent(at: 0.02), 100)
        XCTAssertEqual(p.status, .open)
    }

    func testCannotSellMoreThanHeld() throws {
        var engine = Fixtures.engine()
        let buy = try engine.buy(token: Fixtures.ref(), amountSOL: 1, marketPriceSOL: 0.01, reason: .manual, at: t0)
        let held = engine.state.openPositions[0].quantity
        XCTAssertThrowsError(try engine.sell(positionID: buy.positionID, quantity: held * 1.01, marketPriceSOL: 0.01, reason: .manual, at: t0)) {
            guard case .quantityExceedsPosition = $0 as? TradingError else { return XCTFail("wrong error \($0)") }
        }
        XCTAssertThrowsError(try engine.sell(positionID: buy.positionID, fraction: 1.5, marketPriceSOL: 0.01, reason: .manual, at: t0))
        XCTAssertThrowsError(try engine.sell(positionID: buy.positionID, fraction: 0, marketPriceSOL: 0.01, reason: .manual, at: t0))
        XCTAssertEqual(engine.state.openPositions[0].quantity, held)
    }

    func testCannotSellClosedOrUnknownPosition() throws {
        var engine = Fixtures.engine()
        let buy = try engine.buy(token: Fixtures.ref(), amountSOL: 1, marketPriceSOL: 0.01, reason: .manual, at: t0)
        try engine.sell(positionID: buy.positionID, fraction: 1, marketPriceSOL: 0.01, reason: .manual, at: t0)
        XCTAssertThrowsError(try engine.sell(positionID: buy.positionID, fraction: 1, marketPriceSOL: 0.01, reason: .manual, at: t0)) {
            XCTAssertEqual($0 as? TradingError, .positionClosed)
        }
        XCTAssertThrowsError(try engine.sell(positionID: UUID(), fraction: 1, marketPriceSOL: 0.01, reason: .manual, at: t0)) {
            XCTAssertEqual($0 as? TradingError, .positionNotFound)
        }
    }

    func testDustSellClosesPosition() throws {
        var engine = Fixtures.engine(fee: 0, slippage: 0)
        let buy = try engine.buy(token: Fixtures.ref(), amountSOL: 1, marketPriceSOL: 0.003, reason: .manual, at: t0)
        let held = engine.state.openPositions[0].quantity
        try engine.sell(positionID: buy.positionID, quantity: held * (1 - 1e-12), marketPriceSOL: 0.003, reason: .manual, at: t0)
        XCTAssertTrue(engine.state.openPositions.isEmpty, "a sale within float noise of the full size closes the position")
    }

    func testFeeLargerThanProceedsNeverMakesBalanceNegative() throws {
        var engine = Fixtures.engine(balance: 0.02, fee: 0.005, slippage: 0)
        let buy = try engine.buy(token: Fixtures.ref(), amountSOL: 0.01, marketPriceSOL: 1, reason: .manual, at: t0)
        // Token goes to almost zero: gross 0.00001 < fee 0.005.
        let sell = try engine.sell(positionID: buy.positionID, fraction: 1, marketPriceSOL: 0.001, reason: .stopLoss, at: t0)
        XCTAssertClose(sell.feeSOL, sell.grossSOL)
        XCTAssertEqual(sell.netSOL, 0)
        XCTAssertGreaterThanOrEqual(engine.cashSOL, 0)
        XCTAssertClose(sell.realizedPNLSOL ?? 0, -0.015)
    }

    // MARK: Accounting invariants

    /// cash = start − Σ buy debits + Σ sell credits, and total PNL = realized + unrealized, after a random sequence.
    func testAccountingInvariantsHoldOverRandomTrading() throws {
        var rng = SeededGenerator(seed: 99)
        var engine = Fixtures.engine(balance: 25, fee: 0.0015, slippage: 1.5)
        var prices: [String: Double] = [:]
        let symbols = ["A", "B", "C", "D", "E"]
        var now = t0
        for _ in 0..<400 {
            now = now.addingTimeInterval(7)
            let sym = symbols.randomElement(using: &rng)!
            let ref = Fixtures.ref(sym)
            prices[ref.address] = (prices[ref.address] ?? 1e-6) * exp(rng.gaussian() * 0.2)
            let price = prices[ref.address]!
            if let open = engine.state.ledger.openPosition(for: ref.address), rng.chance(0.5) {
                _ = try? engine.sell(positionID: open.id, fraction: [0.25, 0.5, 1].randomElement(using: &rng)!,
                                     marketPriceSOL: price, reason: .manual, at: now)
            } else {
                _ = try? engine.buy(token: ref, amountSOL: Double.random(in: 0.05...2, using: &rng), marketPriceSOL: price, reason: .manual, at: now)
            }
            XCTAssertGreaterThanOrEqual(engine.cashSOL, 0)
        }
        let state = engine.state
        let debits = state.trades.filter { $0.side == .buy }.reduce(0) { $0 + $1.netSOL }
        let credits = state.trades.filter { $0.side == .sell }.reduce(0) { $0 + $1.netSOL }
        XCTAssertClose(state.cashSOL, 25 - debits + credits, accuracy: 1e-9)

        let m = PortfolioMetrics.compute(state: state, prices: prices, now: now)
        XCTAssertClose(m.totalPNLSOL, m.realizedPNLSOL + m.unrealizedPNLSOL, accuracy: 1e-9)
        XCTAssertClose(m.totalValueSOL, state.cashSOL + m.positionsValueSOL, accuracy: 1e-12)

        // Realized PNL from trades equals realized PNL on positions.
        let tradeRealized = state.trades.reduce(0) { $0 + ($1.realizedPNLSOL ?? 0) }
        XCTAssertClose(tradeRealized, m.realizedPNLSOL, accuracy: 1e-9)
        for p in state.positions {
            XCTAssertGreaterThanOrEqual(p.quantity, 0)
            XCTAssertClose(p.boughtQuantity - p.soldQuantity, p.quantity, accuracy: max(1e-6, p.boughtQuantity * 1e-9))
            if !p.isOpen { XCTAssertClose(p.realizedPNLSOL, p.proceedsSOL - p.totalInvestedSOL, accuracy: 1e-9) }
        }
        XCTAssertEqual(Set(state.trades.map(\.id)).count, state.trades.count, "trade IDs are unique")
    }

    // MARK: Equity & reset

    func testEquitySnapshotsAreThrottled() throws {
        var engine = Fixtures.engine()
        engine.recordEquity(prices: [:], at: t0.addingTimeInterval(5))
        XCTAssertEqual(engine.state.equityHistory.count, 1)
        engine.recordEquity(prices: [:], at: t0.addingTimeInterval(20))
        XCTAssertEqual(engine.state.equityHistory.count, 2)
        engine.recordEquity(prices: [:], at: t0.addingTimeInterval(21), force: true)
        XCTAssertEqual(engine.state.equityHistory.count, 3)
    }

    func testEquityHistoryIsBounded() {
        var engine = Fixtures.engine()
        for i in 0..<(PaperTradingEngine.maxEquityPoints + 50) {
            engine.recordEquity(prices: [:], at: t0.addingTimeInterval(Double(i + 1) * 20))
        }
        XCTAssertLessThanOrEqual(engine.state.equityHistory.count, PaperTradingEngine.maxEquityPoints)
        XCTAssertEqual(engine.state.equityHistory.first?.timestamp, t0)
    }

    func testResetRestoresCleanAccount() throws {
        var engine = Fixtures.engine()
        try engine.buy(token: Fixtures.ref(), amountSOL: 1, marketPriceSOL: 0.01, reason: .manual, signalID: "x", at: t0)
        engine.reset(startingBalanceSOL: 3, at: t0.addingTimeInterval(10))
        XCTAssertEqual(engine.cashSOL, 3)
        XCTAssertEqual(engine.state.startingBalanceSOL, 3)
        XCTAssertTrue(engine.state.trades.isEmpty)
        XCTAssertTrue(engine.state.positions.isEmpty)
        XCTAssertFalse(engine.state.ledger.hasProcessed(signalID: "x"))
    }
}

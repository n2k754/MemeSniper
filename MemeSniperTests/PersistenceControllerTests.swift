// SwiftData tests: run in Xcode on the iOS simulator (not part of the Linux `swift test` run).
#if !SWIFT_PACKAGE && canImport(SwiftData)
import XCTest
import SwiftData
@testable import MemeSniper

@MainActor
final class PersistenceControllerTests: XCTestCase {
    let t0 = Fixtures.t0

    private func populatedEngine() throws -> PaperTradingEngine {
        var engine = Fixtures.engine()
        let a = try engine.buy(token: Fixtures.ref("A"), amountSOL: 1, marketPriceSOL: 1e-5, reason: .strategyEntry, signalID: "entry:A", at: t0)
        try engine.sell(positionID: a.positionID, fraction: 0.5, marketPriceSOL: 2e-5, reason: .takeProfit, at: t0)   // same timestamp on purpose
        try engine.buy(token: Fixtures.ref("B"), amountSOL: 0.4, marketPriceSOL: 3e-7, reason: .manual, at: t0.addingTimeInterval(5))
        let c = try engine.buy(token: Fixtures.ref("C"), amountSOL: 0.2, marketPriceSOL: 1e-6, reason: .manual, at: t0.addingTimeInterval(6))
        try engine.sell(positionID: c.positionID, fraction: 1, marketPriceSOL: 0.5e-6, reason: .stopLoss, at: t0.addingTimeInterval(7))
        engine.recordEquity(prices: [:], at: t0.addingTimeInterval(8), force: true)
        return engine
    }

    func testSaveAndRestorePaperState() throws {
        let store = try PersistenceController(inMemory: true)
        XCTAssertNil(try store.loadPaperState())
        let engine = try populatedEngine()
        try store.savePaper(engine.state)
        let restored = try XCTUnwrap(store.loadPaperState())
        XCTAssertEqual(restored, engine.state)
    }

    func testIncrementalSavesDoNotDuplicateTrades() throws {
        let store = try PersistenceController(inMemory: true)
        var engine = try populatedEngine()
        try store.savePaper(engine.state)
        let open = try XCTUnwrap(engine.state.openPositions.first)
        try engine.sell(positionID: open.id, fraction: 1, marketPriceSOL: 2e-5, reason: .manual, at: t0.addingTimeInterval(20))
        try store.savePaper(engine.state)
        try store.savePaper(engine.state)
        let restored = try XCTUnwrap(store.loadPaperState())
        XCTAssertEqual(restored.trades.count, engine.state.trades.count)
        XCTAssertEqual(restored, engine.state)
    }

    func testResetDeletesOnlyThatMode() throws {
        let store = try PersistenceController(inMemory: true)
        try store.savePaper(try populatedEngine().state)
        var live = PositionLedger(mode: .live)
        try live.recordBuy(token: Fixtures.ref("L"), quantity: 100, grossSOL: 0.1, feeSOL: 0.002, marketPriceSOL: 0.001,
                           reason: .manual, signalID: nil, txSignature: "sig", at: t0)
        try store.saveLive(live)

        try store.deleteAll(mode: .paper)
        XCTAssertNil(try store.loadPaperState())
        let restoredLive = try store.loadLiveLedger()
        XCTAssertEqual(restoredLive, live)
        XCTAssertEqual(restoredLive.trades.first?.txSignature, "sig")
    }

    func testRestoredEngineStillRejectsDuplicateSignals() throws {
        let store = try PersistenceController(inMemory: true)
        try store.savePaper(try populatedEngine().state)
        var engine = PaperTradingEngine(state: try XCTUnwrap(store.loadPaperState()), execution: .default)
        XCTAssertThrowsError(try engine.buy(token: Fixtures.ref("A"), amountSOL: 0.1, marketPriceSOL: 1e-5,
                                            reason: .strategyEntry, signalID: "entry:A", at: t0))
    }
}
#endif

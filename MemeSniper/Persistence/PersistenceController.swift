import Foundation
import SwiftData

// MARK: - SwiftData records

@Model
final class AccountRecord {
    @Attribute(.unique) var mode: String
    var startingBalanceSOL: Double
    var cashSOL: Double
    var createdAt: Date
    var processedSignalsData: Data
    var equityHistoryData: Data

    init(mode: String, startingBalanceSOL: Double, cashSOL: Double, createdAt: Date, processedSignalsData: Data, equityHistoryData: Data) {
        self.mode = mode
        self.startingBalanceSOL = startingBalanceSOL
        self.cashSOL = cashSOL
        self.createdAt = createdAt
        self.processedSignalsData = processedSignalsData
        self.equityHistoryData = equityHistoryData
    }
}

@Model
final class PositionRecord {
    @Attribute(.unique) var id: UUID
    var mode: String
    var sequence: Int
    var tokenAddress: String
    var tokenSymbol: String
    var tokenName: String
    var openedAt: Date
    var closedAt: Date?
    var status: String
    var quantity: Double
    var boughtQuantity: Double
    var soldQuantity: Double
    var costBasisSOL: Double
    var totalInvestedSOL: Double
    var boughtGrossSOL: Double
    var soldGrossSOL: Double
    var proceedsSOL: Double
    var realizedPNLSOL: Double
    var feesPaidSOL: Double
    var openedBy: String
    var closeReason: String?
    var signalID: String?

    init(_ p: Position, sequence: Int) {
        id = p.id
        mode = p.mode.rawValue
        self.sequence = sequence
        tokenAddress = p.token.address
        tokenSymbol = p.token.symbol
        tokenName = p.token.name
        openedAt = p.openedAt
        closedAt = p.closedAt
        status = p.status.rawValue
        quantity = p.quantity
        boughtQuantity = p.boughtQuantity
        soldQuantity = p.soldQuantity
        costBasisSOL = p.costBasisSOL
        totalInvestedSOL = p.totalInvestedSOL
        boughtGrossSOL = p.boughtGrossSOL
        soldGrossSOL = p.soldGrossSOL
        proceedsSOL = p.proceedsSOL
        realizedPNLSOL = p.realizedPNLSOL
        feesPaidSOL = p.feesPaidSOL
        openedBy = p.openedBy.rawValue
        closeReason = p.closeReason?.rawValue
        signalID = p.signalID
    }

    func update(from p: Position, sequence: Int) {
        self.sequence = sequence
        closedAt = p.closedAt
        status = p.status.rawValue
        quantity = p.quantity
        boughtQuantity = p.boughtQuantity
        soldQuantity = p.soldQuantity
        costBasisSOL = p.costBasisSOL
        totalInvestedSOL = p.totalInvestedSOL
        boughtGrossSOL = p.boughtGrossSOL
        soldGrossSOL = p.soldGrossSOL
        proceedsSOL = p.proceedsSOL
        realizedPNLSOL = p.realizedPNLSOL
        feesPaidSOL = p.feesPaidSOL
        closeReason = p.closeReason?.rawValue
        signalID = p.signalID
    }

    var position: Position {
        Position(id: id, mode: TradingMode(rawValue: mode) ?? .paper,
                 token: TokenRef(address: tokenAddress, symbol: tokenSymbol, name: tokenName),
                 openedAt: openedAt, closedAt: closedAt, status: PositionStatus(rawValue: status) ?? .closed,
                 quantity: quantity, boughtQuantity: boughtQuantity, soldQuantity: soldQuantity,
                 costBasisSOL: costBasisSOL, totalInvestedSOL: totalInvestedSOL, boughtGrossSOL: boughtGrossSOL,
                 soldGrossSOL: soldGrossSOL, proceedsSOL: proceedsSOL, realizedPNLSOL: realizedPNLSOL,
                 feesPaidSOL: feesPaidSOL, openedBy: TradeReason(rawValue: openedBy) ?? .manual,
                 closeReason: closeReason.flatMap(TradeReason.init(rawValue:)), signalID: signalID)
    }
}

@Model
final class TradeRecord {
    @Attribute(.unique) var id: UUID
    var mode: String
    var sequence: Int
    var timestamp: Date
    var side: String
    var positionID: UUID
    var tokenAddress: String
    var tokenSymbol: String
    var tokenName: String
    var quantity: Double
    var marketPriceSOL: Double
    var fillPriceSOL: Double
    var grossSOL: Double
    var feeSOL: Double
    var netSOL: Double
    var realizedPNLSOL: Double?
    var reason: String
    var signalID: String?
    var txSignature: String?

    init(_ t: Trade, sequence: Int) {
        id = t.id
        mode = t.mode.rawValue
        self.sequence = sequence
        timestamp = t.timestamp
        side = t.side.rawValue
        positionID = t.positionID
        tokenAddress = t.token.address
        tokenSymbol = t.token.symbol
        tokenName = t.token.name
        quantity = t.quantity
        marketPriceSOL = t.marketPriceSOL
        fillPriceSOL = t.fillPriceSOL
        grossSOL = t.grossSOL
        feeSOL = t.feeSOL
        netSOL = t.netSOL
        realizedPNLSOL = t.realizedPNLSOL
        reason = t.reason.rawValue
        signalID = t.signalID
        txSignature = t.txSignature
    }

    var trade: Trade {
        Trade(id: id, timestamp: timestamp, side: TradeSide(rawValue: side) ?? .buy, mode: TradingMode(rawValue: mode) ?? .paper,
              positionID: positionID, token: TokenRef(address: tokenAddress, symbol: tokenSymbol, name: tokenName),
              quantity: quantity, marketPriceSOL: marketPriceSOL, fillPriceSOL: fillPriceSOL, grossSOL: grossSOL,
              feeSOL: feeSOL, netSOL: netSOL, realizedPNLSOL: realizedPNLSOL, reason: TradeReason(rawValue: reason) ?? .manual,
              signalID: signalID, txSignature: txSignature)
    }
}

// MARK: - Controller

/// Stores the paper account and the live trade ledger with SwiftData.
/// Trades are append-only; positions and the account row are upserted.
@MainActor
final class PersistenceController {
    let container: ModelContainer
    private var context: ModelContext { container.mainContext }

    static let schema = Schema([AccountRecord.self, PositionRecord.self, TradeRecord.self])

    init(inMemory: Bool = false) throws {
        let config = ModelConfiguration(schema: Self.schema, isStoredInMemoryOnly: inMemory)
        container = try ModelContainer(for: Self.schema, configurations: [config])
    }

    /// Falls back to an in-memory store if the on-disk store cannot be opened, so the app still launches.
    static func makeDefault() -> (PersistenceController, String?) {
        do {
            return (try PersistenceController(), nil)
        } catch {
            // swiftlint:disable:next force_try
            let memory = try! PersistenceController(inMemory: true)
            return (memory, "Saved data could not be opened (\(error.localizedDescription)). This session is not saved.")
        }
    }

    // MARK: Load

    func loadPaperState() throws -> PortfolioState? {
        guard let account = try account(for: .paper) else { return nil }
        let ledger = try loadLedger(mode: .paper, processed: account.processedSignalsData)
        var state = PortfolioState(startingBalanceSOL: account.startingBalanceSOL, now: account.createdAt)
        state.cashSOL = account.cashSOL
        state.ledger = ledger
        state.equityHistory = (try? JSONDecoder().decode([EquityPoint].self, from: account.equityHistoryData)) ?? state.equityHistory
        return state
    }

    func loadLiveLedger() throws -> PositionLedger {
        let processed = try account(for: .live)?.processedSignalsData ?? Data()
        return try loadLedger(mode: .live, processed: processed)
    }

    private func loadLedger(mode: TradingMode, processed: Data) throws -> PositionLedger {
        let raw = mode.rawValue
        let positions = try context.fetch(FetchDescriptor<PositionRecord>(
            predicate: #Predicate { $0.mode == raw }, sortBy: [SortDescriptor(\.sequence)]))
        let trades = try context.fetch(FetchDescriptor<TradeRecord>(
            predicate: #Predicate { $0.mode == raw }, sortBy: [SortDescriptor(\.sequence)]))
        let signals = (try? JSONDecoder().decode(Set<String>.self, from: processed)) ?? []
        return PositionLedger(mode: mode, positions: positions.map(\.position), trades: trades.map(\.trade), processedSignalIDs: signals)
    }

    // MARK: Save

    func savePaper(_ state: PortfolioState) throws {
        try upsertAccount(mode: .paper, starting: state.startingBalanceSOL, cash: state.cashSOL, createdAt: state.createdAt,
                          signals: state.ledger.processedSignalIDs, equity: state.equityHistory)
        try saveLedger(state.ledger)
        try context.save()
    }

    func saveLive(_ ledger: PositionLedger) throws {
        try upsertAccount(mode: .live, starting: 0, cash: 0, createdAt: Date(), signals: ledger.processedSignalIDs, equity: [])
        try saveLedger(ledger)
        try context.save()
    }

    /// Deletes every record of a mode (used by Reset simulation).
    func deleteAll(mode: TradingMode) throws {
        let raw = mode.rawValue
        try context.delete(model: TradeRecord.self, where: #Predicate { $0.mode == raw })
        try context.delete(model: PositionRecord.self, where: #Predicate { $0.mode == raw })
        try context.delete(model: AccountRecord.self, where: #Predicate { $0.mode == raw })
        try context.save()
    }

    private func account(for mode: TradingMode) throws -> AccountRecord? {
        let raw = mode.rawValue
        return try context.fetch(FetchDescriptor<AccountRecord>(predicate: #Predicate { $0.mode == raw })).first
    }

    private func upsertAccount(mode: TradingMode, starting: Double, cash: Double, createdAt: Date,
                               signals: Set<String>, equity: [EquityPoint]) throws {
        let signalsData = try JSONEncoder().encode(signals)
        let equityData = try JSONEncoder().encode(equity)
        if let existing = try account(for: mode) {
            existing.startingBalanceSOL = starting
            existing.cashSOL = cash
            existing.createdAt = createdAt
            existing.processedSignalsData = signalsData
            existing.equityHistoryData = equityData
        } else {
            context.insert(AccountRecord(mode: mode.rawValue, startingBalanceSOL: starting, cashSOL: cash, createdAt: createdAt,
                                         processedSignalsData: signalsData, equityHistoryData: equityData))
        }
    }

    private func saveLedger(_ ledger: PositionLedger) throws {
        let raw = ledger.mode.rawValue
        let existingPositions = try context.fetch(FetchDescriptor<PositionRecord>(predicate: #Predicate { $0.mode == raw }))
        var byID = Dictionary(existingPositions.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        for (i, p) in ledger.positions.enumerated() {
            if let record = byID.removeValue(forKey: p.id) { record.update(from: p, sequence: i) }
            else { context.insert(PositionRecord(p, sequence: i)) }
        }
        for orphan in byID.values { context.delete(orphan) }

        let existingTrades = try context.fetch(FetchDescriptor<TradeRecord>(predicate: #Predicate { $0.mode == raw }))
        var tradeIDs = Dictionary(existingTrades.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        for (i, t) in ledger.trades.enumerated() {
            if tradeIDs.removeValue(forKey: t.id) == nil { context.insert(TradeRecord(t, sequence: i)) }
        }
        for orphan in tradeIDs.values { context.delete(orphan) }
    }
}

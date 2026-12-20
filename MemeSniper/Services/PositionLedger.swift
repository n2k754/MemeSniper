import Foundation

enum TradingError: LocalizedError, Equatable {
    case invalidAmount
    case invalidPrice
    case invalidQuantity
    case insufficientBalance(required: Double, available: Double)
    case duplicateSignal(String)
    case positionNotFound
    case positionClosed
    case quantityExceedsPosition(requested: Double, available: Double)
    case modeMismatch

    var errorDescription: String? {
        switch self {
        case .invalidAmount: return "Enter an amount greater than zero."
        case .invalidPrice: return "No valid price for this token."
        case .invalidQuantity: return "Invalid quantity."
        case let .insufficientBalance(required, available):
            return String(format: "Insufficient balance: %.4f SOL needed, %.4f SOL available.", required, available)
        case .duplicateSignal: return "This signal was already executed."
        case .positionNotFound: return "Position not found."
        case .positionClosed: return "This position is already closed."
        case let .quantityExceedsPosition(requested, available):
            return "Cannot sell \(requested) tokens: only \(available) held."
        case .modeMismatch: return "This position belongs to another trading mode."
        }
    }
}

/// Positions and fills of one trading mode. It records fills whose amounts are already known
/// (simulated by `PaperTradingEngine`, or measured on-chain for live trades) and keeps the
/// position accounting consistent. It never moves funds itself.
struct PositionLedger: Codable, Equatable {
    let mode: TradingMode
    private(set) var positions: [Position] = []
    private(set) var trades: [Trade] = []
    private(set) var processedSignalIDs: Set<String> = []

    /// Relative tolerance under which a remaining quantity counts as zero.
    static let dustTolerance = 1e-9

    init(mode: TradingMode) { self.mode = mode }

    init(mode: TradingMode, positions: [Position], trades: [Trade], processedSignalIDs: Set<String>) {
        self.mode = mode
        // Sort by time; equal timestamps keep the order they were given in (persistence passes them in sequence).
        self.positions = positions.enumerated()
            .sorted { ($0.element.openedAt, $0.offset) < ($1.element.openedAt, $1.offset) }.map(\.element)
        self.trades = trades.enumerated()
            .sorted { ($0.element.timestamp, $0.offset) < ($1.element.timestamp, $1.offset) }.map(\.element)
        self.processedSignalIDs = processedSignalIDs
    }

    var openPositions: [Position] { positions.filter(\.isOpen) }
    var closedPositions: [Position] { positions.filter { !$0.isOpen }.sorted { ($0.closedAt ?? $0.openedAt) > ($1.closedAt ?? $1.openedAt) } }

    func openPosition(for tokenAddress: String) -> Position? {
        positions.first { $0.isOpen && $0.token.address == tokenAddress }
    }

    func position(id: UUID) -> Position? { positions.first { $0.id == id } }

    func hasProcessed(signalID: String) -> Bool { processedSignalIDs.contains(signalID) }

    /// Records a buy fill. Adds to the open position in that token, or opens a new one.
    /// - Parameters:
    ///   - grossSOL: quantity × fill price.
    ///   - feeSOL: fees paid on top of gross.
    @discardableResult
    mutating func recordBuy(token: TokenRef, quantity: Double, grossSOL: Double, feeSOL: Double,
                            marketPriceSOL: Double, reason: TradeReason, signalID: String?,
                            txSignature: String? = nil, at now: Date) throws -> Trade {
        guard quantity.isFinite, quantity > 0 else { throw TradingError.invalidQuantity }
        guard grossSOL.isFinite, grossSOL > 0, feeSOL.isFinite, feeSOL >= 0 else { throw TradingError.invalidAmount }
        if let signalID, processedSignalIDs.contains(signalID) { throw TradingError.duplicateSignal(signalID) }

        let net = grossSOL + feeSOL
        let positionID: UUID
        if let index = positions.firstIndex(where: { $0.isOpen && $0.token.address == token.address }) {
            positions[index].quantity += quantity
            positions[index].boughtQuantity += quantity
            positions[index].costBasisSOL += net
            positions[index].totalInvestedSOL += net
            positions[index].boughtGrossSOL += grossSOL
            positions[index].feesPaidSOL += feeSOL
            positionID = positions[index].id
        } else {
            let position = Position(
                id: UUID(), mode: mode, token: token, openedAt: now, closedAt: nil, status: .open,
                quantity: quantity, boughtQuantity: quantity, soldQuantity: 0,
                costBasisSOL: net, totalInvestedSOL: net, boughtGrossSOL: grossSOL, soldGrossSOL: 0,
                proceedsSOL: 0, realizedPNLSOL: 0, feesPaidSOL: feeSOL,
                openedBy: reason, closeReason: nil, signalID: signalID)
            positions.append(position)
            positionID = position.id
        }

        let trade = Trade(
            id: UUID(), timestamp: now, side: .buy, mode: mode, positionID: positionID, token: token,
            quantity: quantity, marketPriceSOL: marketPriceSOL, fillPriceSOL: grossSOL / quantity,
            grossSOL: grossSOL, feeSOL: feeSOL, netSOL: net, realizedPNLSOL: nil,
            reason: reason, signalID: signalID, txSignature: txSignature)
        trades.append(trade)
        if let signalID { processedSignalIDs.insert(signalID) }
        return trade
    }

    /// Records a sell fill of `quantity` tokens that produced `grossSOL` before fees.
    @discardableResult
    mutating func recordSell(positionID: UUID, quantity: Double, grossSOL: Double, feeSOL: Double,
                             marketPriceSOL: Double, reason: TradeReason, txSignature: String? = nil,
                             at now: Date) throws -> Trade {
        guard let index = positions.firstIndex(where: { $0.id == positionID }) else { throw TradingError.positionNotFound }
        guard positions[index].isOpen else { throw TradingError.positionClosed }
        guard quantity.isFinite, quantity > 0 else { throw TradingError.invalidQuantity }
        guard grossSOL.isFinite, grossSOL >= 0, feeSOL.isFinite, feeSOL >= 0 else { throw TradingError.invalidAmount }

        let held = positions[index].quantity
        guard quantity <= held * (1 + Self.dustTolerance) else {
            throw TradingError.quantityExceedsPosition(requested: quantity, available: held)
        }
        let isFullExit = quantity >= held * (1 - Self.dustTolerance)
        let sold = isFullExit ? held : quantity
        let fee = min(feeSOL, grossSOL)   // the fee can never exceed what the sale produced
        let net = grossSOL - fee
        let releasedCost = isFullExit ? positions[index].costBasisSOL : positions[index].costBasisSOL * (sold / held)
        let realized = net - releasedCost

        positions[index].quantity = isFullExit ? 0 : held - sold
        positions[index].costBasisSOL = isFullExit ? 0 : positions[index].costBasisSOL - releasedCost
        positions[index].soldQuantity += sold
        positions[index].soldGrossSOL += grossSOL
        positions[index].proceedsSOL += net
        positions[index].realizedPNLSOL += realized
        positions[index].feesPaidSOL += fee
        if isFullExit {
            positions[index].status = .closed
            positions[index].closedAt = now
            positions[index].closeReason = reason
        }

        let trade = Trade(
            id: UUID(), timestamp: now, side: .sell, mode: mode, positionID: positionID,
            token: positions[index].token, quantity: sold, marketPriceSOL: marketPriceSOL,
            fillPriceSOL: grossSOL / sold, grossSOL: grossSOL, feeSOL: fee, netSOL: net,
            realizedPNLSOL: realized, reason: reason, signalID: nil, txSignature: txSignature)
        trades.append(trade)
        return trade
    }

    /// Marks a signal as handled without trading (e.g. it was rejected), so it is never retried.
    mutating func markProcessed(signalID: String) { processedSignalIDs.insert(signalID) }

    /// Realized PNL of fills since `start`.
    func realizedPNL(since start: Date) -> Double {
        trades.filter { $0.timestamp >= start }.reduce(0) { $0 + ($1.realizedPNLSOL ?? 0) }
    }

    /// SOL spent on buys since `start` (gross + fees).
    func buySpend(since start: Date) -> Double {
        trades.filter { $0.side == .buy && $0.timestamp >= start }.reduce(0) { $0 + $1.netSOL }
    }
}

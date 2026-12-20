import Foundation
import Observation

/// A quoted real-money order waiting for confirmation.
struct LiveOrderPreview: Identifiable {
    let id = UUID()
    let side: TradeSide
    let token: TokenRef
    let marketPriceSOL: Double
    var quote: JupiterQuote
    let tokenDecimals: Int
    let positionID: UUID?
    let byBot: Bool
    var quotedAt: Date
    /// For sells: whether the whole on-chain balance is sold.
    let isFullExit: Bool

    private var tokenScale: Double { pow(10, Double(tokenDecimals)) }

    /// SOL in for buys, tokens in for sells (human units).
    var inputAmount: Double { side == .buy ? Lamports.toSOL(quote.inAmount) : Double(quote.inAmount) / tokenScale }
    /// Tokens out for buys, SOL out for sells (human units).
    var outputAmount: Double { side == .buy ? Double(quote.outAmount) / tokenScale : Lamports.toSOL(quote.outAmount) }
    var minimumOutput: Double {
        side == .buy ? Double(quote.otherAmountThreshold) / tokenScale : Lamports.toSOL(quote.otherAmountThreshold)
    }
}

enum LiveExecutionError: LocalizedError {
    case busy
    case feePayerMismatch
    case notConfirmed(signature: String)
    case failedOnChain(signature: String, reason: String)
    case sessionLocked
    case invalidEndpoint(String)
    case noOnChainBalance

    var errorDescription: String? {
        switch self {
        case .busy: return "Another live order is in progress."
        case .feePayerMismatch: return "The swap transaction is not paid by your wallet. Refused to sign."
        case let .notConfirmed(sig): return "Sent but not confirmed within 60 s. Check it on an explorer: \(sig)"
        case let .failedOnChain(sig, reason): return "Transaction failed on-chain (\(reason)). Signature: \(sig)"
        case .sessionLocked: return "The bot's signing session is locked. Unlock it from the Sniper tab."
        case let .invalidEndpoint(url): return "Invalid endpoint URL: \(url)"
        case .noOnChainBalance: return "This wallet holds none of this token."
        }
    }
}

/// Real-money trading from the imported wallet: Jupiter quote → unsigned transaction →
/// on-device Ed25519 signature → RPC submission → confirmation → ledger entry from measured balances.
@MainActor
@Observable
final class LiveTradingService {
    private(set) var ledger: PositionLedger
    private(set) var isBusy = false
    private(set) var statusMessage: String?
    private(set) var lastSaveError: String?

    @ObservationIgnored private let persistence: PersistenceController
    @ObservationIgnored private let wallet: WalletService
    @ObservationIgnored private let notifications: NotificationService
    @ObservationIgnored private let settingsProvider: () -> LiveTradingSettings

    /// Quotes older than this are refreshed before signing.
    static let quoteMaxAge: TimeInterval = 20

    init(persistence: PersistenceController, wallet: WalletService, notifications: NotificationService,
         settings: @escaping () -> LiveTradingSettings) {
        self.persistence = persistence
        self.wallet = wallet
        self.notifications = notifications
        self.settingsProvider = settings
        ledger = (try? persistence.loadLiveLedger()) ?? PositionLedger(mode: .live)
    }

    var settings: LiveTradingSettings { settingsProvider() }

    func rpc() throws -> SolanaRPCClient {
        guard let url = URL(string: settings.rpcURL), url.scheme == "https" else { throw LiveExecutionError.invalidEndpoint(settings.rpcURL) }
        return SolanaRPCClient(endpoint: url)
    }

    func jupiter() throws -> JupiterClient {
        guard let url = URL(string: settings.jupiterBaseURL), url.scheme == "https" else {
            throw LiveExecutionError.invalidEndpoint(settings.jupiterBaseURL)
        }
        return JupiterClient(baseURL: url, apiKey: nil)
    }

    func spentToday(now: Date = Date()) -> Double { ledger.buySpend(since: Calendar.current.startOfDay(for: now)) }

    func markProcessed(signalID: String) {
        ledger.markProcessed(signalID: signalID)
        save()
    }

    // MARK: Prepare

    func prepareBuy(token: Token, amountSOL: Double, byBot: Bool) async throws -> LiveOrderPreview {
        let rpc = try rpc()
        if wallet.solBalance == nil { await wallet.refreshBalances(rpc: rpc) }
        if let rejection = LiveTradeGuard.checkBuy(token: token, amountSOL: amountSOL, settings: settings, hasWallet: wallet.hasWallet,
                                                   walletSOL: wallet.solBalance ?? 0, spentTodaySOL: spentToday(), byBot: byBot) {
            throw rejection
        }
        let decimals = try await rpc.tokenDecimals(mint: token.address)
        let quote = try await jupiter().quote(inputMint: DexScreenerClient.wrappedSOLMint, outputMint: token.address,
                                              amount: Lamports.from(sol: amountSOL), slippageBps: settings.slippageBps)
        if let rejection = LiveTradeGuard.checkQuote(quote, settings: settings) { throw rejection }
        let existing = ledger.openPosition(for: token.address)?.id
        return LiveOrderPreview(side: .buy, token: token.ref, marketPriceSOL: token.priceSOL, quote: quote, tokenDecimals: decimals,
                                positionID: existing, byBot: byBot, quotedAt: Date(), isFullExit: false)
    }

    func prepareSell(position: Position, fraction: Double, marketPriceSOL: Double, byBot: Bool) async throws -> LiveOrderPreview {
        guard fraction > 0, fraction <= 1 else { throw TradingError.invalidQuantity }
        let rpc = try rpc()
        await wallet.refreshBalances(rpc: rpc)
        if let rejection = LiveTradeGuard.checkSell(token: position.token, settings: settings, hasWallet: wallet.hasWallet,
                                                    walletSOL: wallet.solBalance ?? 0) {
            throw rejection
        }
        guard let balance = wallet.tokenBalances.first(where: { $0.mint == position.token.address }), balance.amount > 0 else {
            throw LiveExecutionError.noOnChainBalance
        }
        let scale = pow(10, Double(balance.decimals))
        let positionUnits = UInt64((position.quantity * scale).rounded(.down))
        let amount: UInt64
        let full: Bool
        if fraction >= 1 {
            // Sell what the position holds, or the whole balance if it is smaller (or within rounding of it).
            amount = balance.amount <= positionUnits + positionUnits / 1_000 ? balance.amount : positionUnits
            full = true
        } else {
            amount = min(balance.amount, UInt64((Double(positionUnits) * fraction).rounded(.down)))
            full = false
        }
        guard amount > 0 else { throw TradingError.invalidQuantity }
        let quote = try await jupiter().quote(inputMint: position.token.address, outputMint: DexScreenerClient.wrappedSOLMint,
                                              amount: amount, slippageBps: settings.slippageBps)
        if let rejection = LiveTradeGuard.checkQuote(quote, settings: settings) { throw rejection }
        return LiveOrderPreview(side: .sell, token: position.token, marketPriceSOL: marketPriceSOL, quote: quote,
                                tokenDecimals: balance.decimals, positionID: position.id, byBot: byBot, quotedAt: Date(), isFullExit: full)
    }

    // MARK: Execute

    @discardableResult
    func execute(_ preview: LiveOrderPreview, reason: TradeReason, signalID: String? = nil) async throws -> Trade {
        guard !isBusy else { throw LiveExecutionError.busy }
        if preview.byBot && !wallet.isSessionUnlocked { throw LiveExecutionError.sessionLocked }
        isBusy = true
        defer { isBusy = false; statusMessage = nil }

        let rpc = try rpc()
        let jupiter = try jupiter()
        guard let owner = wallet.address else { throw LiveTradeRejection.noWallet }
        var order = preview

        if Date().timeIntervalSince(order.quotedAt) > Self.quoteMaxAge {
            statusMessage = "Refreshing quote…"
            order.quote = try await jupiter.quote(inputMint: order.quote.inputMint, outputMint: order.quote.outputMint,
                                                  amount: order.quote.inAmount, slippageBps: settings.slippageBps)
            order.quotedAt = Date()
            if let rejection = LiveTradeGuard.checkQuote(order.quote, settings: settings) { throw rejection }
        }

        statusMessage = "Reading balances…"
        let before = try await balances(rpc: rpc, owner: owner, mint: order.token.address)

        statusMessage = "Building swap…"
        let unsigned = try await jupiter.swapTransaction(for: order.quote, userPublicKey: owner,
                                                         maxPriorityFeeLamports: settings.maxPriorityFeeLamports)

        statusMessage = "Waiting for Face ID…"
        let verb = order.side == .buy ? "Buy" : "Sell"
        let signed: SolanaWireTransaction = try await wallet.withKeypair(reason: "\(verb) \(order.token.symbol) with real SOL") { keypair in
            var tx = try SolanaWireTransaction(base64: unsigned)
            guard tx.feePayer == keypair.publicKey else { throw LiveExecutionError.feePayerMismatch }
            try tx.sign(with: keypair)
            return tx
        }

        statusMessage = "Sending…"
        let signature = try await rpc.sendTransaction(base64: signed.base64)
        statusMessage = "Confirming…"
        switch try await rpc.waitForConfirmation(signature) {
        case .confirmed: break
        case .pending: throw LiveExecutionError.notConfirmed(signature: signature)
        case let .failed(reason): throw LiveExecutionError.failedOnChain(signature: signature, reason: reason)
        }

        let after = (try? await balances(rpc: rpc, owner: owner, mint: order.token.address)) ?? before
        let trade = try record(order, before: before, after: after, signature: signature, reason: reason, signalID: signalID)
        save()
        await wallet.refreshBalances(rpc: rpc)
        notifications.post(.liveTrade, title: "LIVE \(verb.uppercased()) \(order.token.symbol)",
                           message: order.side == .buy
                               ? "Spent \(Fmt.sol(trade.netSOL, decimals: 4)) SOL · tx \(Fmt.shortAddress(signature))"
                               : "Received \(Fmt.sol(trade.netSOL, decimals: 4)) SOL · PNL \(Fmt.signedSOL(trade.realizedPNLSOL ?? 0, decimals: 4))",
                           tokenAddress: order.token.address)
        return trade
    }

    private struct Balances { let lamports: UInt64; let tokenUnits: UInt64 }

    private func balances(rpc: SolanaRPCClient, owner: String, mint: String) async throws -> Balances {
        let lamports = try await rpc.balanceLamports(of: owner)
        let token = try await rpc.tokenBalances(owner: owner).first { $0.mint == mint }?.amount ?? 0
        return Balances(lamports: lamports, tokenUnits: token)
    }

    /// Books the fill from measured balance changes, falling back to the quote when the RPC lags.
    private func record(_ order: LiveOrderPreview, before: Balances, after: Balances, signature: String,
                        reason: TradeReason, signalID: String?) throws -> Trade {
        let scale = pow(10, Double(order.tokenDecimals))
        switch order.side {
        case .buy:
            let received = after.tokenUnits > before.tokenUnits ? after.tokenUnits - before.tokenUnits : order.quote.outAmount
            let gross = Lamports.toSOL(order.quote.inAmount)
            let spent = before.lamports > after.lamports ? Lamports.toSOL(before.lamports - after.lamports) : gross
            // Everything spent beyond the swap input (network, priority fee, token account rent) is booked as fee.
            return try ledger.recordBuy(token: order.token, quantity: Double(received) / scale, grossSOL: gross,
                                        feeSOL: max(0, spent - gross), marketPriceSOL: order.marketPriceSOL, reason: reason,
                                        signalID: signalID, txSignature: signature, at: Date())
        case .sell:
            guard let positionID = order.positionID, let position = ledger.position(id: positionID) else {
                throw TradingError.positionNotFound
            }
            let soldUnits = before.tokenUnits > after.tokenUnits ? before.tokenUnits - after.tokenUnits : order.quote.inAmount
            let quantity = order.isFullExit ? position.quantity : min(position.quantity, Double(soldUnits) / scale)
            let gross = Lamports.toSOL(order.quote.outAmount)
            let received = after.lamports > before.lamports ? Lamports.toSOL(after.lamports - before.lamports) : gross
            return try ledger.recordSell(positionID: positionID, quantity: quantity, grossSOL: gross,
                                         feeSOL: max(0, gross - received), marketPriceSOL: order.marketPriceSOL,
                                         reason: reason, txSignature: signature, at: Date())
        }
    }

    private func save() {
        do {
            try persistence.saveLive(ledger)
            lastSaveError = nil
        } catch {
            lastSaveError = error.localizedDescription
        }
    }
}

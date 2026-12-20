import Foundation

enum LiveTradeRejection: LocalizedError, Equatable {
    case liveTradingDisabled
    case riskNotAcknowledged
    case noWallet
    case notLiveToken
    case invalidMint
    case amountNotPositive
    case aboveTradeCap(cap: Double)
    case aboveDailyCap(remaining: Double)
    case insufficientBalance(available: Double, required: Double)
    case priceImpactTooHigh(impact: Double, max: Double)
    case botNotAllowed

    var errorDescription: String? {
        switch self {
        case .liveTradingDisabled: return "Live trading is off. Turn it on in Settings › Wallet."
        case .riskNotAcknowledged: return "Accept the live-trading risk warning first."
        case .noWallet: return "Import a wallet first."
        case .notLiveToken: return "Only tokens from the live DexScreener feed can be traded for real. Simulated tokens do not exist on-chain."
        case .invalidMint: return "This token address is not a valid Solana mint."
        case .amountNotPositive: return "Enter an amount greater than zero."
        case let .aboveTradeCap(cap): return String(format: "Above your per-trade cap of %.3f SOL.", cap)
        case let .aboveDailyCap(remaining): return String(format: "Above your daily cap: %.3f SOL left today.", remaining)
        case let .insufficientBalance(available, required):
            return String(format: "Wallet has %.4f SOL; %.4f SOL needed including the fee reserve.", available, required)
        case let .priceImpactTooHigh(impact, max): return String(format: "Price impact %.2f%% is above your %.2f%% limit.", impact, max)
        case .botNotAllowed: return "The bot is not allowed to trade live. Enable it in Settings › Wallet."
        }
    }
}

/// Checks every real-money buy against the user's limits before anything is signed.
enum LiveTradeGuard {
    /// SOL kept aside for network fees, priority fees and token-account rent.
    static let feeReserveSOL = 0.01

    static func checkBuy(token: Token, amountSOL: Double, settings: LiveTradingSettings, hasWallet: Bool,
                         walletSOL: Double, spentTodaySOL: Double, byBot: Bool) -> LiveTradeRejection? {
        if !settings.isEnabled { return .liveTradingDisabled }
        if !settings.riskAcknowledged { return .riskNotAcknowledged }
        if byBot && !settings.allowBotLiveTrading { return .botNotAllowed }
        if !hasWallet { return .noWallet }
        if token.source != .dexScreener { return .notLiveToken }
        if !Base58.isValidSolanaAddress(token.address) { return .invalidMint }
        if !(amountSOL.isFinite && amountSOL > 0) { return .amountNotPositive }
        if amountSOL > settings.maxTradeSOL + 1e-12 { return .aboveTradeCap(cap: settings.maxTradeSOL) }
        let remaining = max(0, settings.maxDailySpendSOL - spentTodaySOL)
        if amountSOL > remaining + 1e-12 { return .aboveDailyCap(remaining: remaining) }
        let required = amountSOL + feeReserveSOL
        if walletSOL + 1e-12 < required { return .insufficientBalance(available: walletSOL, required: required) }
        return nil
    }

    static func checkSell(token: TokenRef, settings: LiveTradingSettings, hasWallet: Bool, walletSOL: Double) -> LiveTradeRejection? {
        if !settings.isEnabled { return .liveTradingDisabled }
        if !settings.riskAcknowledged { return .riskNotAcknowledged }
        if !hasWallet { return .noWallet }
        if !Base58.isValidSolanaAddress(token.address) { return .invalidMint }
        // Selling still costs a network fee.
        if walletSOL < 0.001 { return .insufficientBalance(available: walletSOL, required: 0.001) }
        return nil
    }

    static func checkQuote(_ quote: JupiterQuote, settings: LiveTradingSettings) -> LiveTradeRejection? {
        quote.priceImpactPercent > settings.maxPriceImpactPercent
            ? .priceImpactTooHigh(impact: quote.priceImpactPercent, max: settings.maxPriceImpactPercent)
            : nil
    }
}

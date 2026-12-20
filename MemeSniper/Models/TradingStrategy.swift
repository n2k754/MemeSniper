import Foundation

/// Configuration of the sniper strategy. All thresholds are evaluated by `StrategyEngine`.
struct StrategyConfig: Codable, Equatable {
    var isEnabled: Bool = true

    // Sizing
    var buyAmountSOL: Double = 0.25
    var maxPositionSizeSOL: Double = 0.5
    var maxOpenPositions: Int = 5
    /// Maximum share of portfolio equity allowed in open positions, in percent.
    var maxExposurePercent: Double = 50

    // Exits
    var takeProfitPercent: Double = 60
    var stopLossPercent: Double = 25
    /// Close a position after this many minutes. 0 disables the rule.
    var maxHoldMinutes: Double = 0

    // Risk
    /// Realized loss for the current day at which the bot stops opening positions.
    var maxDailyLossSOL: Double = 1.0

    // Entry filters
    var minLiquidityUSD: Double = 8_000
    var maxTokenAgeMinutes: Double = 60
    var minVolumeUSD: Double = 5_000
    var minPriceChange5mPercent: Double = 8
    /// Skip tokens that already ran too far in 5 minutes.
    var maxPriceChange5mPercent: Double = 250
    /// Minimum share of buys among 5-minute transactions (0...1).
    var minBuyRatio: Double = 0.55
    var minTxns5m: Int = 15

    /// Effective size of one entry.
    var entrySizeSOL: Double { min(buyAmountSOL, maxPositionSizeSOL) }

    static let `default` = StrategyConfig()

    static let conservative: StrategyConfig = {
        var c = StrategyConfig()
        c.buyAmountSOL = 0.1
        c.maxPositionSizeSOL = 0.2
        c.maxOpenPositions = 3
        c.maxExposurePercent = 25
        c.takeProfitPercent = 35
        c.stopLossPercent = 15
        c.maxDailyLossSOL = 0.5
        c.minLiquidityUSD = 20_000
        c.minVolumeUSD = 15_000
        c.minPriceChange5mPercent = 10
        c.maxPriceChange5mPercent = 120
        c.minBuyRatio = 0.6
        c.minTxns5m = 25
        return c
    }()

    static let degen: StrategyConfig = {
        var c = StrategyConfig()
        c.buyAmountSOL = 0.5
        c.maxPositionSizeSOL = 1
        c.maxOpenPositions = 8
        c.maxExposurePercent = 80
        c.takeProfitPercent = 120
        c.stopLossPercent = 35
        c.maxDailyLossSOL = 3
        c.minLiquidityUSD = 4_000
        c.maxTokenAgeMinutes = 30
        c.minVolumeUSD = 2_000
        c.minPriceChange5mPercent = 5
        c.maxPriceChange5mPercent = 500
        c.minBuyRatio = 0.5
        c.minTxns5m = 8
        return c
    }()
}

/// How simulated orders are filled.
struct ExecutionSettings: Codable, Equatable {
    /// Adverse price move applied to every fill, in percent (buy fills higher, sell fills lower).
    var slippagePercent: Double = 1.0
    /// Fixed fee charged per transaction, in SOL (network + priority fee).
    var feeSOL: Double = 0.0015

    static let `default` = ExecutionSettings()
}

import Foundation

enum AppTheme: String, Codable, CaseIterable, Identifiable {
    case terminal
    case oled

    var id: String { rawValue }
    var title: String { self == .terminal ? "Terminal dark" : "OLED black" }
}

struct ScannerSettings: Codable, Equatable {
    var minLiquidityUSD: Double = 0
    var maxTokenAgeMinutes: Double = 0   // 0 = no limit
    var minVolumeUSD: Double = 0
    var defaultSort: TokenSort = .newest

    func passes(_ token: Token, now: Date) -> Bool {
        if token.liquidityUSD < minLiquidityUSD { return false }
        if token.volume24hUSD < minVolumeUSD { return false }
        if maxTokenAgeMinutes > 0 && token.age(at: now) > maxTokenAgeMinutes * 60 { return false }
        return true
    }
}

struct AppearanceSettings: Codable, Equatable {
    var theme: AppTheme = .terminal
    var compact: Bool = false
    var haptics: Bool = true
}

struct SimulationSettings: Codable, Equatable {
    var startingBalanceSOL: Double = 10
}

/// Settings for real-money trading. Everything here is off or capped by default.
struct LiveTradingSettings: Codable, Equatable {
    /// Master switch for real-money trading. Requires an imported wallet and the risk acknowledgement.
    var isEnabled: Bool = false
    var riskAcknowledged: Bool = false
    /// Lets the sniper bot open real positions. Off by default and independent of `isEnabled`.
    var allowBotLiveTrading: Bool = false
    /// Hard cap for one buy, in SOL.
    var maxTradeSOL: Double = 0.1
    /// Hard cap for SOL spent on buys per calendar day.
    var maxDailySpendSOL: Double = 0.5
    /// Swaps are refused when the quoted price impact is above this, in percent.
    var maxPriceImpactPercent: Double = 5
    var slippageBps: Int = 300
    /// Max priority fee paid per swap, in lamports (0.001 SOL = 1_000_000).
    var maxPriorityFeeLamports: UInt64 = 1_000_000
    /// Keep the wallet unlocked for the bot for this many minutes after Face ID.
    var botSessionMinutes: Double = 30
    var rpcURL: String = "https://api.mainnet-beta.solana.com"
    var jupiterBaseURL: String = "https://lite-api.jup.ag/swap/v1"
}

struct AppSettings: Codable, Equatable {
    var strategy: StrategyConfig = .default
    var execution: ExecutionSettings = .default
    var scanner: ScannerSettings = ScannerSettings()
    var appearance: AppearanceSettings = AppearanceSettings()
    var simulation: SimulationSettings = SimulationSettings()
    var live: LiveTradingSettings = LiveTradingSettings()
    var dataSource: MarketDataSource = .simulated

    static let `default` = AppSettings()

    // Tolerant decoding so new fields never wipe saved settings.
    init() {}

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        strategy = (try? c.decode(StrategyConfig.self, forKey: .strategy)) ?? .default
        execution = (try? c.decode(ExecutionSettings.self, forKey: .execution)) ?? .default
        scanner = (try? c.decode(ScannerSettings.self, forKey: .scanner)) ?? ScannerSettings()
        appearance = (try? c.decode(AppearanceSettings.self, forKey: .appearance)) ?? AppearanceSettings()
        simulation = (try? c.decode(SimulationSettings.self, forKey: .simulation)) ?? SimulationSettings()
        live = (try? c.decode(LiveTradingSettings.self, forKey: .live)) ?? LiveTradingSettings()
        dataSource = (try? c.decode(MarketDataSource.self, forKey: .dataSource)) ?? .simulated
    }
}

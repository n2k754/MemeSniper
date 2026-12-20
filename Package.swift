// swift-tools-version:5.9
// Builds the platform-independent core of MEME SNIPER (models, paper trading, strategy,
// market simulator, wallet crypto) so its unit tests run with `swift test`, including on Linux CI.
// The iOS app itself is built from MemeSniper.xcodeproj.
import PackageDescription

let coreSources = [
    "Models/Token.swift",
    "Models/Trade.swift",
    "Models/Position.swift",
    "Models/TradingStrategy.swift",
    "Models/Portfolio.swift",
    "Models/RiskAssessment.swift",
    "Models/AppSettings.swift",
    "Services/PositionLedger.swift",
    "Services/PaperTradingEngine.swift",
    "Services/StrategyEngine.swift",
    "Services/MarketSimulator.swift",
    "Services/DexScreenerClient.swift",
    "Services/DemoDataFactory.swift",
    "Services/HTTPTransport.swift",
    "Utilities/NumberFormatter.swift",
    "Wallet/Base58.swift",
    "Wallet/SolanaKeypair.swift",
    "Wallet/Mnemonic.swift",
    "Wallet/BIP39Wordlist.swift",
    "Wallet/SolanaTransaction.swift",
    "Wallet/SolanaRPCClient.swift",
    "Wallet/JupiterClient.swift",
    "Wallet/LiveTradeGuard.swift",
]

let package = Package(
    name: "MemeSniperCore",
    platforms: [.iOS(.v17), .macOS(.v14)],
    products: [.library(name: "MemeSniperCore", targets: ["MemeSniperCore"])],
    dependencies: [
        // CryptoKit replacement, only needed off Apple platforms.
        .package(url: "https://github.com/apple/swift-crypto.git", "3.0.0"..<"4.0.0"),
    ],
    targets: [
        .target(
            name: "MemeSniperCore",
            dependencies: [.product(name: "Crypto", package: "swift-crypto", condition: .when(platforms: [.linux]))],
            path: "MemeSniper",
            sources: coreSources
        ),
        .testTarget(
            name: "MemeSniperCoreTests",
            dependencies: [
                "MemeSniperCore",
                .product(name: "Crypto", package: "swift-crypto", condition: .when(platforms: [.linux])),
            ],
            path: "MemeSniperTests"
        ),
    ]
)

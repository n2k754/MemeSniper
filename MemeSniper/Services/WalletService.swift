import Foundation
import Observation

/// The imported Solana wallet. Only the public address is kept in memory; the secret key lives in
/// the Keychain and is read behind Face ID for each signature, unless the user unlocks a time-limited
/// bot session (then the key stays in memory until the session ends, the app goes to background,
/// or the bot stops).
@MainActor
@Observable
final class WalletService {
    private static let addressKey = "memesniper.wallet.address"

    private(set) var address: String?
    private(set) var solBalance: Double?
    private(set) var tokenBalances: [TokenBalance] = []
    private(set) var isRefreshing = false
    private(set) var lastError: String?
    private(set) var lastRefresh: Date?
    private(set) var sessionExpiresAt: Date?

    @ObservationIgnored private var sessionKey: SolanaKeypair?
    @ObservationIgnored private let defaults: UserDefaults

    var hasWallet: Bool { address != nil }

    var isSessionUnlocked: Bool {
        guard let exp = sessionExpiresAt, sessionKey != nil else { return false }
        return exp > Date()
    }

    init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
        address = defaults.string(forKey: Self.addressKey)
    }

    // MARK: Import

    /// Parses the input without storing anything, so the user can check the address first.
    func preview(input: String, passphrase: String, account: UInt32) throws -> SolanaKeypair {
        try Mnemonic.importKeypair(from: input, passphrase: passphrase, account: account)
    }

    /// Stores the key in the Keychain (device-only, Face ID protected) and remembers the public address.
    func save(_ keypair: SolanaKeypair) throws {
        try KeychainStore.saveSecret(keypair.secretKeyBytes)
        address = keypair.address
        defaults.set(keypair.address, forKey: Self.addressKey)
        solBalance = nil
        tokenBalances = []
        lockSession()
    }

    func removeWallet() {
        try? KeychainStore.deleteSecret()
        defaults.removeObject(forKey: Self.addressKey)
        address = nil
        solBalance = nil
        tokenBalances = []
        lockSession()
    }

    // MARK: Balances

    func refreshBalances(rpc: SolanaRPCClient) async {
        guard let address, !isRefreshing else { return }
        isRefreshing = true
        defer { isRefreshing = false }
        do {
            let lamports = try await rpc.balanceLamports(of: address)
            let tokens = try await rpc.tokenBalances(owner: address)
            solBalance = Lamports.toSOL(lamports)
            tokenBalances = tokens
            lastRefresh = Date()
            lastError = nil
        } catch {
            lastError = error.localizedDescription
        }
    }

    // MARK: Signing

    /// Gives `body` the keypair: from the unlocked bot session, or from the Keychain after Face ID.
    func withKeypair<T>(reason: String, _ body: (SolanaKeypair) throws -> T) async throws -> T {
        if isSessionUnlocked, let key = sessionKey { return try body(key) }
        let secret = try await Self.readSecret(reason: reason)
        let keypair = try SolanaKeypair(secretKey: secret)
        guard keypair.address == address else { throw WalletImportError.publicKeyMismatch }
        return try body(keypair)
    }

    /// Authenticates once and keeps the key in memory for `minutes`, so the bot can sign without prompts.
    func unlockSession(minutes: Double) async throws {
        let secret = try await Self.readSecret(reason: "Allow the sniper bot to sign live trades for \(Int(minutes)) minutes")
        let keypair = try SolanaKeypair(secretKey: secret)
        guard keypair.address == address else { throw WalletImportError.publicKeyMismatch }
        sessionKey = keypair
        sessionExpiresAt = Date().addingTimeInterval(max(1, minutes) * 60)
    }

    func lockSession() {
        sessionKey = nil
        sessionExpiresAt = nil
    }

    /// Ends an expired session.
    func checkSession() {
        if let exp = sessionExpiresAt, exp <= Date() { lockSession() }
    }

    private static func readSecret(reason: String) async throws -> [UInt8] {
        try await Task.detached(priority: .userInitiated) {
            try KeychainStore.loadSecret(reason: reason)
        }.value
    }
}

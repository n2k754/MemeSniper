import Foundation
#if canImport(CryptoKit)
import CryptoKit
#else
import Crypto
#endif

enum WalletImportError: LocalizedError, Equatable {
    case empty
    case unrecognizedFormat
    case invalidKeyLength(Int)
    case publicKeyMismatch
    case invalidWordCount(Int)
    case unknownWord(String)
    case checksumMismatch

    var errorDescription: String? {
        switch self {
        case .empty: return "Paste a private key or a recovery phrase."
        case .unrecognizedFormat: return "Not a base58 private key, a JSON key array, or a recovery phrase."
        case let .invalidKeyLength(n): return "A Solana private key is 64 bytes (or a 32-byte seed); got \(n) bytes."
        case .publicKeyMismatch: return "The key's public half does not match its private half. The key is corrupted."
        case let .invalidWordCount(n): return "A recovery phrase has 12, 15, 18, 21 or 24 words; got \(n)."
        case let .unknownWord(w): return "\"\(w)\" is not a BIP-39 word. Check the spelling."
        case .checksumMismatch: return "The recovery phrase checksum is wrong. A word is probably mistyped or out of order."
        }
    }
}

/// An Ed25519 keypair. The 32-byte seed is the secret; Solana "private keys" are seed ‖ public key (64 bytes).
struct SolanaKeypair {
    private let seed: [UInt8]
    let publicKey: [UInt8]

    var address: String { Base58.encode(publicKey) }

    /// 64-byte secret key in the Solana format (seed ‖ public key).
    var secretKeyBytes: [UInt8] { seed + publicKey }

    init(seed: [UInt8]) throws {
        guard seed.count == 32 else { throw WalletImportError.invalidKeyLength(seed.count) }
        let key = try Curve25519.Signing.PrivateKey(rawRepresentation: Data(seed))
        self.seed = seed
        self.publicKey = [UInt8](key.publicKey.rawRepresentation)
    }

    /// Accepts a 64-byte Solana secret key or a 32-byte seed.
    init(secretKey: [UInt8]) throws {
        switch secretKey.count {
        case 64:
            try self.init(seed: Array(secretKey[0..<32]))
            guard publicKey == Array(secretKey[32..<64]) else { throw WalletImportError.publicKeyMismatch }
        case 32:
            try self.init(seed: secretKey)
        default:
            throw WalletImportError.invalidKeyLength(secretKey.count)
        }
    }

    /// Parses what wallets export: a base58 string (Phantom, Solflare, Backpack) or a JSON byte array (Solana CLI).
    static func parse(privateKey input: String) throws -> SolanaKeypair {
        let text = input.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { throw WalletImportError.empty }
        if text.hasPrefix("[") {
            guard let data = text.data(using: .utf8),
                  let numbers = try? JSONDecoder().decode([Int].self, from: data),
                  numbers.allSatisfy({ (0...255).contains($0) }) else { throw WalletImportError.unrecognizedFormat }
            return try SolanaKeypair(secretKey: numbers.map { UInt8($0) })
        }
        guard let bytes = Base58.decode(text) else { throw WalletImportError.unrecognizedFormat }
        return try SolanaKeypair(secretKey: bytes)
    }

    func sign(_ message: [UInt8]) throws -> [UInt8] {
        let key = try Curve25519.Signing.PrivateKey(rawRepresentation: Data(seed))
        return [UInt8](try key.signature(for: Data(message)))
    }

    static func verify(signature: [UInt8], message: [UInt8], publicKey: [UInt8]) -> Bool {
        guard let key = try? Curve25519.Signing.PublicKey(rawRepresentation: Data(publicKey)) else { return false }
        return key.isValidSignature(Data(signature), for: Data(message))
    }
}

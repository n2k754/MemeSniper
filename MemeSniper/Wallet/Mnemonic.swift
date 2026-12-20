import Foundation
#if canImport(CryptoKit)
import CryptoKit
#else
import Crypto
#endif

/// BIP-39 recovery phrases and SLIP-0010 Ed25519 derivation, as used by Phantom, Solflare and Backpack.
enum Mnemonic {
    /// Derivation path used by Phantom / Solflare / Backpack for account `n`: m/44'/501'/n'/0'.
    static func solanaPath(account: UInt32) -> [UInt32] { [44, 501, account, 0] }

    static func words(in phrase: String) -> [String] {
        phrase.decomposedStringWithCompatibilityMapping
            .lowercased()
            .split(whereSeparator: { $0.isWhitespace })
            .map(String.init)
    }

    /// Checks word count, vocabulary and checksum.
    static func validate(_ words: [String]) throws {
        guard [12, 15, 18, 21, 24].contains(words.count) else { throw WalletImportError.invalidWordCount(words.count) }
        var bits: [Bool] = []
        for word in words {
            guard let index = BIP39Wordlist.index[word] else { throw WalletImportError.unknownWord(word) }
            for shift in (0..<11).reversed() { bits.append((index >> shift) & 1 == 1) }
        }
        let checksumBits = bits.count / 33
        let entropyBits = bits.count - checksumBits
        var entropy = [UInt8](repeating: 0, count: entropyBits / 8)
        for i in 0..<entropyBits where bits[i] { entropy[i / 8] |= 1 << (7 - UInt8(i % 8)) }
        let hash = [UInt8](SHA256.hash(data: Data(entropy)))
        for i in 0..<checksumBits {
            let expected = (hash[i / 8] >> (7 - UInt8(i % 8))) & 1 == 1
            if bits[entropyBits + i] != expected { throw WalletImportError.checksumMismatch }
        }
    }

    /// BIP-39 seed: PBKDF2-HMAC-SHA512(mnemonic, "mnemonic" + passphrase, 2048 rounds, 64 bytes).
    static func seed(phrase: String, passphrase: String = "") -> [UInt8] {
        let mnemonic = words(in: phrase).joined(separator: " ")
        let salt = Array(("mnemonic" + passphrase).decomposedStringWithCompatibilityMapping.utf8)
        return pbkdf2SHA512(password: Array(mnemonic.utf8), salt: salt, iterations: 2048, keyLength: 64)
    }

    /// SLIP-0010 Ed25519 derivation. Every index is hardened.
    static func deriveEd25519(seed: [UInt8], path: [UInt32]) -> (key: [UInt8], chainCode: [UInt8]) {
        var i = hmacSHA512(key: Array("ed25519 seed".utf8), data: seed)
        var key = Array(i[0..<32])
        var chain = Array(i[32..<64])
        for index in path {
            let hardened = index | 0x8000_0000
            let data: [UInt8] = [0] + key + [UInt8(hardened >> 24 & 0xFF), UInt8(hardened >> 16 & 0xFF),
                                              UInt8(hardened >> 8 & 0xFF), UInt8(hardened & 0xFF)]
            i = hmacSHA512(key: chain, data: data)
            key = Array(i[0..<32])
            chain = Array(i[32..<64])
        }
        return (key, chain)
    }

    static func keypair(phrase: String, passphrase: String = "", account: UInt32 = 0) throws -> SolanaKeypair {
        let list = words(in: phrase)
        guard !list.isEmpty else { throw WalletImportError.empty }
        try validate(list)
        let derived = deriveEd25519(seed: seed(phrase: phrase, passphrase: passphrase), path: solanaPath(account: account))
        return try SolanaKeypair(seed: derived.key)
    }

    /// Imports either a recovery phrase or a private key, whichever `input` looks like.
    static func importKeypair(from input: String, passphrase: String = "", account: UInt32 = 0) throws -> SolanaKeypair {
        let text = input.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { throw WalletImportError.empty }
        if words(in: text).count > 1 && !text.hasPrefix("[") {
            return try keypair(phrase: text, passphrase: passphrase, account: account)
        }
        return try SolanaKeypair.parse(privateKey: text)
    }

    // MARK: Primitives

    static func hmacSHA512(key: [UInt8], data: [UInt8]) -> [UInt8] {
        [UInt8](HMAC<SHA512>.authenticationCode(for: Data(data), using: SymmetricKey(data: Data(key))))
    }

    static func pbkdf2SHA512(password: [UInt8], salt: [UInt8], iterations: Int, keyLength: Int) -> [UInt8] {
        let key = SymmetricKey(data: Data(password))
        var output: [UInt8] = []
        var block: UInt32 = 1
        while output.count < keyLength {
            let blockBytes: [UInt8] = [UInt8(block >> 24 & 0xFF), UInt8(block >> 16 & 0xFF), UInt8(block >> 8 & 0xFF), UInt8(block & 0xFF)]
            var u = [UInt8](HMAC<SHA512>.authenticationCode(for: Data(salt + blockBytes), using: key))
            var t = u
            if iterations > 1 {
                for _ in 1..<iterations {
                    u = [UInt8](HMAC<SHA512>.authenticationCode(for: Data(u), using: key))
                    for j in 0..<t.count { t[j] ^= u[j] }
                }
            }
            output += t
            block += 1
        }
        return Array(output.prefix(keyLength))
    }
}

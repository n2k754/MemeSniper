import Foundation

enum TransactionError: LocalizedError, Equatable {
    case truncated
    case malformed(String)
    case signerNotRequired
    case invalidBase64

    var errorDescription: String? {
        switch self {
        case .truncated: return "The transaction data is truncated."
        case let .malformed(why): return "Malformed transaction: \(why)."
        case .signerNotRequired: return "The transaction does not ask this wallet to sign. Refusing to sign it."
        case .invalidBase64: return "The transaction is not valid base64."
        }
    }
}

/// Reads the wire format of a Solana transaction (legacy or v0) far enough to sign it.
///
/// Layout: compact-u16 signature count, 64-byte signatures, then the message.
/// Message: [0x80 | version] for versioned messages, then header (3 bytes), compact-u16 key count, 32-byte keys, …
/// The signature for signer i is Ed25519(message bytes) placed in slot i.
struct SolanaWireTransaction {
    private(set) var bytes: [UInt8]
    let signatureCount: Int
    let signaturesOffset: Int
    let messageOffset: Int
    let isVersioned: Bool
    let requiredSigners: [[UInt8]]
    let feePayer: [UInt8]

    init(bytes: [UInt8]) throws {
        self.bytes = bytes
        var cursor = 0
        let count = try Self.readCompactU16(bytes, &cursor)
        guard count >= 1 && count <= 16 else { throw TransactionError.malformed("signature count \(count)") }
        signatureCount = count
        signaturesOffset = cursor
        cursor += count * 64
        guard cursor < bytes.count else { throw TransactionError.truncated }
        messageOffset = cursor

        isVersioned = bytes[cursor] & 0x80 != 0
        if isVersioned {
            let version = bytes[cursor] & 0x7F
            guard version == 0 else { throw TransactionError.malformed("unsupported message version \(version)") }
            cursor += 1
        }
        guard cursor + 3 <= bytes.count else { throw TransactionError.truncated }
        let numRequired = Int(bytes[cursor])
        cursor += 3
        guard numRequired == count else { throw TransactionError.malformed("header expects \(numRequired) signatures, found \(count)") }
        let keyCount = try Self.readCompactU16(bytes, &cursor)
        guard keyCount >= numRequired, cursor + keyCount * 32 <= bytes.count else { throw TransactionError.truncated }
        var keys: [[UInt8]] = []
        for i in 0..<numRequired { keys.append(Array(bytes[(cursor + i * 32)..<(cursor + (i + 1) * 32)])) }
        requiredSigners = keys
        feePayer = keys[0]
    }

    init(base64: String) throws {
        guard let data = Data(base64Encoded: base64) else { throw TransactionError.invalidBase64 }
        try self.init(bytes: [UInt8](data))
    }

    var message: [UInt8] { Array(bytes[messageOffset...]) }

    var base64: String { Data(bytes).base64EncodedString() }

    /// First signature, which is the transaction id once submitted.
    var signature: String { Base58.encode(Array(bytes[signaturesOffset..<(signaturesOffset + 64)])) }

    /// Signs the message with `keypair`, which must be one of the required signers.
    mutating func sign(with keypair: SolanaKeypair) throws {
        guard let slot = requiredSigners.firstIndex(of: keypair.publicKey) else { throw TransactionError.signerNotRequired }
        let signature = try keypair.sign(message)
        let start = signaturesOffset + slot * 64
        bytes.replaceSubrange(start..<(start + 64), with: signature)
    }

    static func readCompactU16(_ bytes: [UInt8], _ cursor: inout Int) throws -> Int {
        var value = 0
        var shift = 0
        for _ in 0..<3 {
            guard cursor < bytes.count else { throw TransactionError.truncated }
            let byte = Int(bytes[cursor])
            cursor += 1
            value |= (byte & 0x7F) << shift
            if byte & 0x80 == 0 { return value }
            shift += 7
        }
        throw TransactionError.malformed("compact-u16 too long")
    }

    static func encodeCompactU16(_ value: Int) -> [UInt8] {
        var v = value
        var out: [UInt8] = []
        repeat {
            var byte = UInt8(v & 0x7F)
            v >>= 7
            if v > 0 { byte |= 0x80 }
            out.append(byte)
        } while v > 0
        return out
    }
}

enum Lamports {
    static let perSOL: Double = 1_000_000_000

    static func from(sol: Double) -> UInt64 {
        guard sol.isFinite, sol > 0 else { return 0 }
        return UInt64((sol * perSOL).rounded(.down))
    }

    static func toSOL(_ lamports: UInt64) -> Double { Double(lamports) / perSOL }
}

import XCTest
#if canImport(CryptoKit)
import CryptoKit
#else
import Crypto
#endif
#if SWIFT_PACKAGE
@testable import MemeSniperCore
#else
@testable import MemeSniper
#endif

final class WalletCryptoTests: XCTestCase {
    // MARK: Base58

    func testBase58KnownVectors() {
        XCTAssertEqual(Base58.encode(Array("Hello World!".utf8)), "2NEpo7TZRRrLZSi2U")
        XCTAssertEqual(Base58.encode([0, 0, 0, 1]), "1112")
        XCTAssertEqual(Base58.encode([UInt8](repeating: 0, count: 32)), String(repeating: "1", count: 32))
        XCTAssertEqual(Base58.decode("2NEpo7TZRRrLZSi2U"), Array("Hello World!".utf8))
        XCTAssertNil(Base58.decode("0OIl"))
        XCTAssertTrue(Base58.isValidSolanaAddress("So11111111111111111111111111111111111111112"))
        XCTAssertFalse(Base58.isValidSolanaAddress("SIMabc"))
    }

    func testBase58RoundTrip() {
        var rng = SeededGenerator(seed: 11)
        for length in [1, 5, 32, 64, 100] {
            let bytes = (0..<length).map { _ in UInt8.random(in: 0...255, using: &rng) }
            XCTAssertEqual(Base58.decode(Base58.encode(bytes)), bytes)
        }
    }

    // MARK: Keys

    /// RFC 8032, section 7.1, test 1.
    func testEd25519PublicKeyDerivation() throws {
        let seed = try XCTUnwrap([UInt8](hex: "9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60"))
        let kp = try SolanaKeypair(seed: seed)
        XCTAssertEqual(kp.publicKey.hexString, "d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a")
        XCTAssertEqual(kp.secretKeyBytes.count, 64)
    }

    func testPrivateKeyFormats() throws {
        let kp = try SolanaKeypair(seed: [UInt8](repeating: 7, count: 32))
        let base58 = Base58.encode(kp.secretKeyBytes)
        XCTAssertEqual(try SolanaKeypair.parse(privateKey: base58).address, kp.address)
        XCTAssertEqual(try SolanaKeypair.parse(privateKey: "  \(base58)\n").address, kp.address)
        let json = "[" + kp.secretKeyBytes.map(String.init).joined(separator: ",") + "]"
        XCTAssertEqual(try SolanaKeypair.parse(privateKey: json).address, kp.address)
        XCTAssertEqual(try Mnemonic.importKeypair(from: base58).address, kp.address)
    }

    func testCorruptedKeysAreRejected() throws {
        let kp = try SolanaKeypair(seed: [UInt8](repeating: 7, count: 32))
        var tampered = kp.secretKeyBytes
        tampered[40] ^= 0xFF
        XCTAssertThrowsError(try SolanaKeypair.parse(privateKey: Base58.encode(tampered))) {
            XCTAssertEqual($0 as? WalletImportError, .publicKeyMismatch)
        }
        XCTAssertThrowsError(try SolanaKeypair.parse(privateKey: Base58.encode([1, 2, 3]))) {
            XCTAssertEqual($0 as? WalletImportError, .invalidKeyLength(3))
        }
        XCTAssertThrowsError(try SolanaKeypair.parse(privateKey: "not a key!!"))
        XCTAssertThrowsError(try SolanaKeypair.parse(privateKey: "[1,2,999]"))
        XCTAssertThrowsError(try SolanaKeypair.parse(privateKey: "   "))
    }

    func testSignatureVerifies() throws {
        let kp = try SolanaKeypair(seed: [UInt8](repeating: 3, count: 32))
        let msg = Array("hello solana".utf8)
        let sig = try kp.sign(msg)
        XCTAssertEqual(sig.count, 64)
        XCTAssertTrue(SolanaKeypair.verify(signature: sig, message: msg, publicKey: kp.publicKey))
        XCTAssertFalse(SolanaKeypair.verify(signature: sig, message: msg + [0], publicKey: kp.publicKey))
    }

    // MARK: Mnemonic

    func testBIP39WordlistIntegrity() {
        XCTAssertEqual(BIP39Wordlist.english.count, 2048)
        XCTAssertEqual(BIP39Wordlist.english.first, "abandon")
        XCTAssertEqual(BIP39Wordlist.english.last, "zoo")
        let file = BIP39Wordlist.english.joined(separator: "\n") + "\n"
        XCTAssertEqual([UInt8](SHA256.hash(data: Data(file.utf8))).hexString,
                       "2f5eed53a4727b4bf8880d8f3f199efc90e58503646d9ff8eff3a2ed3b24dbda")
    }

    /// Official BIP-39 vector (Trezor).
    func testBIP39SeedVector() {
        let phrase = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about"
        XCTAssertNoThrow(try Mnemonic.validate(Mnemonic.words(in: phrase)))
        XCTAssertEqual(Mnemonic.seed(phrase: phrase, passphrase: "TREZOR").hexString,
                       "c55257c360c07c72029aebc1b53c05ed0362ada38ead3e3e9efa3708e53495531f09a6987599d18264c1e1c92f2cf141630c7a3c4ab7c81b2f001698e7463b04")
    }

    func testMnemonicValidationErrors() {
        let twelveAbandon = Array(repeating: "abandon", count: 12)
        XCTAssertThrowsError(try Mnemonic.validate(twelveAbandon)) { XCTAssertEqual($0 as? WalletImportError, .checksumMismatch) }
        XCTAssertThrowsError(try Mnemonic.validate(Array(repeating: "abandon", count: 11))) {
            XCTAssertEqual($0 as? WalletImportError, .invalidWordCount(11))
        }
        XCTAssertThrowsError(try Mnemonic.validate(Array(repeating: "abandon", count: 11) + ["solanaa"])) {
            XCTAssertEqual($0 as? WalletImportError, .unknownWord("solanaa"))
        }
    }

    /// SLIP-0010 test vector 1 for ed25519.
    func testSLIP10Vector() throws {
        let seed = try XCTUnwrap([UInt8](hex: "000102030405060708090a0b0c0d0e0f"))
        let master = Mnemonic.deriveEd25519(seed: seed, path: [])
        XCTAssertEqual(master.key.hexString, "2b4be7f19ee27bbf30c667b642d5f4aa69fd169872f8fc3059c08ebae2eb19e7")
        XCTAssertEqual(master.chainCode.hexString, "90046a93de5380a72b5e45010748567d5ea02bbf6522f979e05c0d8d8ca9fffb")
        XCTAssertEqual(try SolanaKeypair(seed: master.key).publicKey.hexString,
                       "a4b2856bfec510abab89753fac1ac0e1112364e7d250545963f135f2a33188ed")
        let child = Mnemonic.deriveEd25519(seed: seed, path: [0])
        XCTAssertEqual(child.key.hexString, "68e0fe46dfb67e368c75379acec591dad19df3cde26e63b93a8e704f1dade7a3")
        XCTAssertEqual(child.chainCode.hexString, "8b59aa11380b624e81507a27fedda59fea6d0b779a778918a2fd3590e16e9c69")
    }

    func testPhraseImportIsDeterministicPerAccount() throws {
        let phrase = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about"
        let a0 = try Mnemonic.importKeypair(from: phrase)
        XCTAssertEqual(try Mnemonic.importKeypair(from: phrase.uppercased()).address, a0.address)
        XCTAssertNotEqual(try Mnemonic.keypair(phrase: phrase, account: 1).address, a0.address)
        XCTAssertTrue(Base58.isValidSolanaAddress(a0.address))
    }

    // MARK: Transactions

    /// Builds a minimal transaction (legacy or v0) whose signer slots are zeroed.
    private func makeTransaction(signers: [[UInt8]], versioned: Bool) -> [UInt8] {
        var bytes = SolanaWireTransaction.encodeCompactU16(signers.count)
        bytes += [UInt8](repeating: 0, count: 64 * signers.count)
        if versioned { bytes.append(0x80) }
        bytes += [UInt8(signers.count), 0, 1]
        let other = [UInt8](repeating: 9, count: 32)
        bytes += SolanaWireTransaction.encodeCompactU16(signers.count + 1)
        for s in signers { bytes += s }
        bytes += other
        bytes += [UInt8](repeating: 5, count: 32)   // recent blockhash
        bytes += [0]                                 // no instructions
        if versioned { bytes += [0] }                // no address lookup tables
        return bytes
    }

    func testSignsVersionedTransaction() throws {
        let kp = try SolanaKeypair(seed: [UInt8](repeating: 1, count: 32))
        var tx = try SolanaWireTransaction(base64: Data(makeTransaction(signers: [kp.publicKey], versioned: true)).base64EncodedString())
        XCTAssertTrue(tx.isVersioned)
        XCTAssertEqual(tx.feePayer, kp.publicKey)
        try tx.sign(with: kp)
        let signature = Array(tx.bytes[1..<65])
        XCTAssertTrue(SolanaKeypair.verify(signature: signature, message: tx.message, publicKey: kp.publicKey))
        XCTAssertEqual(tx.message.first, 0x80, "the message itself is not modified")
        XCTAssertEqual(tx.signature, Base58.encode(signature))
    }

    func testSignsSecondSlotOfLegacyTransaction() throws {
        let payer = try SolanaKeypair(seed: [UInt8](repeating: 1, count: 32))
        let me = try SolanaKeypair(seed: [UInt8](repeating: 2, count: 32))
        var tx = try SolanaWireTransaction(bytes: makeTransaction(signers: [payer.publicKey, me.publicKey], versioned: false))
        XCTAssertFalse(tx.isVersioned)
        try tx.sign(with: me)
        XCTAssertEqual(Array(tx.bytes[1..<65]), [UInt8](repeating: 0, count: 64), "payer slot untouched")
        XCTAssertTrue(SolanaKeypair.verify(signature: Array(tx.bytes[65..<129]), message: tx.message, publicKey: me.publicKey))
    }

    func testRefusesToSignForeignTransaction() throws {
        let other = try SolanaKeypair(seed: [UInt8](repeating: 1, count: 32))
        let me = try SolanaKeypair(seed: [UInt8](repeating: 2, count: 32))
        var tx = try SolanaWireTransaction(bytes: makeTransaction(signers: [other.publicKey], versioned: true))
        XCTAssertThrowsError(try tx.sign(with: me)) { XCTAssertEqual($0 as? TransactionError, .signerNotRequired) }
    }

    func testRejectsMalformedTransactions() {
        XCTAssertThrowsError(try SolanaWireTransaction(bytes: []))
        XCTAssertThrowsError(try SolanaWireTransaction(bytes: [1] + [UInt8](repeating: 0, count: 10)))
        XCTAssertThrowsError(try SolanaWireTransaction(base64: "%%%"))
    }

    func testCompactU16() throws {
        for v in [0, 1, 127, 128, 255, 16_383, 16_384, 65_535] {
            var cursor = 0
            XCTAssertEqual(try SolanaWireTransaction.readCompactU16(SolanaWireTransaction.encodeCompactU16(v), &cursor), v)
        }
    }

    func testLamports() {
        XCTAssertEqual(Lamports.from(sol: 0.1), 100_000_000)
        XCTAssertEqual(Lamports.from(sol: -1), 0)
        XCTAssertEqual(Lamports.toSOL(1_500_000_000), 1.5)
    }
}

final class LiveTradingClientTests: XCTestCase {
    static let quoteJSON = """
    {"inputMint":"So11111111111111111111111111111111111111112","inAmount":"100000000",
     "outputMint":"7GCihgDB8fe6KNjn2MYtkzZcRjQy3t9GHdC8uHYmW2hr","outAmount":"523000000",
     "otherAmountThreshold":"507310000","swapMode":"ExactIn","slippageBps":300,"priceImpactPct":"0.0123","routePlan":[]}
    """

    func testJupiterQuoteAndSwapRequests() async throws {
        let transport = MockTransport([Self.quoteJSON, #"{"swapTransaction":"AQID","lastValidBlockHeight":1}"#])
        let client = JupiterClient(baseURL: URL(string: "https://lite-api.jup.ag/swap/v1")!, apiKey: nil, transport: transport)
        let quote = try await client.quote(inputMint: DexScreenerClient.wrappedSOLMint,
                                           outputMint: "7GCihgDB8fe6KNjn2MYtkzZcRjQy3t9GHdC8uHYmW2hr",
                                           amount: 100_000_000, slippageBps: 300)
        XCTAssertEqual(quote.outAmount, 523_000_000)
        XCTAssertEqual(quote.otherAmountThreshold, 507_310_000)
        XCTAssertClose(quote.priceImpactPercent, 1.23)
        let url = try XCTUnwrap(transport.requests[0].url?.absoluteString)
        XCTAssertTrue(url.hasPrefix("https://lite-api.jup.ag/swap/v1/quote?"))
        XCTAssertTrue(url.contains("amount=100000000"))
        XCTAssertTrue(url.contains("slippageBps=300"))

        let tx = try await client.swapTransaction(for: quote, userPublicKey: "ME", maxPriorityFeeLamports: 1_000_000)
        XCTAssertEqual(tx, "AQID")
        let body = try XCTUnwrap(transport.jsonBody(1))
        XCTAssertEqual(body["userPublicKey"] as? String, "ME")
        XCTAssertEqual((body["quoteResponse"] as? [String: Any])?["outAmount"] as? String, "523000000")
    }

    func testRPCBalanceAndErrors() async throws {
        let transport = MockTransport([
            #"{"jsonrpc":"2.0","id":1,"result":{"context":{"slot":1},"value":2500000000}}"#,
            #"{"jsonrpc":"2.0","id":1,"error":{"code":-32002,"message":"Transaction simulation failed"}}"#,
            #"{"jsonrpc":"2.0","id":1,"result":{"context":{"slot":1},"value":[{"slot":5,"confirmations":null,"err":null,"confirmationStatus":"confirmed"}]}}"#,
            #"{"jsonrpc":"2.0","id":1,"result":{"context":{"slot":1},"value":[{"slot":5,"err":{"InstructionError":[2,{"Custom":6001}]},"confirmationStatus":"confirmed"}]}}"#,
            #"{"jsonrpc":"2.0","id":1,"result":{"context":{"slot":1},"value":[null]}}"#,
        ])
        let rpc = SolanaRPCClient(endpoint: URL(string: "https://rpc.example")!, transport: transport)
        let lamports = try await rpc.balanceLamports(of: "ME")
        XCTAssertEqual(lamports, 2_500_000_000)
        XCTAssertEqual(transport.jsonBody(0)?["method"] as? String, "getBalance")
        do {
            _ = try await rpc.sendTransaction(base64: "AQID")
            XCTFail("expected RPC error")
        } catch let e as RPCError {
            XCTAssertEqual(e.code, -32002)
        }
        let s1 = try await rpc.status(of: "sig")
        let s2 = try await rpc.status(of: "sig")
        let s3 = try await rpc.status(of: "sig")
        XCTAssertEqual(s1, .confirmed)
        guard case .failed = s2 else { return XCTFail("expected failure, got \(s2)") }
        XCTAssertEqual(s3, .pending)
    }

    func testTokenBalancesMergeBothTokenPrograms() async throws {
        let acc = { (mint: String, amount: String) in
            #"{"pubkey":"A","account":{"data":{"parsed":{"info":{"mint":"\#(mint)","owner":"ME","tokenAmount":{"amount":"\#(amount)","decimals":6,"uiAmount":1}}},"program":"spl-token"}}}"#
        }
        let transport = MockTransport([
            #"{"jsonrpc":"2.0","id":1,"result":{"context":{"slot":1},"value":["# + acc("MINT1", "1500000") + "," + acc("MINT0", "0") + "]}}",
            #"{"jsonrpc":"2.0","id":1,"result":{"context":{"slot":1},"value":["# + acc("MINT2", "42") + "]}}",
        ])
        let balances = try await SolanaRPCClient(endpoint: URL(string: "https://rpc.example")!, transport: transport).tokenBalances(owner: "ME")
        XCTAssertEqual(balances.map(\.mint), ["MINT1", "MINT2"])
        XCTAssertEqual(balances[0].uiAmount, 1.5)
    }
}

final class LiveTradeGuardTests: XCTestCase {
    var settings = LiveTradingSettings()
    let liveToken = Fixtures.token("REAL", source: .dexScreener, address: "7GCihgDB8fe6KNjn2MYtkzZcRjQy3t9GHdC8uHYmW2hr")

    override func setUp() {
        settings = LiveTradingSettings()
        settings.isEnabled = true
        settings.riskAcknowledged = true
        settings.maxTradeSOL = 0.2
        settings.maxDailySpendSOL = 0.5
    }

    private func check(_ token: Token? = nil, amount: Double = 0.1, wallet: Double = 1, spent: Double = 0,
                       byBot: Bool = false, hasWallet: Bool = true) -> LiveTradeRejection? {
        LiveTradeGuard.checkBuy(token: token ?? liveToken, amountSOL: amount, settings: settings, hasWallet: hasWallet,
                                walletSOL: wallet, spentTodaySOL: spent, byBot: byBot)
    }

    func testValidBuyPasses() { XCTAssertNil(check()) }

    func testLiveTradingOffByDefault() {
        settings = LiveTradingSettings()
        XCTAssertEqual(check(), .liveTradingDisabled)
        XCTAssertFalse(settings.allowBotLiveTrading)
    }

    func testRiskAcknowledgementRequired() {
        settings.riskAcknowledged = false
        XCTAssertEqual(check(), .riskNotAcknowledged)
    }

    func testSimulatedTokensCanNeverBeTradedLive() {
        XCTAssertEqual(check(Fixtures.token("FAKE")), .notLiveToken)
        XCTAssertEqual(check(Fixtures.token("FAKE", source: .dexScreener)), .invalidMint)
    }

    func testCaps() {
        XCTAssertEqual(check(amount: 0.25), .aboveTradeCap(cap: 0.2))
        XCTAssertEqual(check(amount: 0.2, spent: 0.4), .aboveDailyCap(remaining: 0.5 - 0.4))
        XCTAssertEqual(check(amount: 0), .amountNotPositive)
        XCTAssertEqual(check(amount: 0.1, wallet: 0.105), .insufficientBalance(available: 0.105, required: 0.11))
        XCTAssertEqual(check(hasWallet: false), .noWallet)
    }

    func testBotNeedsSeparatePermission() {
        XCTAssertEqual(check(byBot: true), .botNotAllowed)
        settings.allowBotLiveTrading = true
        XCTAssertNil(check(byBot: true))
    }

    func testPriceImpactLimit() throws {
        settings.maxPriceImpactPercent = 1
        let quote = try JupiterClient.parseQuote(Data(LiveTradingClientTests.quoteJSON.utf8))
        guard case .priceImpactTooHigh? = LiveTradeGuard.checkQuote(quote, settings: settings) else { return XCTFail() }
        settings.maxPriceImpactPercent = 2
        XCTAssertNil(LiveTradeGuard.checkQuote(quote, settings: settings))
    }
}

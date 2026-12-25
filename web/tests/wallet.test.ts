import { describe, expect, it } from 'vitest';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
import { mnemonicToSeedSync } from '@scure/bip39';
import { base58, base64 } from '@scure/base';
import {
  SolanaKeypair, deriveEd25519, importKeypair, isValidSolanaAddress, keypairFromPhrase, mnemonicWords, parsePrivateKey, validatePhrase,
} from '../src/wallet/keypair';
import { WireTransaction, encodeCompactU16, readCompactU16, solToLamports, lamportsToSol } from '../src/wallet/tx';
import { JupiterClient, parseQuote } from '../src/wallet/jupiter';
import { SolanaRPC } from '../src/wallet/rpc';
import { checkLiveBuy, checkQuote } from '../src/wallet/guard';
import { sealKeypair, openVault } from '../src/wallet/vault';
import { defaultSettings, type LiveSettings } from '../src/core/settings';
import { WSOL_MINT } from '../src/data/dexscreener';
import { token } from './fixtures';

const PHRASE = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';

describe('keys', () => {
  it('RFC 8032 test 1: public key and signature', () => {
    const kp = new SolanaKeypair(hexToBytes('9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60'));
    expect(bytesToHex(kp.publicKey)).toBe('d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a');
    expect(bytesToHex(kp.sign(new Uint8Array()))).toBe(
      'e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e065224901555fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b',
    );
  });

  it('parses base58 and JSON keys, rejects corrupted ones', () => {
    const kp = new SolanaKeypair(new Uint8Array(32).fill(7));
    const b58 = base58.encode(kp.secretKey);
    expect(parsePrivateKey(b58).address).toBe(kp.address);
    expect(parsePrivateKey(`  ${b58}\n`).address).toBe(kp.address);
    expect(parsePrivateKey(JSON.stringify([...kp.secretKey])).address).toBe(kp.address);
    expect(importKeypair(b58).address).toBe(kp.address);
    const tampered = kp.secretKey;
    tampered[40] ^= 1;
    expect(() => parsePrivateKey(base58.encode(tampered))).toThrow(/corrompue/);
    expect(() => parsePrivateKey(base58.encode(new Uint8Array([1, 2, 3])))).toThrow(/reçu 3/);
    expect(() => parsePrivateKey('not a key!!')).toThrow();
    expect(() => parsePrivateKey('[1,2,999]')).toThrow();
    expect(() => importKeypair('   ')).toThrow();
  });

  it('BIP-39 TREZOR vector', () => {
    expect(() => validatePhrase(mnemonicWords(PHRASE))).not.toThrow();
    expect(bytesToHex(mnemonicToSeedSync(PHRASE, 'TREZOR'))).toBe(
      'c55257c360c07c72029aebc1b53c05ed0362ada38ead3e3e9efa3708e53495531f09a6987599d18264c1e1c92f2cf141630c7a3c4ab7c81b2f001698e7463b04',
    );
  });

  it('phrase validation errors', () => {
    expect(() => validatePhrase(Array(12).fill('abandon'))).toThrow(/somme de contrôle/);
    expect(() => validatePhrase(Array(11).fill('abandon'))).toThrow(/reçu 11/);
    expect(() => validatePhrase([...Array(11).fill('abandon'), 'solanaa'])).toThrow(/solanaa/);
  });

  it('SLIP-0010 Ed25519 vector 1', () => {
    const seed = hexToBytes('000102030405060708090a0b0c0d0e0f');
    const m = deriveEd25519(seed, []);
    expect(bytesToHex(m.key)).toBe('2b4be7f19ee27bbf30c667b642d5f4aa69fd169872f8fc3059c08ebae2eb19e7');
    expect(bytesToHex(m.chainCode)).toBe('90046a93de5380a72b5e45010748567d5ea02bbf6522f979e05c0d8d8ca9fffb');
    expect(bytesToHex(new SolanaKeypair(m.key).publicKey)).toBe('a4b2856bfec510abab89753fac1ac0e1112364e7d250545963f135f2a33188ed');
    const c = deriveEd25519(seed, [0]);
    expect(bytesToHex(c.key)).toBe('68e0fe46dfb67e368c75379acec591dad19df3cde26e63b93a8e704f1dade7a3');
    expect(bytesToHex(c.chainCode)).toBe('8b59aa11380b624e81507a27fedda59fea6d0b779a778918a2fd3590e16e9c69');
  });

  it('phrase import is deterministic per account and case-insensitive', () => {
    const a0 = keypairFromPhrase(PHRASE);
    expect(importKeypair(PHRASE.toUpperCase()).address).toBe(a0.address);
    expect(keypairFromPhrase(PHRASE, '', 1).address).not.toBe(a0.address);
    expect(isValidSolanaAddress(a0.address)).toBe(true);
    expect(isValidSolanaAddress('SIMabc')).toBe(false);
    expect(isValidSolanaAddress(WSOL_MINT)).toBe(true);
  });
});

function makeTx(signers: Uint8Array[], versioned: boolean) {
  const b: number[] = [...encodeCompactU16(signers.length), ...new Array(64 * signers.length).fill(0)];
  if (versioned) b.push(0x80);
  b.push(signers.length, 0, 1, ...encodeCompactU16(signers.length + 1));
  for (const s of signers) b.push(...s);
  b.push(...new Array(32).fill(9), ...new Array(32).fill(5), 0);
  if (versioned) b.push(0);
  return Uint8Array.from(b);
}

describe('transactions', () => {
  const kp1 = new SolanaKeypair(new Uint8Array(32).fill(1));
  const kp2 = new SolanaKeypair(new Uint8Array(32).fill(2));

  it('signs a v0 transaction in the payer slot', () => {
    const tx = WireTransaction.fromBase64(base64.encode(makeTx([kp1.publicKey], true)));
    expect(tx.isVersioned).toBe(true);
    expect(tx.feePayer).toEqual(kp1.publicKey);
    tx.sign(kp1);
    const sig = tx.bytes.slice(1, 65);
    expect(SolanaKeypair.verify(sig, tx.message, kp1.publicKey)).toBe(true);
    expect(tx.message[0]).toBe(0x80);
    expect(tx.signature).toBe(base58.encode(sig));
  });

  it('signs the second slot of a legacy transaction', () => {
    const tx = new WireTransaction(makeTx([kp1.publicKey, kp2.publicKey], false));
    tx.sign(kp2);
    expect([...tx.bytes.slice(1, 65)].every((b) => b === 0)).toBe(true);
    expect(SolanaKeypair.verify(tx.bytes.slice(65, 129), tx.message, kp2.publicKey)).toBe(true);
  });

  it('refuses foreign and malformed transactions', () => {
    expect(() => new WireTransaction(makeTx([kp1.publicKey], true)).sign(kp2)).toThrow(/refusée/);
    expect(() => new WireTransaction(new Uint8Array())).toThrow();
    expect(() => new WireTransaction(Uint8Array.from([1, ...new Array(10).fill(0)]))).toThrow();
    expect(() => WireTransaction.fromBase64('%%%')).toThrow();
  });

  it('compact-u16 and lamports', () => {
    for (const v of [0, 1, 127, 128, 255, 16_383, 16_384, 65_535]) expect(readCompactU16(Uint8Array.from(encodeCompactU16(v)), { i: 0 })).toBe(v);
    expect(solToLamports(0.1)).toBe(100_000_000n);
    expect(solToLamports(-1)).toBe(0n);
    expect(lamportsToSol(1_500_000_000n)).toBe(1.5);
  });
});

const QUOTE = {
  inputMint: WSOL_MINT, inAmount: '100000000', outputMint: '7GCihgDB8fe6KNjn2MYtkzZcRjQy3t9GHdC8uHYmW2hr', outAmount: '523000000',
  otherAmountThreshold: '507310000', swapMode: 'ExactIn', slippageBps: 300, priceImpactPct: '0.0123', routePlan: [],
};

function mockFetch(responses: unknown[]) {
  const calls: { url: string; init?: RequestInit }[] = [];
  const f = async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    const body = responses.shift();
    return new Response(JSON.stringify(body), { status: 200 });
  };
  return { f, calls };
}

describe('clients', () => {
  it('Jupiter quote and swap requests', async () => {
    const { f, calls } = mockFetch([QUOTE, { swapTransaction: 'AQID' }]);
    const j = new JupiterClient('https://lite-api.jup.ag/swap/v1/', '', f);
    const q = await j.quote(WSOL_MINT, QUOTE.outputMint, 100_000_000n, 300);
    expect(q.outAmount).toBe(523_000_000n);
    expect(q.otherAmountThreshold).toBe(507_310_000n);
    expect(q.priceImpactPercent).toBeCloseTo(1.23);
    expect(calls[0].url.startsWith('https://lite-api.jup.ag/swap/v1/quote?')).toBe(true);
    expect(calls[0].url).toContain('amount=100000000');
    expect(await j.swapTransaction(q, 'ME', 1000)).toEqual({ base64: 'AQID', lastValidBlockHeight: undefined });
    const body = JSON.parse(String(calls[1].init!.body));
    expect(body.userPublicKey).toBe('ME');
    expect(body.quoteResponse.outAmount).toBe('523000000');
  });

  it('RPC balance, errors, statuses and token balances', async () => {
    const { f, calls } = mockFetch([
      { result: { value: 2_500_000_000 } },
      { error: { code: -32002, message: 'boom' } },
      { result: { value: [{ confirmationStatus: 'confirmed', err: null }] } },
      { result: { value: [{ confirmationStatus: 'processed', err: { InstructionError: [0, 'x'] } }] } },
      { result: { value: [null] } },
      { result: { value: [acc('MINT2', '5', 0), acc('MINT1', '1000000', 6)] } },
      { result: { value: [acc('MINT1', '500000', 6)] } },
    ]);
    const rpc = new SolanaRPC('https://rpc.example', f);
    expect(await rpc.balanceLamports('X')).toBe(2_500_000_000n);
    expect(JSON.parse(String(calls[0].init!.body)).method).toBe('getBalance');
    await expect(rpc.balanceLamports('X')).rejects.toThrow(/-32002/);
    expect((await rpc.status('s')).status).toBe('confirmed');
    expect((await rpc.status('s')).status).toBe('failed');
    expect((await rpc.status('s')).status).toBe('pending');
    const balances = await rpc.tokenBalances('X');
    expect(balances.map((b) => b.mint)).toEqual(['MINT1', 'MINT2']);
    expect(balances[0].amount).toBe(1_500_000n);
  });
});

function acc(mint: string, amount: string, decimals: number) {
  return { account: { data: { parsed: { info: { mint, tokenAmount: { amount, decimals } } } } } };
}

describe('live guard and vault', () => {
  const live: LiveSettings = { ...defaultSettings.live, isEnabled: true, riskAcknowledged: true, maxTradeSOL: 0.2, maxDailySpendSOL: 0.5 };
  const liveToken = token('L', { source: 'dexscreener', address: QUOTE.outputMint });
  const check = (o: Partial<Parameters<typeof checkLiveBuy>[0]> = {}) =>
    checkLiveBuy({ token: liveToken, amountSOL: 0.1, settings: live, hasWallet: true, walletSOL: 1, spentTodaySOL: 0, byBot: false, ...o });

  it('passes a valid buy and is off by default', () => {
    expect(check()).toBeUndefined();
    expect(check({ settings: defaultSettings.live })).toMatch(/désactivé/);
    expect(defaultSettings.live.allowBot).toBe(false);
    expect(check({ settings: { ...live, riskAcknowledged: false } })).toMatch(/avertissement/);
  });

  it('never trades simulated tokens or invalid mints', () => {
    expect(check({ token: token('FAKE') })).toMatch(/simulés/);
    expect(check({ token: token('FAKE', { source: 'dexscreener' }) })).toMatch(/mint/);
  });

  it('enforces caps, balance and bot permission', () => {
    expect(check({ amountSOL: 0.25 })).toMatch(/par trade/);
    expect(check({ amountSOL: 0.2, spentTodaySOL: 0.4 })).toMatch(/0\.100 SOL restants/);
    expect(check({ amountSOL: 0 })).toMatch(/supérieur à zéro/);
    expect(check({ walletSOL: 0.105 })).toMatch(/0\.1100 SOL/);
    expect(check({ hasWallet: false })).toMatch(/Importez/);
    expect(check({ byBot: true })).toMatch(/bot/);
    expect(check({ byBot: true, settings: { ...live, allowBot: true } })).toBeUndefined();
  });

  it('price impact limit', () => {
    const q = parseQuote(QUOTE);
    expect(checkQuote(q, live)).toBeUndefined();
    expect(checkQuote(q, { ...live, maxPriceImpactPercent: 1 })).toMatch(/Impact/);
  });

  it('vault encrypts with the password and rejects a wrong one', async () => {
    const kp = new SolanaKeypair(new Uint8Array(32).fill(3));
    const blob = await sealKeypair(kp, 'correct horse', 1000);
    expect(blob.ciphertext).not.toContain(base64.encode(kp.secretKey).slice(0, 20));
    expect(blob.address).toBe(kp.address);
    expect((await openVault(blob, 'correct horse')).address).toBe(kp.address);
    await expect(openVault(blob, 'wrong password')).rejects.toThrow(/incorrect/);
    await expect(sealKeypair(kp, 'short')).rejects.toThrow(/8 caractères/);
  });
});

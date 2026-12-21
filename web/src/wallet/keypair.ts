import { ed25519 } from '@noble/curves/ed25519.js';
import { hmac } from '@noble/hashes/hmac.js';
import { sha512 } from '@noble/hashes/sha2.js';
import { mnemonicToSeedSync, validateMnemonic } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english.js';
import { base58 } from '@scure/base';

export class WalletImportError extends Error {}

export function decodeBase58(s: string): Uint8Array | undefined {
  try {
    return base58.decode(s);
  } catch {
    return undefined;
  }
}

export const encodeBase58 = (b: Uint8Array) => base58.encode(b);

/** A Solana address is the base58 encoding of 32 bytes. */
export function isValidSolanaAddress(s: string) {
  const b = decodeBase58(s);
  return !!b && b.length === 32;
}

const equal = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((v, i) => v === b[i]);

/** Ed25519 keypair. The 32-byte seed is the secret; Solana "private keys" are seed ‖ public key (64 bytes). */
export class SolanaKeypair {
  readonly publicKey: Uint8Array;
  private readonly seed: Uint8Array;

  constructor(seed: Uint8Array) {
    if (seed.length !== 32) throw new WalletImportError(`Une clé Solana fait 64 octets (ou une seed de 32) ; reçu ${seed.length}.`);
    this.seed = Uint8Array.from(seed);
    this.publicKey = ed25519.getPublicKey(this.seed);
  }

  static fromSecretKey(bytes: Uint8Array) {
    if (bytes.length === 64) {
      const kp = new SolanaKeypair(bytes.slice(0, 32));
      if (!equal(kp.publicKey, bytes.slice(32))) throw new WalletImportError('La partie publique de la clé ne correspond pas : clé corrompue.');
      return kp;
    }
    if (bytes.length === 32) return new SolanaKeypair(bytes);
    throw new WalletImportError(`Une clé Solana fait 64 octets (ou une seed de 32) ; reçu ${bytes.length}.`);
  }

  get address() {
    return base58.encode(this.publicKey);
  }

  /** 64-byte secret key (seed ‖ public key), the format other wallets import. */
  get secretKey() {
    const out = new Uint8Array(64);
    out.set(this.seed);
    out.set(this.publicKey, 32);
    return out;
  }

  sign(message: Uint8Array) {
    return ed25519.sign(message, this.seed);
  }

  static verify(signature: Uint8Array, message: Uint8Array, publicKey: Uint8Array) {
    try {
      return ed25519.verify(signature, message, publicKey);
    } catch {
      return false;
    }
  }
}

/** Base58 string (Phantom, Solflare, Backpack) or JSON byte array (Solana CLI id.json). */
export function parsePrivateKey(input: string): SolanaKeypair {
  const text = input.trim();
  if (!text) throw new WalletImportError('Collez une clé privée ou une phrase de récupération.');
  if (text.startsWith('[')) {
    let nums: unknown;
    try {
      nums = JSON.parse(text);
    } catch {
      throw new WalletImportError("Format non reconnu : ni clé base58, ni tableau JSON, ni phrase de récupération.");
    }
    if (!Array.isArray(nums) || !nums.every((n) => Number.isInteger(n) && n >= 0 && n <= 255))
      throw new WalletImportError("Format non reconnu : ni clé base58, ni tableau JSON, ni phrase de récupération.");
    return SolanaKeypair.fromSecretKey(Uint8Array.from(nums as number[]));
  }
  const bytes = decodeBase58(text);
  if (!bytes) throw new WalletImportError("Format non reconnu : ni clé base58, ni tableau JSON, ni phrase de récupération.");
  return SolanaKeypair.fromSecretKey(bytes);
}

export const mnemonicWords = (phrase: string) => phrase.normalize('NFKD').toLowerCase().split(/\s+/).filter(Boolean);

export function validatePhrase(words: string[]) {
  if (![12, 15, 18, 21, 24].includes(words.length))
    throw new WalletImportError(`Une phrase de récupération a 12, 15, 18, 21 ou 24 mots ; reçu ${words.length}.`);
  const unknown = words.find((w) => !wordlist.includes(w));
  if (unknown) throw new WalletImportError(`« ${unknown} » n'est pas un mot BIP-39. Vérifiez l'orthographe.`);
  if (!validateMnemonic(words.join(' '), wordlist))
    throw new WalletImportError("La somme de contrôle est fausse : un mot est probablement mal écrit ou dans le mauvais ordre.");
}

/** SLIP-0010 Ed25519 derivation, every index hardened. */
export function deriveEd25519(seed: Uint8Array, path: number[]) {
  let I = hmac(sha512, new TextEncoder().encode('ed25519 seed'), seed);
  let key = I.slice(0, 32);
  let chain = I.slice(32);
  for (const index of path) {
    const h = (index | 0x80000000) >>> 0;
    const data = new Uint8Array(37);
    data.set(key, 1);
    data[33] = (h >>> 24) & 0xff;
    data[34] = (h >>> 16) & 0xff;
    data[35] = (h >>> 8) & 0xff;
    data[36] = h & 0xff;
    I = hmac(sha512, chain, data);
    key = I.slice(0, 32);
    chain = I.slice(32);
  }
  return { key, chainCode: chain };
}

/** Path used by Phantom / Solflare / Backpack for account n: m/44'/501'/n'/0'. */
export const solanaPath = (account: number) => [44, 501, account, 0];

export function keypairFromPhrase(phrase: string, passphrase = '', account = 0) {
  const words = mnemonicWords(phrase);
  validatePhrase(words);
  const seed = mnemonicToSeedSync(words.join(' '), passphrase);
  return new SolanaKeypair(deriveEd25519(seed, solanaPath(account)).key);
}

/** Recovery phrase or private key, whichever the input looks like. */
export function importKeypair(input: string, passphrase = '', account = 0) {
  const text = input.trim();
  if (!text) throw new WalletImportError('Collez une clé privée ou une phrase de récupération.');
  if (!text.startsWith('[') && mnemonicWords(text).length > 1) return keypairFromPhrase(text, passphrase, account);
  return parsePrivateKey(text);
}

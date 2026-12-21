import { base58, base64 } from '@scure/base';
import type { SolanaKeypair } from './keypair';

export class TransactionError extends Error {}

export function readCompactU16(bytes: Uint8Array, cursor: { i: number }) {
  let value = 0;
  let shift = 0;
  for (let n = 0; n < 3; n++) {
    if (cursor.i >= bytes.length) throw new TransactionError('Transaction tronquée.');
    const b = bytes[cursor.i++];
    value |= (b & 0x7f) << shift;
    if ((b & 0x80) === 0) return value;
    shift += 7;
  }
  throw new TransactionError('compact-u16 trop long.');
}

export function encodeCompactU16(value: number) {
  const out: number[] = [];
  let v = value;
  do {
    let b = v & 0x7f;
    v >>= 7;
    if (v > 0) b |= 0x80;
    out.push(b);
  } while (v > 0);
  return out;
}

const equal = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((v, i) => v === b[i]);

/**
 * Reads the wire format of a Solana transaction (legacy or v0) far enough to sign it.
 * Layout: compact-u16 signature count, 64-byte signatures, then the message:
 * [0x80 | version] for versioned messages, header (3 bytes), compact-u16 key count, 32-byte keys, …
 */
export class WireTransaction {
  readonly bytes: Uint8Array;
  readonly signatureCount: number;
  readonly signaturesOffset: number;
  readonly messageOffset: number;
  readonly isVersioned: boolean;
  readonly requiredSigners: Uint8Array[];

  constructor(bytes: Uint8Array) {
    this.bytes = Uint8Array.from(bytes);
    const c = { i: 0 };
    const count = readCompactU16(bytes, c);
    if (count < 1 || count > 16) throw new TransactionError(`Transaction invalide : ${count} signatures.`);
    this.signatureCount = count;
    this.signaturesOffset = c.i;
    c.i += count * 64;
    if (c.i >= bytes.length) throw new TransactionError('Transaction tronquée.');
    this.messageOffset = c.i;
    this.isVersioned = (bytes[c.i] & 0x80) !== 0;
    if (this.isVersioned) {
      const version = bytes[c.i] & 0x7f;
      if (version !== 0) throw new TransactionError(`Version de message non gérée : ${version}.`);
      c.i++;
    }
    if (c.i + 3 > bytes.length) throw new TransactionError('Transaction tronquée.');
    const numRequired = bytes[c.i];
    c.i += 3;
    if (numRequired !== count) throw new TransactionError(`L'en-tête attend ${numRequired} signatures, ${count} trouvées.`);
    const keyCount = readCompactU16(bytes, c);
    if (keyCount < numRequired || c.i + keyCount * 32 > bytes.length) throw new TransactionError('Transaction tronquée.');
    this.requiredSigners = [];
    for (let k = 0; k < numRequired; k++) this.requiredSigners.push(bytes.slice(c.i + k * 32, c.i + (k + 1) * 32));
  }

  static fromBase64(s: string) {
    let bytes: Uint8Array;
    try {
      bytes = base64.decode(s);
    } catch {
      throw new TransactionError("La transaction n'est pas du base64 valide.");
    }
    return new WireTransaction(bytes);
  }

  get feePayer() {
    return this.requiredSigners[0];
  }

  get message() {
    return this.bytes.slice(this.messageOffset);
  }

  toBase64() {
    return base64.encode(this.bytes);
  }

  /** First signature: the transaction id once submitted. */
  get signature() {
    return base58.encode(this.bytes.slice(this.signaturesOffset, this.signaturesOffset + 64));
  }

  /** Signs the message; the keypair must be one of the required signers. */
  sign(kp: SolanaKeypair) {
    const slot = this.requiredSigners.findIndex((k) => equal(k, kp.publicKey));
    if (slot < 0) throw new TransactionError("La transaction ne demande pas la signature de ce wallet : signature refusée.");
    this.bytes.set(kp.sign(this.message), this.signaturesOffset + slot * 64);
  }
}

export const LAMPORTS_PER_SOL = 1_000_000_000;
export const solToLamports = (sol: number) => (Number.isFinite(sol) && sol > 0 ? BigInt(Math.floor(sol * LAMPORTS_PER_SOL)) : 0n);
export const lamportsToSol = (l: bigint | number) => Number(l) / LAMPORTS_PER_SOL;

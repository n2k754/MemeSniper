import { base64 } from '@scure/base';
import { SolanaKeypair } from './keypair';

/**
 * The private key is stored only on this device, encrypted with the user's password:
 * PBKDF2-SHA256 (600 000 rounds) → AES-256-GCM. The password is never stored; without it
 * the stored blob is useless. The decrypted key lives in memory only while the session is unlocked.
 */
export interface VaultBlob {
  v: 1;
  address: string;
  iterations: number;
  salt: string;
  iv: string;
  ciphertext: string;
}

export const PBKDF2_ITERATIONS = 600_000;
export const MIN_PASSWORD_LENGTH = 8;

export class VaultError extends Error {}

async function deriveKey(password: string, salt: Uint8Array, iterations: number) {
  const material = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt: salt as BufferSource, iterations },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

export async function sealKeypair(kp: SolanaKeypair, password: string, iterations = PBKDF2_ITERATIONS): Promise<VaultBlob> {
  if (password.length < MIN_PASSWORD_LENGTH) throw new VaultError(`Le mot de passe doit faire au moins ${MIN_PASSWORD_LENGTH} caractères.`);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveKey(password, salt, iterations);
  const secret = kp.secretKey;
  const ct = new Uint8Array(
    await crypto.subtle.encrypt({ name: 'AES-GCM', iv: iv as BufferSource, additionalData: new TextEncoder().encode(kp.address) }, key, secret as BufferSource),
  );
  secret.fill(0);
  return { v: 1, address: kp.address, iterations, salt: base64.encode(salt), iv: base64.encode(iv), ciphertext: base64.encode(ct) };
}

export async function openVault(blob: VaultBlob, password: string): Promise<SolanaKeypair> {
  const key = await deriveKey(password, base64.decode(blob.salt), blob.iterations);
  let plain: Uint8Array;
  try {
    plain = new Uint8Array(
      await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: base64.decode(blob.iv) as BufferSource, additionalData: new TextEncoder().encode(blob.address) },
        key,
        base64.decode(blob.ciphertext) as BufferSource,
      ),
    );
  } catch {
    throw new VaultError('Mot de passe incorrect.');
  }
  const kp = SolanaKeypair.fromSecretKey(plain);
  plain.fill(0);
  if (kp.address !== blob.address) throw new VaultError('Le wallet déchiffré ne correspond pas à l’adresse enregistrée.');
  return kp;
}

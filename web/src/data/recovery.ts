import { clock } from '../wallet/http';
import type { SolanaRPC } from '../wallet/rpc';
import type { Gap, SolanaStream } from './stream';

export interface Recovery {
  recovered: number;
  /** Transactions known to exist but not read: over the limit, or refused by the RPC. */
  missed: number;
}

const ASK = 1_000;
const TRIES = 3;

/**
 * Reads again what one address missed during a cut, oldest first. At most `max` transactions are read, the most
 * recent ones: an old launch no longer matters. The others are counted, never hidden.
 */
export async function recover(rpc: SolanaRPC, stream: Pick<SolanaStream, 'has' | 'inject'>, address: string, gap: Gap, max: number, slot: () => Promise<void>): Promise<Recovery> {
  await slot();
  const list = (await rpc.signatures(address, gap.until, ASK)).filter(
    // Without a known last transaction, the time tells what is new. Two seconds of margin: block times are rounded.
    (s) => !s.err && !stream.has(s.signature) && (gap.until !== undefined || (s.blockTime ?? 0) * 1000 >= gap.since - 2_000),
  );
  const out: Recovery = { recovered: 0, missed: Math.max(0, list.length - max) };
  await Promise.all(list.slice(0, max).reverse().map(async (s) => {
    for (let tries = 1; ; tries++) {
      await slot();
      // Refused for now, or listed but not readable yet: both pass with a little time.
      const logs = await rpc.logs(s.signature).catch(() => undefined);
      if (logs) {
        if (stream.inject(s.signature, logs)) out.recovered++;
        return;
      }
      if (tries === TRIES) {
        out.missed++;
        return;
      }
      await clock.sleep(1_500 * tries);
    }
  }));
  return out;
}

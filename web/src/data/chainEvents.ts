import { base58, base64 } from '@scure/base';
import { WSOL_MINT } from './dexscreener';

/**
 * Reads the events Pump.fun and PumpSwap write in their transaction logs. Layouts come from the official
 * descriptions in github.com/pump-fun/pump-public-docs (idl/pump.json, idl/pump_amm.json).
 */
export const PUMP_PROGRAM = '6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P';
export const PUMP_AMM_PROGRAM = 'pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA';
/** Present in every token creation and nothing else: listening to it costs 500 times less than the whole program. */
export const PUMP_MINT_AUTHORITY = 'TSLvdd1pWpHVjahSpsvCXUbgwsL3JAcvokwaKt1eokM';
/** Present in every migration from the launch curve to a real pool. */
export const PUMP_MIGRATION_AUTHORITY = '39azUYFWPz3VHgKCf3VChUwbpURdCHRxjWVowf5jUJjg';

export type ChainEvent =
  | { kind: 'create'; mint: string; name: string; symbol: string; creator: string; curve: string; at: number }
  | { kind: 'pool'; mint: string; pool: string; creator: string; solLiquidity: number; at: number }
  | { kind: 'trade'; side: 'buy' | 'sell'; wallet: string; sol: number; tokens: bigint; at: number;
      /** On the launch curve the event names the token; in a pool it names the pool. */
      mint?: string; pool?: string; creator: string; reserveSOL: number;
      /** Pools only: lamports per token unit once this trade is done. */
      priceAfter?: number }
  | { kind: 'withdraw'; pool: string; wallet: string; poolPercent: number; at: number };

class Reader {
  private i = 8;
  private view: DataView;
  constructor(private b: Uint8Array) {
    this.view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  }
  u64() {
    const v = this.view.getBigUint64(this.i, true);
    this.i += 8;
    return v;
  }
  skip(n: number) {
    this.i += n;
    return this;
  }
  key() {
    if (this.i + 32 > this.b.length) throw new RangeError('short');
    const k = base58.encode(this.b.slice(this.i, this.i + 32));
    this.i += 32;
    return k;
  }
  bool() {
    return this.view.getUint8(this.i++) !== 0;
  }
  text() {
    const n = this.view.getUint32(this.i, true);
    this.i += 4;
    if (n > 1_000 || this.i + n > this.b.length) throw new RangeError('short');
    const s = new TextDecoder().decode(this.b.slice(this.i, this.i + n));
    this.i += n;
    // Names are chosen by strangers: no control or direction-changing characters.
    return s.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, '').trim().slice(0, 60);
  }
}

const sol = (l: bigint) => Number(l) / 1e9;
const id = (bytes: number[]) => bytes.join(',');

type Decode = (r: Reader) => ChainEvent | undefined;

const pumpEvents: Record<string, Decode> = {
  [id([27, 114, 169, 77, 222, 235, 99, 118])]: (r) => {
    const name = r.text();
    const symbol = r.text();
    r.text();
    const mint = r.key();
    const curve = r.key();
    r.key();
    return { kind: 'create', name, symbol, mint, curve, creator: r.key(), at: Number(r.u64()) * 1000 };
  },
  [id([189, 219, 127, 211, 78, 230, 97, 238])]: (r) => {
    const mint = r.key();
    const lamports = r.u64();
    const tokens = r.u64();
    const buy = r.bool();
    const wallet = r.key();
    const at = Number(r.u64()) * 1000;
    r.skip(16);
    const reserveSOL = sol(r.u64());
    const creator = r.skip(8 + 32 + 16).key();
    return { kind: 'trade', side: buy ? 'buy' : 'sell', mint, wallet, sol: sol(lamports), tokens, at, creator, reserveSOL };
  },
};

const ammTrade = (side: 'buy' | 'sell'): Decode => (r) => {
  const at = Number(r.u64()) * 1000;
  const tokens = r.u64();
  const reserve = Number(r.skip(8 * 3).u64());
  const reserveSOL = sol(r.u64());
  const lamports = r.u64();
  const pool = r.skip(8 * 6).key();
  const wallet = r.key();
  const creator = r.skip(32 * 4).key();
  // Newer pools count SOL that is not in them ("virtual"), so the two reserves alone give a wrong price. The trade
  // itself does not: what it paid per token gives the full SOL side, hence the price it leaves behind.
  const n = Number(tokens);
  const left = side === 'buy' ? reserve - n : reserve + n;
  const paid = Number(lamports) / n;
  const after = paid + ((side === 'buy' ? 1 : -1) * Number(lamports)) / left;
  // A few units give a price that is mostly rounding.
  const priceAfter = n > 0 && left > 0 && lamports >= 100_000n && after > 0 ? after : undefined;
  return { kind: 'trade', side, pool, wallet, sol: sol(lamports), tokens, at, creator, reserveSOL, priceAfter };
};

const ammEvents: Record<string, Decode> = {
  [id([103, 244, 82, 31, 44, 245, 119, 119])]: ammTrade('buy'),
  [id([62, 47, 55, 10, 165, 3, 220, 42])]: ammTrade('sell'),
  [id([177, 49, 12, 210, 160, 118, 167, 116])]: (r) => {
    const at = Number(r.u64()) * 1000;
    const creator = r.skip(2).key();
    const mint = r.key();
    if (r.key() !== WSOL_MINT) return undefined; // not a SOL pool
    const quote = r.skip(2 + 8).u64();
    const pool = r.skip(8 * 5 + 1).key();
    return { kind: 'pool', mint, pool, creator, solLiquidity: sol(quote), at };
  },
  [id([22, 9, 133, 26, 160, 44, 71, 192])]: (r) => {
    const at = Number(r.u64()) * 1000;
    const quoteReserve = sol(r.skip(8 * 6).u64());
    const out = sol(r.skip(8).u64());
    const pool = r.skip(8).key();
    return { kind: 'withdraw', pool, wallet: r.key(), poolPercent: quoteReserve > 0 ? Math.min(100, (out / quoteReserve) * 100) : 0, at };
  },
};

/**
 * Events of one transaction. Any program can print a line that looks like an event, so the call stack in the
 * logs is followed and only lines really written by Pump.fun or PumpSwap are read.
 */
export function readEvents(logs: string[]): ChainEvent[] {
  const stack: string[] = [];
  const out: ChainEvent[] = [];
  for (const line of logs) {
    const call = /^Program (\w{32,44}) (invoke|success|failed)/.exec(line);
    if (call) {
      if (call[2] === 'invoke') stack.push(call[1]);
      else stack.pop();
      continue;
    }
    if (!line.startsWith('Program data: ')) continue;
    const program = stack[stack.length - 1];
    const table = program === PUMP_PROGRAM ? pumpEvents : program === PUMP_AMM_PROGRAM ? ammEvents : undefined;
    if (!table) continue;
    try {
      const bytes = base64.decode(line.slice(14).trim());
      const event = table[id([...bytes.slice(0, 8)])]?.(new Reader(bytes));
      if (event) out.push(event);
    } catch {
      /* truncated log line: skip it */
    }
  }
  return out;
}

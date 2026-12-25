import { useMemo, useState } from 'react';
import type { LiveOrderPreview } from '../../app/live';
import { useStore } from '../../app/store';
import { fmtAge, fmtCompact, fmtPrice, fmtSol, fmtUsdCompact } from '../../core/format';
import { assessGem } from '../../core/gem';
import { bandColor, bandTitle, type Severity } from '../../core/security';
import type { Position, Token, TradingMode } from '../../core/types';
import { entryPrice, unrealizedPNL, unrealizedPNLPercent } from '../../core/types';
import { PriceChart, chartRanges, type ChartRange, type TradeMarker } from '../components/charts';
import { IconExternal } from '../components/icons';
import { PositionRow } from '../components/rows';
import { Empty, ModeTag, Pct, Pnl, Segmented, Sheet, SourceTag, Stat, TokenAvatar } from '../components/ui';
import { LiveConfirmSheet } from './WalletSheets';

export function TokenDetail({ address, onClose }: { address: string; onClose: () => void }) {
  const s = useStore();
  const now = Date.now();
  const token = s.market.token(address);
  const paperPos = s.paper.state.ledger.openPosition(address);
  const livePos = s.live.ledger.openPosition(address);
  const ref = token ?? paperPos?.token ?? livePos?.token ?? [...s.paper.state.ledger.trades, ...s.live.ledger.trades].find((t) => t.token.address === address)?.token ?? s.detections.get(address);
  const [range, setRange] = useState<ChartRange>('15m');
  const history = s.market.history(address);
  const trades = useMemo(
    () => [...s.paper.state.ledger.trades, ...s.live.ledger.trades].filter((t) => t.token.address === address),
    [s.version, address], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const markers: TradeMarker[] = trades.map((t) => ({ t: t.timestamp, priceSOL: t.fillPriceSOL, side: t.side }));

  if (!ref) return <Sheet title="Token" onClose={onClose}><Empty title="Token introuvable" /></Sheet>;

  return (
    <Sheet full onClose={onClose} title={<span className="row"><TokenAvatar token={{ ...ref, imageUrl: token?.imageUrl }} size={30} /> <span className="ellipsis">{ref.symbol}</span></span>}
      right={token && <SourceTag source={token.source} />}>
      {!token ? (
        <div className="banner amber">{s.detections.get(address)?.reason ? `Non acheté : ${s.detections.get(address)!.reason}. ` : ''}Ce token n'est pas dans le flux de données {s.market.source === 'simulated' ? 'simulé' : 'live'} : pas de prix en direct.</div>
      ) : (
        <>
          <div>
            <div className="muted small ellipsis">{token.name}</div>
            <div className="row" style={{ alignItems: 'baseline', gap: 10 }}>
              <span className="num bold" style={{ fontSize: 28 }}>{fmtPrice(token.priceSOL)}</span>
              <span className="muted small">SOL · ${fmtPrice(token.priceUSD)}</span>
            </div>
            <div className="row small num" style={{ gap: 12 }}>
              <span>5m <Pct value={token.priceChange5m} /></span>
              <span>1h <Pct value={token.priceChange1h} /></span>
              <span>24h <Pct value={token.priceChange24h} /></span>
            </div>
          </div>
          <div className="card" style={{ padding: '8px 10px' }}>
            <PriceChart history={history} range={range} markers={markers} />
            <Segmented value={range} onChange={setRange} options={chartRanges.map((r) => ({ value: r.value, label: r.label }))} />
          </div>
          <TradePanel token={token} paperPos={paperPos} livePos={livePos} />
          <div className="grid3">
            <Stat label="Market cap" value={fmtUsdCompact(token.marketCapUSD)} />
            <Stat label="Liquidité" value={fmtUsdCompact(token.liquidityUSD)} />
            <Stat label="Âge" value={fmtAge(now - token.createdAt)} />
            <Stat label="Volume 24h" value={fmtUsdCompact(token.volume24hUSD)} />
            <Stat label="Volume 5m" value={fmtUsdCompact(token.volume5mUSD)} />
            <Stat label="Txns 5m" value={<><span className="up">{token.txns5m.buys}</span>/<span className="down">{token.txns5m.sells}</span></>} />
          </div>
          <SecurityCard token={token} />
          <GemCard token={token} now={now} />
        </>
      )}
      {[livePos, paperPos].filter(Boolean).map((p) => (
        <div key={p!.id} className="card tight"><PositionRow p={p!} price={s.priceOf(p!)} now={now} /></div>
      ))}
      <div className="card">
        <div className="micro">Adresse</div>
        <div className="addr" style={{ marginTop: 4 }}>{ref.address}</div>
        {token?.source === 'dexscreener' && (
          <div className="row" style={{ marginTop: 8, gap: 14 }}>
            <a className="link row" style={{ gap: 4 }} href={`https://dexscreener.com/solana/${token.pairAddress ?? token.address}`} target="_blank" rel="noreferrer">DexScreener <IconExternal /></a>
            <a className="link row" style={{ gap: 4 }} href={`https://solscan.io/token/${token.address}`} target="_blank" rel="noreferrer">Solscan <IconExternal /></a>
          </div>
        )}
        {token?.source === 'simulated' && <div className="tiny muted" style={{ marginTop: 6 }}>Token fictif généré par le simulateur : il n'existe pas sur la blockchain.</div>}
      </div>
    </Sheet>
  );
}

const severityLabel: Record<Severity, [string, string]> = {
  critical: ['CRITIQUE', 'red'], bad: ['MAUVAIS', 'red'], warn: ['ATTENTION', 'amber'], unknown: ['INCONNU', 'gray'], ok: ['RIEN VU', 'green'],
};

function SecurityCard({ token }: { token: Token }) {
  const s = useStore();
  const { risk, opportunity, reject } = s.verdict(token);
  const f = token.security;
  return (
    <>
      <div className="card tight">
        <div style={{ padding: '12px var(--pad)' }}>
          <div className="row between"><span className="micro">Risque de rug pull</span><span className={`tag ${bandColor[risk.band]}`}>{bandTitle[risk.band]}</span></div>
          <div className="row" style={{ alignItems: 'baseline', marginTop: 6 }}><span className="num bold" style={{ fontSize: 26 }}>{risk.score}</span><span className="muted small">/100</span></div>
          <div className="meter"><i className={bandColor[risk.band]} style={{ width: `${risk.score}%` }} /></div>
          <div className="tiny muted" style={{ marginTop: 8 }}>
            {token.source === 'simulated' ? 'Données de sécurité inventées par le simulateur.' : f ? `Sources : ${f.sources.map((x) => ({ jupiter: 'Jupiter', rugcheck: 'RugCheck', rpc: 'blockchain', simulator: 'simulateur' })[x]).join(', ') || 'blockchain'}.` : 'Analyse en cours.'}
            {' '}Un score bas veut dire que peu de signes ont été détectés, jamais que le token est sûr.
          </div>
          <div className={`banner ${reject ? 'red' : 'green'}`} style={{ marginTop: 10 }}>{reject ? `Le bot n'achète pas : ${reject}.` : 'Passe les seuils de sécurité du bot.'}</div>
        </div>
        <div className="list" style={{ borderTop: '1px solid var(--border)' }}>
          {risk.findings.map((r) => (
            <div key={r.title} className="risk-row">
              <div className="grow"><div className="small">{r.title}</div><div className="tiny muted">{r.detail}</div></div>
              {r.points > 0 && <span className="tiny muted num">+{r.points}</span>}
              <span className={`tag ${severityLabel[r.severity][1]}`}>{severityLabel[r.severity][0]}</span>
            </div>
          ))}
        </div>
      </div>
      <div className="card">
        <div className="row between"><span className="micro">Score d'opportunité</span><span className="num bold">{opportunity.score}/100</span></div>
        {opportunity.parts.map((p) => (
          <div key={p.title} className="part"><span>{p.title}</span><div className="meter"><i className={p.points < 0 ? 'red' : 'blue'} style={{ width: `${p.max ? (p.points / p.max) * 100 : Math.min(100, -p.points * 2)}%` }} /></div><b className="num">{p.points}</b></div>
        ))}
        <div className="tiny muted" style={{ marginTop: 8 }}>Sert à comparer les tokens entre eux. Ce n'est pas une prédiction de prix.</div>
      </div>
    </>
  );
}

function GemCard({ token, now }: { token: Token; now: number }) {
  const c = useStore().settings.strategy;
  const g = assessGem(token, now);
  const isGem = !g.veto && g.score >= c.gemMinScore;
  return (
    <div className="card">
      <div className="row between">
        <span className="micro">Potentiel gem</span>
        <span className={`tag ${isGem ? 'purple' : 'gray'}`}>{g.score}/100</span>
      </div>
      <div className="tiny muted" style={{ marginTop: 6 }}>
        {g.veto ? `Exclu : ${g.veto}.` : g.reasons.length ? `${g.reasons.join(' · ')}.` : 'Aucun signal fort.'} Indice calculé sur l'activité du moment, pas une prédiction.
      </div>
    </div>
  );
}

const paperAmounts = [0.1, 0.25, 0.5, 1];

function TradePanel({ token, paperPos, livePos }: { token: Token; paperPos?: Position; livePos?: Position }) {
  const s = useStore();
  const liveAllowed = token.source === 'dexscreener' && s.settings.live.isEnabled && s.live.hasWallet;
  const [mode, setMode] = useState<TradingMode>('paper');
  const effective: TradingMode = liveAllowed ? mode : 'paper';
  const caps = s.settings.live;
  const amounts = effective === 'live' ? [0.01, 0.025, 0.05, caps.maxTradeSOL].filter((v, i, a) => v <= caps.maxTradeSOL && a.indexOf(v) === i) : paperAmounts;
  const [amount, setAmount] = useState('0.25');
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<LiveOrderPreview>();
  const pos = effective === 'live' ? livePos : paperPos;
  const value = Number(amount.replace(',', '.'));
  const quote = useMemo(() => {
    if (effective !== 'paper' || !(value > 0)) return undefined;
    try {
      return s.paper.quoteBuy(value, token.priceSOL);
    } catch {
      return undefined;
    }
  }, [effective, value, token.priceSOL, s.paper]);

  const buy = async () => {
    setError(undefined);
    if (effective === 'paper') {
      try {
        s.paperBuy(token, value);
      } catch (e) {
        setError((e as Error).message);
      }
      return;
    }
    setBusy(true);
    try {
      setPreview(await s.live.prepareBuy(token, value, false, s.settings.security.maxRoundTripLossPercent));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const sell = async (fraction: number) => {
    if (!pos) return;
    setError(undefined);
    if (effective === 'paper') {
      try {
        s.paperSell(pos, fraction);
      } catch (e) {
        setError((e as Error).message);
      }
      return;
    }
    setBusy(true);
    try {
      setPreview(await s.live.prepareSell(pos, fraction, token.priceSOL, false));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={`card ${effective === 'live' ? 'live' : ''}`}>
      <div className="row between">
        <span className="micro">Trader</span>
        {liveAllowed ? (
          <div style={{ width: 170 }}>
            <Segmented value={mode} onChange={(m) => { setMode(m); setAmount(m === 'live' ? String(Math.min(0.05, caps.maxTradeSOL)) : '0.25'); }}
              options={[{ value: 'paper', label: 'PAPER', color: 'green' }, { value: 'live', label: 'RÉEL', color: 'red' }]} />
          </div>
        ) : <ModeTag mode="paper" />}
      </div>
      {effective === 'live' && <div className="tiny down" style={{ marginTop: 6 }}>SOL réels · plafond {fmtSol(caps.maxTradeSOL)} SOL par trade · {fmtSol(Math.max(0, caps.maxDailySpendSOL - s.live.spentToday()))} SOL restants aujourd'hui</div>}
      {effective === 'paper' && token.source === 'simulated' && <div className="tiny muted" style={{ marginTop: 6 }}>Simulation : solde virtuel de {fmtSol(s.paper.state.cashSOL)} SOL.</div>}
      {effective === 'paper' && token.source === 'dexscreener' && !liveAllowed && <div className="tiny muted" style={{ marginTop: 6 }}>Paper trading sur prix réels. Le trading réel s'active dans Réglages › Wallet.</div>}

      <div className="row" style={{ marginTop: 10 }}>
        <input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} aria-label="Montant en SOL" style={{ flex: 1 }} />
        <span className="muted small">SOL</span>
      </div>
      <div className="amounts" style={{ marginTop: 8 }}>
        {amounts.map((a) => <button key={a} className={value === a ? 'on' : ''} onClick={() => setAmount(String(a))}>{a}</button>)}
      </div>
      {quote && (
        <div className="tiny muted num" style={{ marginTop: 8 }}>
          ≈ {fmtCompact(quote.quantity)} {token.symbol} @ {fmtPrice(quote.fillPriceSOL)} (slippage {s.settings.execution.slippagePercent} %) · frais {fmtSol(quote.feeSOL, 4)} SOL · total {fmtSol(quote.netSOL, 4)} SOL
        </div>
      )}
      <button className={`btn block ${effective === 'live' ? 'red' : 'green'}`} style={{ marginTop: 10, height: 48 }} disabled={busy || !(value > 0)} onClick={buy}>
        {busy ? <span className="spinner" /> : null} {effective === 'live' ? `Obtenir une quote · acheter ${token.symbol}` : `Acheter ${token.symbol}`}
      </button>
      {pos && (
        <>
          <div className="divider" style={{ margin: '12px 0' }} />
          <div className="row between small">
            <span className="muted">Position {effective === 'live' ? 'réelle' : 'paper'} · {fmtCompact(pos.quantity)} tokens · entrée {fmtPrice(entryPrice(pos))}</span>
          </div>
          <div className="row between" style={{ marginTop: 4 }}>
            <Pnl value={unrealizedPNL(pos, token.priceSOL)} className="bold" />
            <Pct value={unrealizedPNLPercent(pos, token.priceSOL)} />
          </div>
          <div className="grid3" style={{ marginTop: 8 }}>
            {[0.25, 0.5, 1].map((f) => <button key={f} className="btn ghost-red" disabled={busy} onClick={() => sell(f)}>{f === 1 ? 'TOUT' : `${f * 100} %`}</button>)}
          </div>
        </>
      )}
      {error && <div className="err" style={{ marginTop: 8 }}>{error}</div>}
      {preview && <LiveConfirmSheet preview={preview} onClose={() => setPreview(undefined)} />}
    </div>
  );
}

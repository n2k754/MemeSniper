import { useStore } from '../../app/store';
import { fmtAge, fmtCompact, fmtTime, fmtUsdCompact } from '../../core/format';
import { bandColor, bandTitle, riskBand } from '../../core/security';
import type { Token } from '../../core/types';
import { buyRatio, txnTotal } from '../../core/types';
import { viaTitle, type Detection } from '../../data/detections';
import { Empty, Pct, TokenAvatar } from './ui';

export const RiskScore = ({ score }: { score?: number }) =>
  score === undefined ? <span className="score gray">—</span> : <span className={`score ${bandColor[riskBand(score)]}`} title={bandTitle[riskBand(score)]}>{score}</span>;

export const OppScore = ({ score }: { score?: number }) =>
  score === undefined ? <span className="score gray">—</span> : <span className={`score ${score >= 60 ? 'green' : score >= 40 ? 'amber' : 'gray'}`}>{score}</span>;

/** Live table of the followed tokens, with what the bot thinks of each one. */
export function Terminal({ tokens, held, now }: { tokens: Token[]; held: Set<string>; now: number }) {
  const s = useStore();
  if (!tokens.length) return <div className="card tight"><Empty title={s.market.lastError ? 'Données indisponibles' : 'Chargement des tokens…'} sub={s.market.lastError} /></div>;
  return (
    <div className="card tight term">
      <div className="term-row term-head">
        <span>Token</span><span>Âge</span><span>Liquidité</span><span>Mcap</span><span>Vol 5m</span><span>Achats</span><span>Top 10</span><span>5m</span><span>Risque</span><span>Score</span><span>Décision du bot</span>
      </div>
      {tokens.map((t) => {
        const v = s.verdict(t);
        const d = s.detections.get(t.address);
        const ratio = Math.round(buyRatio(t.txns5m) * 100);
        const status = held.has(t.address) ? 'held' : d?.status ?? 'watching';
        return (
          <button key={t.address} className={`term-row ${status}`} onClick={() => s.openToken(t.address)}>
            <span className="term-token">
              <TokenAvatar token={t} size={30} />
              <span className="ellipsis"><b>{t.symbol}</b><small>{fmtAge(now - t.createdAt)} · L {fmtUsdCompact(t.liquidityUSD)} · V5 {fmtUsdCompact(t.volume5mUSD)}</small></span>
            </span>
            <span className="num">{fmtAge(now - t.createdAt)}</span>
            <span className="num">{fmtUsdCompact(t.liquidityUSD)}</span>
            <span className="num">{fmtUsdCompact(t.marketCapUSD)}</span>
            <span className="num">{fmtUsdCompact(t.volume5mUSD)}</span>
            <span className="num" title={`${t.txns5m.buys} achats, ${t.txns5m.sells} ventes en 5 min`}>
              {txnTotal(t.txns5m) ? <>{ratio} %<i className="ratio"><i style={{ width: `${ratio}%` }} /></i></> : '—'}
            </span>
            <span className="num">{t.security?.topHoldersPercent === undefined ? '—' : `${Math.round(t.security.topHoldersPercent)} %`}</span>
            <span><Pct value={t.priceChange5m} /></span>
            <span><RiskScore score={v.risk.score} /></span>
            <span><OppScore score={v.opportunity.score} /></span>
            <span className="term-why ellipsis">
              {status === 'held' ? 'en portefeuille' : status === 'candidate' ? 'candidat' : d?.reason ?? 'en observation'}
            </span>
          </button>
        );
      })}
    </div>
  );
}

/** Every detected token, most recent first, with the reason it was refused. */
export function DetectionList({ list, now }: { list: Detection[]; now: number }) {
  const s = useStore();
  if (!list.length) return <div className="card tight"><Empty title="Rien ici pour l'instant" /></div>;
  return (
    <div className="card tight list">
      {list.map((d) => (
        <button key={d.address} className="detect" onClick={() => s.openToken(d.address)}>
          <time>{fmtTime(d.detectedAt)}</time>
          <span className="grow">
            <span className="row" style={{ gap: 6 }}><b className="ellipsis">{d.symbol}</b><small className="dim">{viaTitle[d.via]}{d.launchpad ? ` · ${d.launchpad}` : ''}</small></span>
            <span className={`tiny ellipsis ${d.status === 'rejected' ? 'down' : d.status === 'candidate' || d.status === 'bought' ? 'up' : 'muted'}`} style={{ display: 'block' }}>
              {d.status === 'bought' ? 'acheté' : d.status === 'candidate' ? 'candidat' : d.reason ?? 'en observation'}
            </span>
          </span>
          <span className="right tiny muted num">
            {fmtAge(now - d.createdAt)}<br />{d.liquidityUSD === undefined ? '—' : `L ${fmtUsdCompact(d.liquidityUSD)}`}
          </span>
          <RiskScore score={d.risk} />
        </button>
      ))}
    </div>
  );
}

/** Which sources answer right now, and what they produced. */
export function FeedStatus({ now }: { now: number }) {
  const s = useStore();
  const real = s.market.source === 'dexscreener';
  const all = s.detections.all;
  const candidates = [...s.market.tokens].filter((t) => s.detections.get(t.address)?.status === 'candidate').length;
  const h = s.security.health;
  const feeds: [string, 'on' | 'off' | 'bad' | 'wait', string][] = real
    ? [
        ['DexScreener', s.market.lastError ? 'bad' : s.market.lastUpdate ? 'on' : 'wait', s.market.lastError ?? 'Prix, volumes, liquidité'],
        ['Jupiter', h.jupiter.ok === false ? 'bad' : h.jupiter.ok ? 'on' : 'wait', h.jupiter.ok === false ? h.jupiter.error! : 'Nouveaux tokens, porteurs, développeur'],
        ['RugCheck', h.rugcheck.ok === false ? 'bad' : h.rugcheck.ok ? 'on' : 'wait', h.rugcheck.ok === false ? h.rugcheck.error! : 'Liquidité verrouillée, règles du token, wallets liés'],
        ['Blockchain', s.stream.state === 'live' ? 'on' : s.stream.state === 'off' ? 'off' : 'bad', s.stream.state === 'off' ? 'Ajoutez votre RPC dans Réglages › Connexion Solana' : s.stream.lastError ?? 'Lancements et retraits de liquidité en direct'],
      ]
    : [];
  return (
    <>
      {real && <div className="feeds">{feeds.map(([name, state, hint]) => <span key={name} className={state} title={hint}>{name}</span>)}</div>}
      <div className="grid3">
        <div className="stat"><div className="micro">Détectés</div><div className="v num">{fmtCompact(all.length)}</div><div className="s">{all.filter((d) => now - d.detectedAt < 3_600_000).length} depuis 1 h</div></div>
        <div className="stat"><div className="micro">Candidats</div><div className="v num up">{candidates}</div><div className="s">maintenant</div></div>
        <div className="stat"><div className="micro">Rejetés</div><div className="v num down">{all.filter((d) => d.status === 'rejected').length}</div><div className="s">avec la raison</div></div>
      </div>
      {s.pause && <div className="banner amber">Achats en pause : {s.pause}. Les ventes continuent.</div>}
    </>
  );
}

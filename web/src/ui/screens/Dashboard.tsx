import { useState } from 'react';
import { useStore } from '../../app/store';
import { fmtSol, fmtUsd } from '../../core/format';
import { EquityChart, type EquityRange } from '../components/charts';
import { IconBell } from '../components/icons';
import { PositionRow, TradeRow } from '../components/rows';
import { Empty, Pct, Pnl, SectionTitle, Segmented, SourceTag, Stat } from '../components/ui';

export function Dashboard() {
  const s = useStore();
  const now = Date.now();
  const m = s.metrics(now);
  const [range, setRange] = useState<EquityRange>('24h');
  const open = s.paper.state.ledger.openPositions;
  const liveOpen = s.live.ledger.openPositions;
  const trades = [...s.paper.state.ledger.trades, ...s.live.ledger.trades].sort((a, b) => b.timestamp - a.timestamp).slice(0, 8);

  return (
    <div className="screen">
      <div className="header">
        <div className="logo">
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#00E599" strokeWidth="2.2"><circle cx="12" cy="12" r="8" /><path d="M12 2v5M12 17v5M2 12h5M17 12h5" /><circle cx="12" cy="12" r="2" fill="#FF465C" stroke="none" /></svg>
          MEME<span>SNIPER</span>
        </div>
        <div className="row">
          <SourceTag source={s.market.source} />
          <button className="icon-btn" aria-label="Notifications" onClick={() => s.setNotificationsOpen(true)}>
            <IconBell />
            {s.unreadCount > 0 && <span className="badge">{s.unreadCount > 99 ? '99+' : s.unreadCount}</span>}
          </button>
        </div>
      </div>

      <div className="card">
        <div className="row between">
          <span className="micro">Valeur du compte · PAPER</span>
          <span className="tag purple">SOL VIRTUELS</span>
        </div>
        <div className="hero-value num" style={{ marginTop: 6 }}>{fmtSol(m.totalValueSOL, 3)} <span className="muted" style={{ fontSize: 18 }}>SOL</span></div>
        <div className="row small" style={{ marginTop: 2 }}>
          <Pnl value={m.totalPNLSOL} /> <Pct value={m.totalPNLPercent} /> <span className="dim">· ≈ {fmtUsd(m.totalValueSOL * s.market.solPriceUSD)}</span>
        </div>
        <div style={{ marginTop: 10 }}><EquityChart points={s.paper.state.equityHistory} range={range} /></div>
        <Segmented value={range} onChange={setRange} options={[{ value: '24h', label: '24H' }, { value: '7d', label: '7J' }, { value: 'all', label: 'TOUT' }]} />
      </div>

      <div className="grid2">
        <Stat label="Solde dispo" value={`${fmtSol(m.cashSOL)} SOL`} sub={`En positions ${fmtSol(m.positionsValueSOL)}`} />
        <Stat label="PNL du jour" value={<Pnl value={m.dailyPNLSOL} />} sub={<>réalisé <Pnl value={m.dailyRealizedPNLSOL} /></>} />
        <Stat label="Latent" value={<Pnl value={m.unrealizedPNLSOL} />} sub={`${open.length} position${open.length > 1 ? 's' : ''} ouverte${open.length > 1 ? 's' : ''}`} />
        <Stat label="Réalisé" value={<Pnl value={m.realizedPNLSOL} />} sub={`${m.tradeCount} trades`} />
        <Stat label="Win rate" value={`${m.winRate.toFixed(0)} %`} sub={`${m.wins} gagnants · ${m.losses} perdants`} />
        <Stat label="Bot sniper" value={s.bot.running ? <span className={s.bot.mode === 'live' ? 'down' : 'up'}>● {s.bot.mode === 'live' ? 'LIVE' : 'ACTIF'}</span> : <span className="muted">○ ARRÊTÉ</span>}
          sub={s.bot.running ? `${s.bot.entries} entrées · ${s.bot.exits} sorties` : 'Onglet SNIPER pour démarrer'} />
      </div>

      {s.live.hasWallet && s.settings.live.isEnabled && (
        <div className="card live">
          <div className="row between">
            <span className="micro">Wallet réel</span>
            <span className="tag red">ARGENT RÉEL</span>
          </div>
          <div className="row between" style={{ marginTop: 6 }}>
            <span className="num bold" style={{ fontSize: 20 }}>{s.live.solBalance === undefined ? '—' : fmtSol(s.live.solBalance, 4)} SOL</span>
            <span className="small muted">{liveOpen.length} position{liveOpen.length > 1 ? 's' : ''} réelle{liveOpen.length > 1 ? 's' : ''}</span>
          </div>
          {s.live.balanceError && <div className="err tiny" style={{ marginTop: 4 }}>{s.live.balanceError}</div>}
        </div>
      )}

      <SectionTitle title="Positions ouvertes" right={<button className="link" onClick={() => s.setTab('positions')}>Tout voir</button>} />
      <div className="card tight list">
        {open.length + liveOpen.length === 0 ? <Empty title="Aucune position ouverte" sub="Achetez depuis le scanner ou démarrez le bot." /> :
          [...liveOpen, ...open].slice(0, 5).map((p) => <PositionRow key={p.id} p={p} price={s.priceOf(p)} now={now} onClick={() => s.openToken(p.token.address)} />)}
      </div>

      <SectionTitle title="Derniers trades" />
      <div className="card tight list">
        {trades.length === 0 ? <Empty title="Aucun trade" /> : trades.map((t) => <TradeRow key={t.id} t={t} onClick={() => s.openToken(t.token.address)} />)}
      </div>
    </div>
  );
}

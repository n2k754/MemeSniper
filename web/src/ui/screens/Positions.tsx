import { useState } from 'react';
import { useStore } from '../../app/store';
import { fmtSol } from '../../core/format';
import type { Position, TradingMode } from '../../core/types';
import { PositionRow } from '../components/rows';
import { Empty, Pnl, Segmented, Stat } from '../components/ui';

export function Positions() {
  const s = useStore();
  const now = Date.now();
  const [tab, setTab] = useState<'open' | 'closed'>('open');
  const hasLive = s.live.ledger.positions.length > 0 || (s.settings.live.isEnabled && s.live.hasWallet);
  const [mode, setMode] = useState<TradingMode>('paper');
  const m: TradingMode = hasLive ? mode : 'paper';
  const ledger = m === 'paper' ? s.paper.state.ledger : s.live.ledger;
  const list = tab === 'open' ? ledger.openPositions.slice().reverse() : ledger.closedPositions;
  const unrealized = ledger.openPositions.reduce((sum, p) => sum + (p.quantity * s.priceOf(p) - p.costBasisSOL), 0);
  const realized = ledger.positions.reduce((sum, p) => sum + p.realizedPNLSOL, 0);
  const [confirm, setConfirm] = useState<string>();
  const [error, setError] = useState<string>();

  const sell = (p: Position) => {
    setError(undefined);
    if (p.mode === 'live') return s.openToken(p.token.address); // real sells go through the quote + confirmation sheet
    try {
      s.paperSell(p, 1);
      setConfirm(undefined);
    } catch (e) {
      setError((e as Error).message);
    }
  };

  return (
    <div className="screen">
      <div className="header"><h1>Positions</h1></div>
      {hasLive && <Segmented value={mode} onChange={setMode} options={[{ value: 'paper', label: 'PAPER', color: 'green' }, { value: 'live', label: 'RÉEL', color: 'red' }]} />}
      <div className="grid3">
        <Stat label="Ouvertes" value={ledger.openPositions.length} />
        <Stat label="Latent · SOL" value={<Pnl value={unrealized} unit="" />} />
        <Stat label="Réalisé · SOL" value={<Pnl value={realized} unit="" />} />
      </div>
      <Segmented value={tab} onChange={setTab} options={[{ value: 'open', label: `Ouvertes (${ledger.openPositions.length})` }, { value: 'closed', label: `Fermées (${ledger.closedPositions.length})` }]} />
      {error && <div className="banner red">{error}</div>}
      <div className="card tight list token-grid">
        {list.length === 0 ? <Empty title={tab === 'open' ? 'Aucune position ouverte' : 'Aucune position fermée'} /> :
          list.map((p) => (
            <PositionRow key={p.id} p={p} price={s.priceOf(p)} now={now} onClick={() => s.openToken(p.token.address)}
              actions={p.status === 'open' && (
                <div className="row" style={{ marginTop: 8 }}>
                  <button className="btn sm" style={{ flex: 1 }} onClick={() => s.openToken(p.token.address)}>Détails</button>
                  {confirm === p.id ? (
                    <>
                      <button className="btn sm" onClick={() => setConfirm(undefined)}>Annuler</button>
                      <button className="btn sm red" style={{ flex: 1 }} onClick={() => sell(p)}>Confirmer · ≈ {fmtSol(p.quantity * s.priceOf(p))} SOL</button>
                    </>
                  ) : (
                    <button className="btn sm ghost-red" style={{ flex: 1 }} onClick={() => (p.mode === 'live' ? sell(p) : setConfirm(p.id))}>{p.mode === 'live' ? 'VENDRE (réel)…' : 'VENDRE TOUT'}</button>
                  )}
                </div>
              )} />
          ))}
      </div>
    </div>
  );
}

import { useState } from 'react';
import { useStore } from '../../app/store';
import { fmtDuration, fmtSol, fmtTime } from '../../core/format';
import { presets, type StrategyConfig } from '../../core/settings';
import type { TradingMode } from '../../core/types';
import { IconLock, IconUnlock } from '../components/icons';
import { Empty, NumberRow, SectionTitle, Segmented, Stat, ToggleRow } from '../components/ui';
import { UnlockSheet } from './WalletSheets';

export function Sniper() {
  const s = useStore();
  const now = Date.now();
  const running = s.bot.running;
  const liveAvailable = s.settings.live.isEnabled && s.live.hasWallet;
  const [mode, setMode] = useState<TradingMode>('paper');
  const selected: TradingMode = running ? s.bot.mode : liveAvailable ? mode : 'paper';
  const [unlock, setUnlock] = useState(false);
  const c = s.settings.strategy;
  const set = (fn: (c: StrategyConfig) => void) => s.updateSettings((x) => fn(x.strategy));
  const blocker = s.botStartBlocker(selected);
  const ev = s.bot.lastEval;
  const live = selected === 'live';

  const toggle = () => {
    if (running) return s.stopBot();
    // Every other condition is met when the only blocker left is the locked wallet.
    if (live && blocker?.startsWith('Déverrouillez')) return setUnlock(true);
    s.startBot(selected);
  };

  return (
    <div className="screen">
      <div className="header">
        <h1>Sniper</h1>
        {running ? <span className={`tag ${s.bot.mode === 'live' ? 'red' : 'green'}`}><span className="dot pulse" /> {s.bot.mode === 'live' ? 'LIVE' : 'PAPER'} · {fmtDuration(now - s.bot.startedAt)}</span> : <span className="tag gray">ARRÊTÉ</span>}
      </div>

      {liveAvailable && !running && (
        <Segmented value={mode} onChange={setMode} options={[{ value: 'paper', label: 'PAPER · SOL virtuels', color: 'green' }, { value: 'live', label: 'RÉEL · SOL réels', color: 'red' }]} />
      )}

      <button className={`big-toggle ${running ? 'stop' : `start ${live ? 'live' : ''}`}`} onClick={toggle} aria-label={running ? 'Arrêter le bot' : 'Démarrer le bot'}>
        {running ? '■ STOP' : '▶ START'}
        {!running && live && <span style={{ fontSize: 11, letterSpacing: '0.1em' }}>ARGENT RÉEL</span>}
      </button>

      {!running && blocker && !(live && blocker.startsWith('Déverrouillez')) && <div className="banner amber">{blocker}</div>}
      {live && (
        <div className="card live row between">
          <div className="small">
            {s.live.isUnlocked ? <>Wallet déverrouillé jusqu'à <b>{fmtTime(s.live.sessionExpiresAt!)}</b>. Le bot s'arrête à l'expiration.</> : 'Wallet verrouillé. Le mot de passe est demandé au démarrage.'}
          </div>
          {s.live.isUnlocked ? <button className="btn sm" onClick={() => { s.live.lock(); if (running && s.bot.mode === 'live') s.stopBot('Wallet verrouillé'); }}><IconLock /> Verrouiller</button>
            : <button className="btn sm" onClick={() => setUnlock(true)}><IconUnlock /> Déverrouiller</button>}
        </div>
      )}

      <div className="grid3">
        <Stat label="Entrées" value={s.bot.entries} />
        <Stat label="Sorties" value={s.bot.exits} />
        <Stat label="Éligibles" value={ev ? ev.eligibleCount : '—'} />
      </div>
      {ev && <div className="tiny muted center">Dernier cycle {fmtTime(s.bot.lastCycle)} · {ev.actions.length} action(s){ev.dailyLossLimitReached ? ' · PERTE JOURNALIÈRE MAX ATTEINTE' : ''}</div>}
      <div className="tiny muted">Quand le bot tourne, le take profit et le stop loss gèrent aussi vos positions manuelles du même mode. Arrêter le bot ne ferme aucune position. Sur iPhone, le bot ne tourne que lorsque l'app est ouverte à l'écran.</div>

      <SectionTitle title="Préréglages" />
      <div className="grid3">
        {(['conservative', 'default', 'degen'] as const).map((p) => (
          <button key={p} className="btn" onClick={() => s.updateSettings((x) => { x.strategy = { ...presets[p], isEnabled: x.strategy.isEnabled }; })}>
            {p === 'conservative' ? 'Prudent' : p === 'default' ? 'Équilibré' : 'Degen'}
          </button>
        ))}
      </div>

      <SectionTitle title="Taille & exposition" />
      <div className="card tight list">
        <ToggleRow label="Stratégie active" hint="Désactivée : le bot ne prend plus de nouvelles entrées" on={c.isEnabled} onChange={(v) => set((x) => { x.isEnabled = v; })} />
        <NumberRow label="Montant par achat" unit="SOL" value={c.buyAmountSOL} onChange={(v) => set((x) => { x.buyAmountSOL = v; })} hint={live ? `Limité à ${fmtSol(s.settings.live.maxTradeSOL)} SOL en réel` : undefined} />
        <NumberRow label="Taille max par position" unit="SOL" value={c.maxPositionSizeSOL} onChange={(v) => set((x) => { x.maxPositionSizeSOL = v; })} />
        <NumberRow label="Positions ouvertes max" integer min={1} max={50} unit="" value={c.maxOpenPositions} onChange={(v) => set((x) => { x.maxOpenPositions = v; })} />
        <NumberRow label="Exposition max" unit="%" max={100} value={c.maxExposurePercent} onChange={(v) => set((x) => { x.maxExposurePercent = v; })} />
      </div>

      <SectionTitle title="Sorties" />
      <div className="card tight list">
        <NumberRow label="Take profit" hint="0 = désactivé" unit="%" value={c.takeProfitPercent} onChange={(v) => set((x) => { x.takeProfitPercent = v; })} />
        <NumberRow label="Stop loss" hint="0 = désactivé" unit="%" max={100} value={c.stopLossPercent} onChange={(v) => set((x) => { x.stopLossPercent = v; })} />
        <NumberRow label="Durée de détention max" hint="0 = désactivé" unit="min" value={c.maxHoldMinutes} onChange={(v) => set((x) => { x.maxHoldMinutes = v; })} />
        <NumberRow label="Perte journalière max" hint="Bloque les nouvelles entrées pour la journée" unit="SOL" value={c.maxDailyLossSOL} onChange={(v) => set((x) => { x.maxDailyLossSOL = v; })} />
      </div>

      <SectionTitle title="Filtres d'entrée" />
      <div className="card tight list">
        <NumberRow label="Liquidité min" unit="$" value={c.minLiquidityUSD} onChange={(v) => set((x) => { x.minLiquidityUSD = v; })} />
        <NumberRow label="Âge max du token" hint="0 = pas de limite" unit="min" value={c.maxTokenAgeMinutes} onChange={(v) => set((x) => { x.maxTokenAgeMinutes = v; })} />
        <NumberRow label="Volume 24h min" unit="$" value={c.minVolumeUSD} onChange={(v) => set((x) => { x.minVolumeUSD = v; })} />
        <NumberRow label="Hausse 5m min" unit="%" min={-100} value={c.minPriceChange5mPercent} onChange={(v) => set((x) => { x.minPriceChange5mPercent = v; })} />
        <NumberRow label="Hausse 5m max" hint="Évite les tokens déjà pumpés" unit="%" value={c.maxPriceChange5mPercent} onChange={(v) => set((x) => { x.maxPriceChange5mPercent = v; })} />
        <NumberRow label="Part d'achats min (5m)" hint="0 à 1" unit="" max={1} value={c.minBuyRatio} onChange={(v) => set((x) => { x.minBuyRatio = v; })} />
        <NumberRow label="Transactions 5m min" integer unit="" value={c.minTxns5m} onChange={(v) => set((x) => { x.minTxns5m = v; })} />
      </div>

      <SectionTitle title="Journal d'activité" right={s.bot.log.length > 0 ? <button className="link" onClick={() => { s.bot.log = []; s.emit(); }}>Effacer</button> : undefined} />
      <div className="card tight list">
        {s.bot.log.length === 0 ? <Empty title="Aucune activité" sub="Démarrez le bot pour voir ses décisions ici." /> :
          s.bot.log.slice(0, 60).map((l) => (
            <div key={l.id} className="log-row">
              <span className="t">{fmtTime(l.at)}</span>
              <span className={l.kind === 'entry' ? 'up' : l.kind === 'exit' ? 'flat' : l.kind === 'error' ? 'down' : l.kind === 'blocked' ? '' : 'muted'} style={l.kind === 'blocked' ? { color: 'var(--amber)' } : undefined}>{l.text}</span>
            </div>
          ))}
      </div>
      {unlock && <UnlockSheet reason="Pour que le bot puisse signer, le wallet reste déverrouillé" onClose={() => setUnlock(false)} onUnlocked={() => { if (!running && selected === 'live') s.startBot('live'); }} />}
    </div>
  );
}

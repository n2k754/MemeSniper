import { screenAwake } from '../../app/awake';
import { useState } from 'react';
import { desktop } from '../../app/desktop';
import { useStore } from '../../app/store';
import { fmtDuration, fmtSol, fmtTime } from '../../core/format';
import { presets, type StrategyConfig } from '../../core/settings';
import type { TradingMode } from '../../core/types';
import { IconLock, IconUnlock } from '../components/icons';
import { EmergencyButton } from '../components/Emergency';
import { PositionRow } from '../components/rows';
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
  const unwatched = s.bot.running && s.bot.mode === 'live' ? 0 : s.live.ledger.openPositions.length;
  const sec = s.settings.security;
  const g = s.settings.guard;
  const setSec = (fn: (c: typeof sec) => void) => s.updateSettings((x) => fn(x.security));
  const e = s.settings.engine;
  const setEngine = (fn: (c: typeof e) => void) => s.updateSettings((x) => fn(x.engine));
  const setGuard = (fn: (c: typeof g) => void) => s.updateSettings((x) => fn(x.guard));
  const set = (fn: (c: StrategyConfig) => void) => s.updateSettings((x) => fn(x.strategy));
  const blocker = s.botStartBlocker(selected);
  const ev = s.bot.lastEval;
  const live = selected === 'live';
  const open = (live ? s.live.ledger : s.paper.state.ledger).openPositions.slice().reverse();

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

      <div className="cols three">
      <div className="colm">
      {liveAvailable && !running && (
        <Segmented value={mode} onChange={setMode} options={[{ value: 'paper', label: 'PAPER · SOL virtuels', color: 'green' }, { value: 'live', label: 'RÉEL · SOL réels', color: 'red' }]} />
      )}

      <button className={`big-toggle ${running ? 'stop' : `start ${live ? 'live' : ''}`}`} onClick={toggle} aria-label={running ? 'Arrêter le bot' : 'Démarrer le bot'}>
        {running ? '■ STOP' : '▶ START'}
        {!running && live && <span style={{ fontSize: 11, letterSpacing: '0.1em' }}>ARGENT RÉEL</span>}
      </button>

      <EmergencyButton />
      {s.pause && !s.halt && <div className="banner amber">Achats en pause : {s.pause}. Les ventes continuent.</div>}
      {unwatched > 0 && <div className="banner amber">{unwatched} position{unwatched > 1 ? 's réelles' : ' réelle'} sans surveillance : le bot ne tourne pas en réel, il n'y aura ni stop-loss ni sortie d'urgence.</div>}
      {live && s.live.pending.map((o) => (
        <div key={o.signature} className="banner amber">{o.side === 'buy' ? 'Achat' : 'Vente'} {o.token.symbol} envoyé, en attente de la blockchain. Rien d'autre n'est tenté sur ce token.</div>
      ))}
      {!running && blocker && !s.halt && !(live && blocker.startsWith('Déverrouillez')) && <div className="banner amber">{blocker}</div>}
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
      <div className="tiny muted">La vente rapide ne concerne que les achats du bot. Vos positions manuelles du même mode suivent les sorties classiques. Arrêter le bot ne ferme aucune position, et plus rien ne la surveille. {desktop ? "Vous pouvez réduire la fenêtre : le bot continue tant que l'app est ouverte et que le PC est allumé." : `Sur iPhone, le bot ne tourne que lorsque l'app est ouverte à l'écran. ${screenAwake.supported ? "L'app demande à l'iPhone de garder l'écran allumé tant qu'il tourne : pensez à le brancher. Si l'écran s'éteint quand même, réglez Verrouillage automatique sur Jamais." : "Votre version d'iOS ne permet pas de garder l'écran allumé : réglez Verrouillage automatique sur Jamais."}`}</div>

      <SectionTitle title="Préréglages" />
      <div className="grid3">
        {(['conservative', 'default', 'degen'] as const).map((p) => (
          <button key={p} className="btn" onClick={() => s.updateSettings((x) => { x.strategy = { ...presets[p], isEnabled: x.strategy.isEnabled }; })}>
            {p === 'conservative' ? 'Prudent' : p === 'default' ? 'Équilibré' : 'Degen'}
          </button>
        ))}
      </div>

      <SectionTitle title="Sécurité avant achat" />
      <div className="card tight list">
        <ToggleRow label="Analyser chaque token" hint="Un signe critique rejette toujours le token. Obligatoire en réel" on={sec.enabled} onChange={(v) => setSec((x) => { x.enabled = v; })} />
        {sec.enabled && <>
          <NumberRow label="Risque maximum" hint="0 à 100. Au-dessus, le token est rejeté" integer max={80} unit="" value={sec.maxRiskScore} onChange={(v) => setSec((x) => { x.maxRiskScore = v; })} />
          <NumberRow label="Opportunité minimum" hint="0 à 100. Plus haut = moins de trades" integer max={100} unit="" value={sec.minOpportunityScore} onChange={(v) => setSec((x) => { x.minOpportunityScore = v; })} />
          <ToggleRow label="Exiger toutes les vérifications" hint="Attend le rapport complet avant d'acheter" on={sec.requireFullCheck} onChange={(v) => setSec((x) => { x.requireFullCheck = v; })} />
          <ToggleRow label="Exiger le rapport RugCheck" hint="Limité à 15 par minute par le service. Sans lui, la lecture directe de la blockchain suffit (RPC privé), mais les rug pulls passés du créateur ne sont plus vérifiés" on={sec.requireReport} onChange={(v) => setSec((x) => { x.requireReport = v; })} />
          <NumberRow label="Top 10 des porteurs max" hint="Part de l'offre. 0 = pas de limite" unit="%" max={100} value={sec.maxTopHoldersPercent} onChange={(v) => setSec((x) => { x.maxTopHoldersPercent = v; })} />
          <NumberRow label="Plus gros porteur max" hint="0 = pas de limite" unit="%" max={100} value={sec.maxHolderPercent} onChange={(v) => setSec((x) => { x.maxHolderPercent = v; })} />
          <NumberRow label="Part du développeur max" hint="0 = pas de limite" unit="%" max={100} value={sec.maxDevPercent} onChange={(v) => setSec((x) => { x.maxDevPercent = v; })} />
          <NumberRow label="Tokens déjà créés max" hint="Par le même développeur. 0 = pas de limite" integer unit="" value={sec.maxDevTokens} onChange={(v) => setSec((x) => { x.maxDevTokens = v; })} />
          <NumberRow label="Perte max à la revente" hint="Réel : revente simulée juste avant l'achat" unit="%" min={1} max={50} value={sec.maxRoundTripLossPercent} onChange={(v) => setSec((x) => { x.maxRoundTripLossPercent = v; })} />
        </>}
      </div>

      <SectionTitle title="Taille & exposition" />
      <div className="card tight list">
        <ToggleRow label="Stratégie active" hint="Désactivée : le bot ne prend plus de nouvelles entrées" on={c.isEnabled} onChange={(v) => set((x) => { x.isEnabled = v; })} />
        <NumberRow label="Montant par achat" unit="SOL" value={c.buyAmountSOL} onChange={(v) => set((x) => { x.buyAmountSOL = v; })} hint={live ? `Limité à ${fmtSol(s.settings.live.maxTradeSOL)} SOL en réel` : undefined} />
        <NumberRow label="Taille max par position" unit="SOL" value={c.maxPositionSizeSOL} onChange={(v) => set((x) => { x.maxPositionSizeSOL = v; })} />
        <NumberRow label="Positions ouvertes max" integer min={1} max={50} unit="" value={c.maxOpenPositions} onChange={(v) => set((x) => { x.maxOpenPositions = v; })} />
        <NumberRow label="Exposition max" unit="%" max={100} value={c.maxExposurePercent} onChange={(v) => set((x) => { x.maxExposurePercent = v; })} />
      </div>

      </div>
      <div className="colm">
      <SectionTitle title="Vente rapide" />
      <div className="card tight list">
        <ToggleRow label="Vendre dès que c'est profitable" hint="Vend tout dès que le bénéfice est réel, frais et slippage déduits" on={c.quickSell} onChange={(v) => set((x) => { x.quickSell = v; })} />
        {c.quickSell && <>
          <NumberRow label="Bénéfice net visé" hint="Après tous les frais" unit="%" value={c.quickProfitPercent} onChange={(v) => set((x) => { x.quickProfitPercent = v; })} />
          <NumberRow label="Stop loss rapide" hint="0 = désactivé" unit="%" max={100} value={c.quickStopLossPercent} onChange={(v) => set((x) => { x.quickStopLossPercent = v; })} />
          <NumberRow label="Durée max d'un trade" hint="Vend même à perte passé ce délai. 0 = désactivé" unit="min" value={c.quickMaxHoldMinutes} onChange={(v) => set((x) => { x.quickMaxHoldMinutes = v; })} />
        </>}
      </div>

      <SectionTitle title="Gems · coins à ne pas manquer" />
      <div className="card tight list">
        <ToggleRow label="Garder les gems" hint="Au moment de vendre, un token au score élevé est gardé pour viser gros" on={c.gemEnabled} onChange={(v) => set((x) => { x.gemEnabled = v; })} />
        {c.gemEnabled && <>
          <NumberRow label="Score minimum" hint="Sur 100. Plus haut = plus rare" integer max={100} unit="" value={c.gemMinScore} onChange={(v) => set((x) => { x.gemMinScore = v; })} />
          <NumberRow label="Gems gardés max" hint="Les autres places restent pour les trades rapides" integer max={50} unit="" value={c.gemMaxPositions} onChange={(v) => set((x) => { x.gemMaxPositions = v; })} />
          <NumberRow label="Récupérer la mise à" hint="Revend de quoi rembourser l'achat. 0 = désactivé" unit="×" value={c.gemRecoverMultiple} onChange={(v) => set((x) => { x.gemRecoverMultiple = v; })} />
          <NumberRow label="Objectif" hint="Vend tout à ce multiple. 0 = désactivé" unit="×" value={c.gemTargetMultiple} onChange={(v) => set((x) => { x.gemTargetMultiple = v; })} />
          <NumberRow label="Stop suiveur" hint="Vend après cette baisse depuis le plus haut" unit="%" max={95} value={c.gemTrailingPercent} onChange={(v) => set((x) => { x.gemTrailingPercent = v; })} />
          <NumberRow label="Stop loss gem" hint="0 = désactivé" unit="%" max={100} value={c.gemStopLossPercent} onChange={(v) => set((x) => { x.gemStopLossPercent = v; })} />
          <div className="tiny muted" style={{ padding: '10px var(--pad)' }}>Le score mesure l'activité du moment : achats, volume, taille. Il ne prédit pas un ×100, et la plupart des gems n'iront pas au bout.</div>
        </>}
      </div>

      <SectionTitle title="Sorties classiques" />
      <div className="card tight list">
        <div className="tiny muted" style={{ padding: '10px var(--pad)' }}>{c.quickSell ? 'Pour vos positions manuelles uniquement.' : 'Pour toutes les positions, sauf les gems.'}</div>
        <NumberRow label="Palier 1" hint="0 = désactivé" unit="%" value={c.tp1Percent} onChange={(v) => set((x) => { x.tp1Percent = v; })} />
        {c.tp1Percent > 0 && <NumberRow label="Vendre au palier 1" hint="Part de la quantité achetée" unit="%" max={100} value={c.tp1SellPercent} onChange={(v) => set((x) => { x.tp1SellPercent = v; })} />}
        <NumberRow label="Palier 2" hint="0 = désactivé" unit="%" value={c.tp2Percent} onChange={(v) => set((x) => { x.tp2Percent = v; })} />
        {c.tp2Percent > 0 && <NumberRow label="Vendre au palier 2" hint="Part de la quantité achetée" unit="%" max={100} value={c.tp2SellPercent} onChange={(v) => set((x) => { x.tp2SellPercent = v; })} />}
        <NumberRow label="Take profit final" hint="Vend tout. 0 = désactivé" unit="%" value={c.takeProfitPercent} onChange={(v) => set((x) => { x.takeProfitPercent = v; })} />
        <NumberRow label="Stop loss" hint="0 = désactivé" unit="%" max={100} value={c.stopLossPercent} onChange={(v) => set((x) => { x.stopLossPercent = v; })} />
        <NumberRow label="Stop suiveur" hint="Baisse depuis le plus haut. 0 = désactivé" unit="%" max={95} value={c.trailingStopPercent} onChange={(v) => set((x) => { x.trailingStopPercent = v; })} />
        {c.trailingStopPercent > 0 && <NumberRow label="Activer le stop suiveur à" hint="Bénéfice à atteindre d'abord" unit="%" value={c.trailingStartPercent} onChange={(v) => set((x) => { x.trailingStartPercent = v; })} />}
        <NumberRow label="Durée de détention max" hint="0 = désactivé" unit="min" value={c.maxHoldMinutes} onChange={(v) => set((x) => { x.maxHoldMinutes = v; })} />
        <NumberRow label="Perte journalière max" hint="Bloque les nouvelles entrées pour la journée" unit="SOL" value={c.maxDailyLossSOL} onChange={(v) => set((x) => { x.maxDailyLossSOL = v; })} />
      </div>

      <SectionTitle title="Sorties d'urgence" />
      <div className="card tight list">
        <ToggleRow label="Surveiller les positions" hint="Vend tout au premier signal grave, gems comprises" on={g.emergencyExit} onChange={(v) => setGuard((x) => { x.emergencyExit = v; })} />
        {g.emergencyExit && <>
          <NumberRow label="Liquidité retirée" hint="En 5 min. 0 = désactivé" unit="%" max={100} value={g.liquidityDropPercent} onChange={(v) => setGuard((x) => { x.liquidityDropPercent = v; })} />
          <NumberRow label="Développeur qui vend" hint="Part de ses propres tokens. 0 = désactivé" unit="%" max={100} value={g.devSellPercent} onChange={(v) => setGuard((x) => { x.devSellPercent = v; })} />
          <NumberRow label="Vente géante" hint="Part du pool, en une fois. 0 = désactivé" unit="%" max={100} value={g.largeSellPercent} onChange={(v) => setGuard((x) => { x.largeSellPercent = v; })} />
          <NumberRow label="Pression vendeuse" hint="Part de ventes sur 5 min. 0 = désactivé" unit="%" max={100} value={g.sellPressurePercent} onChange={(v) => setGuard((x) => { x.sellPressurePercent = v; })} />
          <NumberRow label="Chute du volume" hint="Depuis son plus haut. 0 = désactivé" unit="%" max={100} value={g.volumeDropPercent} onChange={(v) => setGuard((x) => { x.volumeDropPercent = v; })} />
        </>}
        <NumberRow label="Marché anormal" hint="Pause si cette part des tokens s'effondre" unit="%" max={100} value={g.marketCrashPercent} onChange={(v) => setGuard((x) => { x.marketCrashPercent = v; })} />
        <NumberRow label="Pertes de suite avant pause" hint="0 = désactivé" integer max={50} unit="" value={g.maxLosingStreak} onChange={(v) => setGuard((x) => { x.maxLosingStreak = v; })} />
        {g.maxLosingStreak > 0 && <NumberRow label="Durée de la pause" unit="min" min={1} max={1440} value={g.pauseMinutes} onChange={(v) => setGuard((x) => { x.pauseMinutes = v; })} />}
      </div>

      <SectionTitle title="Filtres d'entrée" />
      <div className="card tight list">
        <NumberRow label="Liquidité min" unit="$" value={c.minLiquidityUSD} onChange={(v) => set((x) => { x.minLiquidityUSD = v; })} />
        <NumberRow label="Âge max du token" hint="0 = pas de limite" unit="min" value={c.maxTokenAgeMinutes} onChange={(v) => set((x) => { x.maxTokenAgeMinutes = v; })} />
        <NumberRow label="Âge min du token" hint="0 = dès la première seconde" unit="min" value={c.minTokenAgeMinutes} onChange={(v) => set((x) => { x.minTokenAgeMinutes = v; })} />
        <NumberRow label="Volume 24h min" unit="$" value={c.minVolumeUSD} onChange={(v) => set((x) => { x.minVolumeUSD = v; })} />
        <NumberRow label="Hausse 5m min" unit="%" min={-100} value={c.minPriceChange5mPercent} onChange={(v) => set((x) => { x.minPriceChange5mPercent = v; })} />
        <NumberRow label="Hausse 5m max" hint="Évite les tokens déjà pumpés" unit="%" value={c.maxPriceChange5mPercent} onChange={(v) => set((x) => { x.maxPriceChange5mPercent = v; })} />
        <NumberRow label="Part d'achats min (5m)" hint="0 à 1" unit="" max={1} value={c.minBuyRatio} onChange={(v) => set((x) => { x.minBuyRatio = v; })} />
        <NumberRow label="Transactions 5m min" integer unit="" value={c.minTxns5m} onChange={(v) => set((x) => { x.minTxns5m = v; })} />
      </div>

      <SectionTitle title="Moteur d'analyse" />
      <div className="card tight list">
        <NumberRow label="Tokens analysés en même temps" integer min={1} max={50} unit="" value={e.workers} onChange={(v) => setEngine((x) => { x.workers = v; })} />
        <NumberRow label="Taille de la file" hint="Pleine, elle met de côté les moins prometteurs, puis les reprend" integer min={10} max={5000} unit="" value={e.queueLimit} onChange={(v) => setEngine((x) => { x.queueLimit = v; })} />
        <NumberRow label="Délai max par analyse" integer min={2} max={60} unit="s" value={e.timeoutSeconds} onChange={(v) => setEngine((x) => { x.timeoutSeconds = v; })} />
        <NumberRow label="Nouveaux essais" hint="Après un échec, de plus en plus espacés" integer max={10} unit="" value={e.retries} onChange={(v) => setEngine((x) => { x.retries = v; })} />
        <NumberRow label="Requêtes RPC par seconde" hint="Une offre gratuite en permet environ 10. Une offre payante peut monter plus haut" integer min={1} max={200} unit="" value={e.rpcPerSecond} onChange={(v) => setEngine((x) => { x.rpcPerSecond = v; })} />
        <NumberRow label="Ordres réels en parallèle" hint="Sur des tokens différents. Les achats restent un par un" integer min={1} max={10} unit="" value={e.parallelOrders} onChange={(v) => setEngine((x) => { x.parallelOrders = v; })} />
      </div>

      </div>
      <div className="colm">
      <div className="desktop-only">
        <SectionTitle title={`Positions ouvertes · ${live ? 'RÉEL' : 'PAPER'}`} />
        <div className="card tight list">
          {open.length === 0 ? <Empty title="Aucune position ouverte" /> :
            open.map((p) => <PositionRow key={p.id} p={p} price={s.priceOf(p)} now={now} onClick={() => s.openToken(p.token.address)} />)}
        </div>
      </div>
      <SectionTitle title="Journal d'activité" right={s.bot.log.length > 0 ? <button className="link" onClick={() => s.clearLog()}>Effacer</button> : undefined} />
      <div className="card tight list">
        {s.bot.log.length === 0 ? <Empty title="Aucune activité" sub="Démarrez le bot pour voir ses décisions ici." /> :
          s.bot.log.slice(0, 60).map((l) => (
            <div key={l.id} className="log-row">
              <span className="t">{fmtTime(l.at)}</span>
              <span className={l.kind === 'entry' ? 'up' : l.kind === 'exit' ? 'flat' : l.kind === 'error' || l.kind === 'emergency' ? 'down' : l.kind === 'blocked' ? '' : 'muted'} style={l.kind === 'blocked' ? { color: 'var(--amber)' } : l.kind === 'gem' ? { color: 'var(--purple)' } : undefined}>{l.text}</span>
            </div>
          ))}
      </div>
      </div>
      </div>
      {unlock && <UnlockSheet reason="Pour que le bot puisse signer, le wallet reste déverrouillé" onClose={() => setUnlock(false)} onUnlocked={() => { if (!running && selected === 'live') s.startBot('live'); }} />}
    </div>
  );
}

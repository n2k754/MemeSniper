import { useEffect, useState } from 'react';
import { desktop } from '../../app/desktop';
import { useStore } from '../../app/store';
import { fmtCompact, fmtSol, fmtTime, shortAddress } from '../../core/format';
import { defaultSettings, type LiveSettings } from '../../core/settings';
import { uiAmount } from '../../wallet/rpc';
import { IconLock, IconShare, IconUnlock, IconWallet } from '../components/icons';
import { KV, NumberRow, SectionTitle, Segmented, ToggleRow } from '../components/ui';
import { ImportWalletSheet, RiskSheet, UnlockSheet } from './WalletSheets';

function TextRow({ label, value, onChange, placeholder, secret }: { label: string; value: string; onChange: (v: string) => void; placeholder?: string; secret?: boolean }) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  return (
    <div style={{ padding: '10px var(--pad)' }}>
      <div className="small" style={{ marginBottom: 6 }}>{label}</div>
      <input value={text} placeholder={placeholder} type={secret ? 'password' : 'url'} autoCapitalize="off" autoCorrect="off" spellCheck={false}
        onChange={(e) => setText(e.target.value)} onBlur={() => text.trim() !== value && onChange(text.trim())} />
    </div>
  );
}

export function Settings() {
  const s = useStore();
  const [sheet, setSheet] = useState<'import' | 'risk' | 'unlock'>();
  const [confirmReset, setConfirmReset] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const l = s.settings.live;
  const setLive = (fn: (x: LiveSettings) => void) => s.updateSettings((x) => fn(x.live));
  const standalone = typeof window !== 'undefined' && (window.matchMedia?.('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone);

  const exportHistory = () => {
    const url = URL.createObjectURL(new Blob([s.exportHistory()], { type: 'application/json' }));
    const a = Object.assign(document.createElement('a'), { href: url, download: `memesniper-${new Date().toISOString().slice(0, 10)}.json` });
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  };

  return (
    <div className="screen">
      <div className="header"><h1>Réglages</h1></div>

      <div className="cols">
      <div className="colm">
      <SectionTitle title="Wallet · trading réel" />
      <div className={`card ${l.isEnabled ? 'live' : ''}`}>
        {!s.live.hasWallet ? (
          <div className="col">
            <div className="row"><IconWallet /><span className="bold">Aucun wallet importé</span></div>
            <div className="small muted">Importez un wallet Solana pour trader avec de vrais SOL via Jupiter. La clé est chiffrée par mot de passe et reste sur cet appareil.</div>
            <button className="btn green block" onClick={() => setSheet('import')}>Importer un wallet</button>
          </div>
        ) : (
          <div className="col">
            <div className="row between">
              <span className="row bold"><IconWallet /> {shortAddress(s.live.address!)}</span>
              {s.live.isUnlocked ? <span className="tag green"><IconUnlock size={11} /> jusqu'à {fmtTime(s.live.sessionExpiresAt!)}</span> : <span className="tag gray"><IconLock size={11} /> VERROUILLÉ</span>}
            </div>
            <div className="addr">{s.live.address}</div>
            <KV k="Solde" v={s.live.solBalance === undefined ? '—' : `${fmtSol(s.live.solBalance, 4)} SOL`} />
            {s.live.tokenBalances.slice(0, 6).map((b) => <KV key={b.mint} k={<span className="mono tiny">{shortAddress(b.mint)}</span>} v={fmtCompact(uiAmount(b))} />)}
            {s.live.balanceError && <div className="err tiny">{s.live.balanceError}</div>}
            <div className="grid3">
              <button className="btn sm" onClick={() => void s.live.refreshBalances()}>Actualiser</button>
              {s.live.isUnlocked ? <button className="btn sm" onClick={() => { s.live.lock(); if (s.bot.running && s.bot.mode === 'live') s.stopBot('Wallet verrouillé'); }}>Verrouiller</button>
                : <button className="btn sm" onClick={() => setSheet('unlock')}>Déverrouiller</button>}
              {confirmRemove ? <button className="btn sm red" onClick={() => { if (s.bot.running && s.bot.mode === 'live') s.stopBot('Wallet supprimé'); s.live.removeWallet(); setConfirmRemove(false); }}>Confirmer</button>
                : <button className="btn sm ghost-red" onClick={() => setConfirmRemove(true)}>Supprimer</button>}
            </div>
            {confirmRemove && <div className="tiny muted">Supprime la clé chiffrée de cet appareil. Vos fonds restent sur la blockchain : gardez votre phrase de récupération.</div>}
          </div>
        )}
      </div>

      <div className="card tight list">
        <ToggleRow label="Trading réel" hint="Ordres signés avec votre wallet, SOL réels" red on={l.isEnabled}
          onChange={(v) => (v && !l.riskAcknowledged ? setSheet('risk') : setLive((x) => { x.isEnabled = v; if (!v) x.allowBot = false; }))} />
        {l.isEnabled && <>
          <ToggleRow label="Autoriser le bot en réel" hint="Le bot peut acheter et vendre seul avec vos SOL" red on={l.allowBot} onChange={(v) => setLive((x) => { x.allowBot = v; })} />
          <NumberRow label="Plafond par trade" unit="SOL" value={l.maxTradeSOL} onChange={(v) => setLive((x) => { x.maxTradeSOL = v; })} />
          <NumberRow label="Plafond de dépense par jour" unit="SOL" value={l.maxDailySpendSOL} onChange={(v) => setLive((x) => { x.maxDailySpendSOL = v; })} />
          <NumberRow label="Impact prix max" unit="%" max={50} value={l.maxPriceImpactPercent} onChange={(v) => setLive((x) => { x.maxPriceImpactPercent = v; })} />
          <NumberRow label="Slippage" hint="100 bps = 1 %" integer min={10} max={5000} unit="bps" value={l.slippageBps} onChange={(v) => setLive((x) => { x.slippageBps = v; })} />
          <NumberRow label="Frais de priorité max" hint="1 000 000 lamports = 0.001 SOL" integer max={50_000_000} unit="lam." value={l.maxPriorityFeeLamports} onChange={(v) => setLive((x) => { x.maxPriorityFeeLamports = v; })} />
          <NumberRow label="Durée de déverrouillage" integer min={1} max={desktop ? 1440 : 240} unit="min" value={l.sessionMinutes} onChange={(v) => setLive((x) => { x.sessionMinutes = v; })} />
          <TextRow label="API Jupiter" value={l.jupiterBaseURL} onChange={(v) => setLive((x) => { x.jupiterBaseURL = v || defaultSettings.live.jupiterBaseURL; })} />
          <TextRow label="Clé API Jupiter (recommandée, gratuite sur portal.jup.ag)" secret value={l.jupiterApiKey} placeholder="Aucune" onChange={(v) => setLive((x) => { x.jupiterApiKey = v; })} />
        </>}
      </div>
      {l.isEnabled && s.market.source !== 'dexscreener' && <div className="banner amber">Le trading réel ne fonctionne que sur les tokens réels : passez la source de données sur DexScreener.</div>}

      </div>
      <div className="colm">
      <SectionTitle title="Données de marché" />
      <Segmented value={s.settings.dataSource} onChange={(v) => s.updateSettings((x) => { x.dataSource = v; })}
        options={[{ value: 'simulated', label: 'Simulateur' }, { value: 'dexscreener', label: 'DexScreener live' }]} />
      <div className="tiny muted">{s.settings.dataSource === 'simulated'
        ? "Marché fictif généré sur l'appareil, étiqueté SIMULÉ. Parfait pour tester le bot sans risque."
        : 'Vrais tokens Solana récents : prix DexScreener toutes les 5 s (positions ouvertes : 1,5 s), nouveautés et sécurité par Jupiter et RugCheck. Le paper trading reste possible sur ces prix.'}</div>

      <SectionTitle title="Connexion Solana" />
      <div className="card tight list">
        <TextRow label="Votre RPC Solana" secret={s.hasPrivateRpc} value={s.hasPrivateRpc ? l.rpcURL : ''} placeholder="https://mainnet.helius-rpc.com/?api-key=…" onChange={(v) => setLive((x) => { x.rpcURL = v.trim() || defaultSettings.live.rpcURL; })} />
        <TextRow label="RPC de secours (facultatif)" secret={!!l.rpcBackupURL} value={l.rpcBackupURL} placeholder="Aucun" onChange={(v) => setLive((x) => { x.rpcBackupURL = v.trim(); })} />
        <div className="param">
          <div className="grow">
            <div className="label">{s.live.rpcState.ok ? `Connecté${s.live.rpcState.ms ? ` · ${s.live.rpcState.ms} ms` : ''}` : s.live.rpcState.ok === false ? 'Ne répond pas' : 'Pas encore testé'}</div>
            <div className="hint">{s.live.rpcState.ok === false ? s.live.rpcState.error : s.stream.state === 'live' ? `Écoute en direct : ${s.stream.events} événements` : 'Détection en direct dès que la source est DexScreener'}</div>
          </div>
          <button className="btn sm" onClick={() => void s.live.checkRpc()}>Tester</button>
        </div>
      </div>
      {!s.hasPrivateRpc && <div className="banner amber">Le RPC public de Solana refuse les applications. Sans RPC à vous, le trading réel et la détection en direct ne fonctionnent pas. Un compte gratuit chez helius.dev suffit pour commencer.</div>}

      <SectionTitle title="Exécution simulée" />
      <div className="card tight list">
        <NumberRow label="Slippage simulé" unit="%" max={50} value={s.settings.execution.slippagePercent} onChange={(v) => s.updateSettings((x) => { x.execution.slippagePercent = v; })} />
        <NumberRow label="Frais par transaction" unit="SOL" value={s.settings.execution.feeSOL} onChange={(v) => s.updateSettings((x) => { x.execution.feeSOL = v; })} />
      </div>

      <SectionTitle title="Compte paper" />
      <div className="card tight list">
        <NumberRow label="Solde de départ" hint="Appliqué à la prochaine réinitialisation" unit="SOL" min={0.01} value={s.settings.simulation.startingBalanceSOL} onChange={(v) => s.updateSettings((x) => { x.simulation.startingBalanceSOL = v; })} />
        <div className="param">
          <div className="grow"><div className="label">Réinitialiser le compte paper</div><div className="hint">Efface positions et historique simulés. Le wallet réel n'est pas touché.</div></div>
          {confirmReset ? (
            <div className="row">
              <button className="btn sm" onClick={() => setConfirmReset(false)}>Non</button>
              <button className="btn sm red" onClick={() => { s.resetPaper(); setConfirmReset(false); }}>Oui</button>
            </div>
          ) : <button className="btn sm ghost-red" onClick={() => setConfirmReset(true)}>Reset</button>}
        </div>
      </div>

      <SectionTitle title="Apparence" />
      <div className="card tight list">
        <div className="param">
          <span className="label">Thème</span>
          <div style={{ width: 190 }}>
            <Segmented value={s.settings.appearance.theme} onChange={(v) => s.updateSettings((x) => { x.appearance.theme = v; })}
              options={[{ value: 'terminal', label: 'Terminal' }, { value: 'oled', label: 'OLED noir' }]} />
          </div>
        </div>
        <ToggleRow label="Mode compact" on={s.settings.appearance.compact} onChange={(v) => s.updateSettings((x) => { x.appearance.compact = v; })} />
      </div>

      {!standalone && !desktop && (
        <>
          <SectionTitle title="Installer sur l'iPhone" />
          <div className="card small col">
            <div>1. Ouvrez cette page dans <b>Safari</b>.</div>
            <div className="row" style={{ gap: 4 }}>2. Touchez <IconShare /> <b>Partager</b>.</div>
            <div>3. Choisissez <b>« Sur l'écran d'accueil »</b>, puis <b>Ajouter</b>.</div>
            <div className="muted tiny">L'app s'ouvre ensuite en plein écran depuis son icône, comme une app native.</div>
          </div>
        </>
      )}

      <SectionTitle title="Historique" />
      <div className="card tight list">
        <div className="param">
          <div className="grow"><div className="label">Exporter tout l'historique</div><div className="hint">Trades, décisions et tokens détectés. Aucune clé dans le fichier.</div></div>
          <button className="btn sm" onClick={exportHistory}>Exporter</button>
        </div>
      </div>

      <SectionTitle title="À propos" />
      <div className="card tiny muted col">
        <div>MEME SNIPER · {desktop ? `app PC v${desktop.version}` : 'web app v1.4'}</div>
        <div>Toutes les données (réglages, historique, wallet chiffré) restent {desktop ? 'sur ce PC' : 'dans le stockage de ce navigateur'}. Rien n'est envoyé à un serveur, sauf les requêtes de marché et de sécurité (DexScreener, Jupiter, RugCheck, avec les adresses des tokens) et, si vous l'ajoutez, vers votre RPC Solana.</div>
        <div>Les données simulées sont toujours étiquetées SIMULÉ et ne sont jamais présentées comme réelles.</div>
      </div>

      </div>
      </div>
      {sheet === 'import' && <ImportWalletSheet onClose={() => setSheet(undefined)} />}
      {sheet === 'risk' && <RiskSheet onClose={() => setSheet(undefined)} />}
      {sheet === 'unlock' && <UnlockSheet onClose={() => setSheet(undefined)} />}
    </div>
  );
}

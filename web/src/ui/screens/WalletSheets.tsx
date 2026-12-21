import { useState } from 'react';
import { previewInput, previewMinimum, previewOutput, type LiveOrderPreview } from '../../app/live';
import { useStore } from '../../app/store';
import { fmtCompact, fmtSol, shortAddress } from '../../core/format';
import type { SolanaKeypair } from '../../wallet/keypair';
import { MIN_PASSWORD_LENGTH } from '../../wallet/vault';
import { IconLock } from '../components/icons';
import { KV, Sheet } from '../components/ui';

/** Asks for the wallet password and unlocks the signing session. */
export function UnlockSheet({ onClose, onUnlocked, reason }: { onClose: () => void; onUnlocked?: () => void; reason?: string }) {
  const s = useStore();
  const [pw, setPw] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const submit = async () => {
    setBusy(true);
    setError(undefined);
    try {
      await s.live.unlock(pw);
      setPw('');
      onUnlocked?.();
      onClose();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Sheet title="Déverrouiller le wallet" onClose={onClose}>
      <div className="small muted">{reason ?? 'Le wallet reste déverrouillé'} pendant {s.settings.live.sessionMinutes} minutes, puis se verrouille tout seul.</div>
      <div className="addr">{s.live.address}</div>
      <form onSubmit={(e) => { e.preventDefault(); void submit(); }} className="col">
        <input type="password" autoComplete="current-password" placeholder="Mot de passe du wallet" value={pw} onChange={(e) => setPw(e.target.value)} autoFocus />
        {error && <div className="err">{error}</div>}
        <button className="btn green block" disabled={!pw || busy} type="submit">{busy ? <span className="spinner" /> : <IconLock />} Déverrouiller</button>
      </form>
    </Sheet>
  );
}

/** Shows a real-money quote and executes it after explicit confirmation. */
export function LiveConfirmSheet({ preview, onClose }: { preview: LiveOrderPreview; onClose: () => void }) {
  const s = useStore();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [done, setDone] = useState<string>();
  const [unlocking, setUnlocking] = useState(false);
  const buy = preview.side === 'buy';
  const sym = preview.token.symbol;

  const run = async () => {
    if (!s.live.isUnlocked) return setUnlocking(true);
    setBusy(true);
    setError(undefined);
    try {
      const t = await s.liveExecute(preview);
      setDone(t.txSignature);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Sheet title={`${buy ? 'Acheter' : 'Vendre'} ${sym} · ARGENT RÉEL`} onClose={busy ? () => {} : onClose}>
        <div className="banner red"><span><b>Transaction réelle et irréversible</b> sur le mainnet Solana, depuis votre wallet {shortAddress(s.live.address ?? '')}.</span></div>
        <div className="card">
          <KV k="Vous payez" v={buy ? `${fmtSol(previewInput(preview), 4)} SOL` : `${fmtCompact(previewInput(preview))} ${sym}`} />
          <KV k="Vous recevez (estim.)" v={buy ? `${fmtCompact(previewOutput(preview))} ${sym}` : `${fmtSol(previewOutput(preview), 4)} SOL`} />
          <KV k="Minimum garanti" v={buy ? `${fmtCompact(previewMinimum(preview))} ${sym}` : `${fmtSol(previewMinimum(preview), 4)} SOL`} />
          <KV k="Impact prix" v={<span style={{ color: preview.quote.priceImpactPercent > 2 ? 'var(--amber)' : undefined }}>{preview.quote.priceImpactPercent.toFixed(2)} %</span>} />
          <KV k="Slippage toléré" v={`${(preview.quote.slippageBps / 100).toFixed(2)} %`} />
          <KV k="Frais de priorité max" v={`${fmtSol(s.settings.live.maxPriorityFeeLamports / 1e9, 4)} SOL`} />
        </div>
        <div className="tiny muted">Route calculée par Jupiter, transaction signée dans ce navigateur. Les memecoins peuvent tomber à zéro en quelques secondes.</div>
        {s.live.status && <div className="row small"><span className="spinner" /> {s.live.status}</div>}
        {error && <div className="err">{error}</div>}
        {done ? (
          <>
            <div className="ok">Transaction confirmée.</div>
            <a className="link" href={`https://solscan.io/tx/${done}`} target="_blank" rel="noreferrer">Voir sur Solscan ↗</a>
            <button className="btn block" onClick={onClose}>Fermer</button>
          </>
        ) : (
          <button className={`btn block ${buy ? 'green' : 'red'}`} style={{ height: 52 }} disabled={busy} onClick={run}>
            {busy ? <span className="spinner" /> : !s.live.isUnlocked ? <IconLock /> : null}
            {busy ? 'En cours…' : `${s.live.isUnlocked ? '' : 'Déverrouiller et '}${buy ? 'acheter' : 'vendre'} pour de vrai`}
          </button>
        )}
      </Sheet>
      {unlocking && <UnlockSheet reason="Pour signer cet ordre, le wallet reste déverrouillé" onClose={() => setUnlocking(false)} onUnlocked={() => void run()} />}
    </>
  );
}

/** Import: paste a key or phrase, check the address, choose a password. */
export function ImportWalletSheet({ onClose }: { onClose: () => void }) {
  const s = useStore();
  const [input, setInput] = useState('');
  const [passphrase, setPassphrase] = useState('');
  const [account, setAccount] = useState(0);
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [kp, setKp] = useState<SolanaKeypair>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const isPhrase = input.trim().split(/\s+/).length > 1 && !input.trim().startsWith('[');

  const check = () => {
    setError(undefined);
    try {
      setKp(s.live.preview(input, passphrase, account));
    } catch (e) {
      setKp(undefined);
      setError((e as Error).message);
    }
  };

  const save = async () => {
    if (!kp) return;
    if (pw.length < MIN_PASSWORD_LENGTH) return setError(`Le mot de passe doit faire au moins ${MIN_PASSWORD_LENGTH} caractères.`);
    if (pw !== pw2) return setError('Les deux mots de passe ne correspondent pas.');
    setBusy(true);
    try {
      await s.live.importWallet(kp, pw);
      setInput('');
      setPw('');
      setPw2('');
      void s.live.refreshBalances();
      s.notify('live', 'Wallet importé', `${shortAddress(kp.address)} · chiffré sur cet appareil`);
      onClose();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet title="Importer un wallet" onClose={onClose} full>
      <div className="banner amber">Utilisez un wallet dédié au trading, avec seulement ce que vous acceptez de perdre. Ne réutilisez jamais votre wallet principal.</div>
      <div className="micro">Clé privée ou phrase de récupération</div>
      <textarea rows={4} placeholder="Clé base58 (Phantom › Exporter la clé privée), tableau JSON id.json, ou 12/24 mots" value={input}
        onChange={(e) => { setInput(e.target.value); setKp(undefined); setError(undefined); }} autoCapitalize="off" autoCorrect="off" spellCheck={false} />
      {isPhrase && (
        <div className="grid2">
          <input placeholder="Passphrase BIP-39 (optionnel)" value={passphrase} onChange={(e) => { setPassphrase(e.target.value); setKp(undefined); }} autoCapitalize="off" />
          <input inputMode="numeric" placeholder="Compte n°" value={String(account)} onChange={(e) => { setAccount(Math.max(0, Math.floor(Number(e.target.value) || 0))); setKp(undefined); }} />
        </div>
      )}
      <button className="btn block" disabled={!input.trim()} onClick={check}>Vérifier l'adresse</button>
      {kp && (
        <div className="card">
          <div className="micro">Adresse du wallet</div>
          <div className="addr" style={{ marginTop: 4 }}>{kp.address}</div>
          <div className="tiny muted" style={{ marginTop: 6 }}>Vérifiez qu'elle correspond à celle affichée dans votre wallet{isPhrase ? ` (chemin m/44'/501'/${account}'/0', comme Phantom)` : ''}.</div>
        </div>
      )}
      {kp && (
        <>
          <div className="micro">Mot de passe de chiffrement</div>
          <div className="tiny muted">La clé est chiffrée (AES-256) avec ce mot de passe et ne quitte jamais cet appareil. Il sera demandé pour chaque session de trading. S'il est perdu, réimportez la clé.</div>
          <input type="password" autoComplete="new-password" placeholder={`Mot de passe (${MIN_PASSWORD_LENGTH} caractères min.)`} value={pw} onChange={(e) => setPw(e.target.value)} />
          <input type="password" autoComplete="new-password" placeholder="Confirmer le mot de passe" value={pw2} onChange={(e) => setPw2(e.target.value)} />
          <button className="btn green block" disabled={busy || !pw || !pw2} onClick={save}>{busy ? <span className="spinner" /> : <IconLock />} Chiffrer et enregistrer</button>
        </>
      )}
      {error && <div className="err">{error}</div>}
    </Sheet>
  );
}

export function RiskSheet({ onClose }: { onClose: () => void }) {
  const s = useStore();
  const [checks, setChecks] = useState([false, false, false]);
  const items = [
    "Les ordres en mode réel envoient de vrais SOL depuis mon wallet. Ils sont irréversibles.",
    "Les memecoins peuvent perdre 100 % de leur valeur en quelques secondes (rug pull, honeypot).",
    "Ce logiciel est fourni sans garantie. Je n'utilise qu'un montant que j'accepte de perdre.",
  ];
  return (
    <Sheet title="Avant le trading réel" onClose={onClose}>
      {items.map((t, i) => (
        <button key={i} className="row" style={{ textAlign: 'left', alignItems: 'flex-start' }} onClick={() => setChecks((c) => c.map((v, j) => (j === i ? !v : v)))}>
          <span className={`toggle ${checks[i] ? 'on' : ''}`} style={{ transform: 'scale(0.8)' }} />
          <span className="small">{t}</span>
        </button>
      ))}
      <button className="btn red block" disabled={!checks.every(Boolean)} onClick={() => { s.updateSettings((x) => { x.live.riskAcknowledged = true; x.live.isEnabled = true; }); void s.live.refreshBalances(); onClose(); }}>
        J'ai compris, activer le trading réel
      </button>
    </Sheet>
  );
}

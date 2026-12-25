import { useState } from 'react';
import { useStore } from '../../app/store';
import { fmtDateTime } from '../../core/format';
import { Sheet } from './ui';

/** Emergency stop: always one touch away, confirmed once. */
export function EmergencyButton({ className = 'btn block ghost-red', label = 'ARRÊT D’URGENCE' }: { className?: string; label?: string }) {
  const s = useStore();
  const [open, setOpen] = useState(false);
  const real = s.live.ledger.openPositions.length;
  const paper = s.paper.state.ledger.openPositions.length;
  if (s.halt) return (
    <div className="card danger col">
      <div className="bold down">Arrêt d’urgence actif</div>
      <div className="tiny muted">Depuis {fmtDateTime(s.halt.at)}. Aucun achat n’est possible, même après un redémarrage.{s.sellingAll ? ' Vente des positions en cours…' : ''}</div>
      <div className="row">
        {real + paper > 0 && <button className="btn sm ghost-red" disabled={s.sellingAll} onClick={() => void s.sellEverything()}>Tout vendre</button>}
        <button className="btn sm" disabled={s.sellingAll} onClick={() => s.resume()}>Lever l’arrêt</button>
      </div>
    </div>
  );
  return (
    <>
      <button className={className} onClick={() => setOpen(true)}>{label}</button>
      {open && (
        <Sheet title="Arrêt d’urgence" onClose={() => setOpen(false)}>
          <div className="small muted">Le bot s’arrête tout de suite et plus aucun achat n’est possible jusqu’à ce que vous leviez l’arrêt.</div>
          <button className="btn block red" style={{ height: 50 }} onClick={() => { s.emergencyStop(false); setOpen(false); }}>Tout arrêter, garder mes positions</button>
          <button className="btn block ghost-red" style={{ height: 50 }} disabled={real + paper === 0} onClick={() => { s.emergencyStop(true); setOpen(false); }}>
            Tout arrêter et tout vendre{real + paper ? ` (${[paper && `${paper} paper`, real && `${real} RÉEL`].filter(Boolean).join(' + ')})` : ''}
          </button>
          {real > 0 && <div className="tiny down">Vos {real} positions réelles seront vendues au prix du marché, quel que soit l’impact.{s.live.isUnlocked ? '' : ' Le wallet est verrouillé : déverrouillez-le d’abord, sinon elles ne pourront pas être vendues.'}</div>}
        </Sheet>
      )}
    </>
  );
}

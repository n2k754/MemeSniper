import { useEffect, useState, type ReactNode } from 'react';
import { fmtPercent, fmtSignedSol } from '../../core/format';
import type { RiskLevel } from '../../core/risk';
import { riskTitle } from '../../core/risk';
import type { DataSource, Token, TradingMode } from '../../core/types';
import { IconClose } from './icons';

export const Logo = () => (
  <div className="logo">
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#00E599" strokeWidth="2.2"><circle cx="12" cy="12" r="8" /><path d="M12 2v5M12 17v5M2 12h5M17 12h5" /><circle cx="12" cy="12" r="2" fill="#FF465C" stroke="none" /></svg>
    <div>MEME<span>SNIPER</span></div>
  </div>
);

export const pnlClass = (v: number) => (v > 1e-9 ? 'up' : v < -1e-9 ? 'down' : 'flat');

export function Pnl({ value, decimals = 3, unit = ' SOL', className = '' }: { value: number; decimals?: number; unit?: string; className?: string }) {
  return <span className={`num ${pnlClass(value)} ${className}`}>{fmtSignedSol(value, decimals)}{unit}</span>;
}

export function Pct({ value, decimals = 1, className = '' }: { value: number; decimals?: number; className?: string }) {
  return <span className={`num ${pnlClass(value)} ${className}`}>{fmtPercent(value, decimals)}</span>;
}

export function Tag({ color, children }: { color: 'green' | 'red' | 'amber' | 'blue' | 'purple' | 'gray'; children: ReactNode }) {
  return <span className={`tag ${color}`}>{children}</span>;
}

export const SourceTag = ({ source }: { source: DataSource }) =>
  source === 'simulated' ? <Tag color="amber">SIMULÉ</Tag> : <Tag color="blue"><span className="dot pulse" /> LIVE</Tag>;

export const ModeTag = ({ mode }: { mode: TradingMode }) =>
  mode === 'paper' ? <Tag color="purple">PAPER</Tag> : <Tag color="red">RÉEL</Tag>;

export const RiskTag = ({ level }: { level: RiskLevel }) => (
  <Tag color={level === 'low' ? 'green' : level === 'medium' ? 'amber' : level === 'high' ? 'red' : 'gray'}>{riskTitle[level]}</Tag>
);

const avatarColors = ['#00E599', '#4C8DFF', '#9B7BFF', '#FFB547', '#FF465C', '#38D9F5', '#F97AD8'];

export function TokenAvatar({ token, size = 38 }: { token: Pick<Token, 'symbol' | 'address'> & { imageUrl?: string }; size?: number }) {
  const [failed, setFailed] = useState(false);
  let h = 0;
  for (const c of token.address) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  const color = avatarColors[h % avatarColors.length];
  return (
    <div className="avatar" style={{ width: size, height: size, background: `${color}22`, color, border: `1px solid ${color}55` }}>
      {token.imageUrl && !failed ? <img src={token.imageUrl} alt="" loading="lazy" onError={() => setFailed(true)} /> : token.symbol.slice(0, 2)}
    </div>
  );
}

export function Stat({ label, value, sub, className = '' }: { label: string; value: ReactNode; sub?: ReactNode; className?: string }) {
  return (
    <div className={`stat ${className}`}>
      <div className="micro">{label}</div>
      <div className="v num ellipsis">{value}</div>
      {sub !== undefined && <div className="s num ellipsis">{sub}</div>}
    </div>
  );
}

export function SectionTitle({ title, right }: { title: string; right?: ReactNode }) {
  return (
    <div className="section-title">
      <span className="micro">{title}</span>
      {right}
    </div>
  );
}

export function Toggle({ on, onChange, red, label }: { on: boolean; onChange: (v: boolean) => void; red?: boolean; label: string }) {
  return <button role="switch" aria-checked={on} aria-label={label} className={`toggle ${on ? 'on' : ''} ${red ? 'red' : ''}`} onClick={() => onChange(!on)} />;
}

export function ToggleRow({ label, hint, on, onChange, red }: { label: string; hint?: string; on: boolean; onChange: (v: boolean) => void; red?: boolean }) {
  return (
    <div className="param">
      <div className="grow">
        <div className="label">{label}</div>
        {hint && <div className="hint">{hint}</div>}
      </div>
      <Toggle on={on} onChange={onChange} red={red} label={label} />
    </div>
  );
}

/** Numeric parameter. Commits on blur or Enter; invalid input reverts. */
export function NumberRow({ label, hint, value, unit, min = 0, max = Number.MAX_SAFE_INTEGER, step, integer, onChange }: {
  label: string; hint?: string; value: number; unit?: string; min?: number; max?: number; step?: number; integer?: boolean; onChange: (v: number) => void;
}) {
  const [text, setText] = useState(String(value));
  const [focused, setFocused] = useState(false);
  useEffect(() => {
    if (!focused) setText(String(value));
  }, [value, focused]);
  const commit = () => {
    setFocused(false);
    const v = Number(text.replace(',', '.'));
    if (text.trim() === '' || !Number.isFinite(v)) return setText(String(value));
    const clamped = Math.min(max, Math.max(min, integer ? Math.round(v) : v));
    setText(String(clamped));
    if (clamped !== value) onChange(clamped);
  };
  return (
    <div className="param">
      <div className="grow">
        <div className="label">{label}</div>
        {hint && <div className="hint">{hint}</div>}
      </div>
      <input
        inputMode="decimal"
        value={text}
        step={step}
        aria-label={label}
        onFocus={(e) => { setFocused(true); e.currentTarget.select(); }}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => e.key === 'Enter' && (e.currentTarget as HTMLInputElement).blur()}
      />
      {unit !== undefined && <span className="unit">{unit}</span>}
    </div>
  );
}

export function Segmented<T extends string>({ value, options, onChange }: { value: T; options: { value: T; label: ReactNode; color?: 'red' | 'green' }[]; onChange: (v: T) => void }) {
  return (
    <div className="seg">
      {options.map((o) => (
        <button key={o.value} className={`${o.value === value ? 'on' : ''} ${o.color ?? ''}`} onClick={() => onChange(o.value)}>{o.label}</button>
      ))}
    </div>
  );
}

export function Sheet({ title, onClose, children, full, right }: { title: ReactNode; onClose: () => void; children: ReactNode; full?: boolean; right?: ReactNode }) {
  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { document.body.style.overflow = prev; };
  }, []);
  return (
    <>
      <div className="sheet-backdrop" onClick={onClose} />
      <div className={`sheet ${full ? 'full' : ''}`} role="dialog">
        <div className="sheet-head">
          <h2 className="grow ellipsis">{title}</h2>
          {right}
          <button className="icon-btn" onClick={onClose} aria-label="Fermer"><IconClose /></button>
        </div>
        <div className="sheet-body">{children}</div>
      </div>
    </>
  );
}

export function Empty({ title, sub, children }: { title: string; sub?: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <div className="bold" style={{ color: 'var(--text)' }}>{title}</div>
      {sub && <div>{sub}</div>}
      {children}
    </div>
  );
}

export function KV({ k, v }: { k: ReactNode; v: ReactNode }) {
  return <div className="kv"><span>{k}</span><span>{v}</span></div>;
}

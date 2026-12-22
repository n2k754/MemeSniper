import { fmtAge, fmtCompact, fmtDuration, fmtPrice, fmtSol, fmtUsdCompact, fmtDateTime } from '../../core/format';
import { assessGem } from '../../core/gem';
import type { Position, Token, Trade } from '../../core/types';
import { entryPrice, exitPrice, reasonTitle, realizedPNLPercent, unrealizedPNL, unrealizedPNLPercent } from '../../core/types';
import { ModeTag, Pct, Pnl, SourceTag, TokenAvatar } from './ui';

export function TokenRow({ token, now, onClick, held, gem }: { token: Token; now: number; onClick: () => void; held?: boolean; gem?: boolean }) {
  return (
    <button className="token-row" onClick={onClick}>
      <TokenAvatar token={token} />
      <div className="grow">
        <div className="row" style={{ gap: 6 }}>
          <span className="bold ellipsis">{token.symbol}</span>
          <SourceTag source={token.source} />
          {held && <span className="tag green">DÉTENU</span>}
          {gem && <span className="tag purple">GEM {assessGem(token, now).score}</span>}
        </div>
        <div className="tiny muted num ellipsis" style={{ marginTop: 2 }}>
          {fmtAge(now - token.createdAt)} · MC {fmtUsdCompact(token.marketCapUSD)} · L {fmtUsdCompact(token.liquidityUSD)} · V {fmtUsdCompact(token.volume24hUSD)}
        </div>
      </div>
      <div className="right">
        <div className="num bold small">{fmtPrice(token.priceSOL)}</div>
        <div className="tiny"><Pct value={token.priceChange5m} /> <span className="dim">5m</span></div>
      </div>
    </button>
  );
}

export function PositionRow({ p, price, now, onClick, actions }: { p: Position; price: number; now: number; onClick?: () => void; actions?: React.ReactNode }) {
  const open = p.status === 'open';
  const pnl = open ? unrealizedPNL(p, price) : p.realizedPNLSOL;
  const pct = open ? unrealizedPNLPercent(p, price) : realizedPNLPercent(p);
  return (
    <div style={{ padding: '11px var(--pad)' }}>
      <button className="row" style={{ width: '100%', textAlign: 'left' }} onClick={onClick}>
        <TokenAvatar token={p.token} size={34} />
        <div className="grow">
          <div className="row" style={{ gap: 6 }}>
            <span className="bold ellipsis">{p.token.symbol}</span>
            <ModeTag mode={p.mode} />
            {p.gem && <span className="tag purple">GEM{open ? ` ×${(price / entryPrice(p)).toFixed(1)}` : ''}</span>}
            {!open && p.closeReason && <span className="tag gray">{reasonTitle[p.closeReason]}</span>}
          </div>
          <div className="tiny muted num ellipsis" style={{ marginTop: 2 }}>
            {open
              ? `${fmtCompact(p.quantity)} tokens · entrée ${fmtPrice(entryPrice(p))} · ${fmtDuration(now - p.openedAt)}`
              : `entrée ${fmtPrice(entryPrice(p))} → sortie ${fmtPrice(exitPrice(p) ?? 0)} · ${fmtDuration((p.closedAt ?? now) - p.openedAt)}`}
          </div>
        </div>
        <div className="right">
          <Pnl value={pnl} className="small bold" />
          <div className="tiny"><Pct value={pct} /></div>
        </div>
      </button>
      {open && (
        <div className="tiny muted num" style={{ marginTop: 6, display: 'flex', justifyContent: 'space-between' }}>
          <span>Investi {fmtSol(p.costBasisSOL)} SOL</span>
          <span>Valeur {fmtSol(p.quantity * price)} SOL</span>
          <span>Prix {fmtPrice(price)}</span>
        </div>
      )}
      {open && p.gem && (
        <div className="tiny num" style={{ marginTop: 4, color: 'var(--purple)' }}>
          Score {p.gem.score}/100 · plus haut ×{(p.gem.peakPriceSOL / entryPrice(p)).toFixed(1)} · {p.gem.recovered ? 'mise récupérée, le reste est du bénéfice' : 'mise pas encore récupérée'}
        </div>
      )}
      {actions}
    </div>
  );
}

export function TradeRow({ t, onClick }: { t: Trade; onClick?: () => void }) {
  const buy = t.side === 'buy';
  return (
    <button className="row" style={{ width: '100%', textAlign: 'left', padding: '10px var(--pad)' }} onClick={onClick}>
      <span className={`tag ${buy ? 'green' : 'red'}`} style={{ width: 44, justifyContent: 'center' }}>{buy ? 'ACHAT' : 'VENTE'}</span>
      <div className="grow">
        <div className="row" style={{ gap: 6 }}>
          <span className="bold small">{t.token.symbol}</span>
          <ModeTag mode={t.mode} />
        </div>
        <div className="tiny muted num ellipsis">{fmtDateTime(t.timestamp)} · {reasonTitle[t.reason]} · @ {fmtPrice(t.fillPriceSOL)}</div>
      </div>
      <div className="right">
        <div className="num small bold">{buy ? '-' : '+'}{fmtSol(t.netSOL)} SOL</div>
        {t.realizedPNLSOL !== undefined && <div className="tiny"><Pnl value={t.realizedPNLSOL} /></div>}
      </div>
    </button>
  );
}

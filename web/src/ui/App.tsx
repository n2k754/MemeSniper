import { useEffect } from 'react';
import { useStore, type NoticeKind, type Tab } from '../app/store';
import { fmtDateTime, fmtDuration, fmtSol } from '../core/format';
import { IconBriefcase, IconGear, IconHome, IconRadar, IconTarget } from './components/icons';
import { Cockpit } from './cockpit/Cockpit';
import { Empty, Logo, Pnl, Sheet } from './components/ui';
import { Dashboard } from './screens/Dashboard';
import { Positions } from './screens/Positions';
import { Scanner } from './screens/Scanner';
import { Settings } from './screens/Settings';
import { Sniper } from './screens/Sniper';
import { TokenDetail } from './screens/TokenDetail';

const tabs: { id: Tab; label: string; icon: JSX.Element }[] = [
  { id: 'home', label: 'HOME', icon: <IconHome /> },
  { id: 'scanner', label: 'SCANNER', icon: <IconRadar /> },
  { id: 'sniper', label: 'SNIPER', icon: <IconTarget /> },
  { id: 'positions', label: 'POSITIONS', icon: <IconBriefcase /> },
  { id: 'settings', label: 'SETTINGS', icon: <IconGear /> },
];

const noticeColor: Record<NoticeKind, string> = {
  newToken: 'var(--blue)', opened: 'var(--green)', closed: 'var(--text2)', takeProfit: 'var(--green)', stopLoss: 'var(--red)',
  botStarted: 'var(--green)', botStopped: 'var(--amber)', dailyLimit: 'var(--amber)', error: 'var(--red)', live: 'var(--red)', gem: 'var(--purple)', emergency: 'var(--red)',
};

/** Sidebar footer, PC layout only. */
function NavStatus() {
  const s = useStore();
  const m = s.metrics();
  const running = s.bot.running;
  const live = s.bot.mode === 'live';
  return (
    <div className="nav-status">
      <div className="micro">Bot</div>
      <div className={`bold small ${running ? (live ? 'down' : 'up') : 'muted'}`}>{running ? `● ${live ? 'RÉEL' : 'PAPER'} · ${fmtDuration(Date.now() - s.bot.startedAt)}` : '○ Arrêté'}</div>
      <div className="micro" style={{ marginTop: 8 }}>Compte paper</div>
      <div className="num bold small">{fmtSol(m.totalValueSOL, 3)} SOL</div>
      <div className="tiny">Jour <Pnl value={m.dailyPNLSOL} /></div>
      {s.live.hasWallet && s.settings.live.isEnabled && <>
        <div className="micro" style={{ marginTop: 8 }}>Wallet réel</div>
        <div className="num bold small">{s.live.solBalance === undefined ? '—' : `${fmtSol(s.live.solBalance, 4)} SOL`}</div>
      </>}
    </div>
  );
}

export function App() {
  const s = useStore();
  const cockpit = s.settings.visual.home !== 'classic';

  useEffect(() => {
    document.documentElement.dataset.theme = s.settings.appearance.theme;
    document.documentElement.dataset.compact = String(s.settings.appearance.compact);
  }, [s.settings.appearance.theme, s.settings.appearance.compact]);

  return (
    <div className="app" data-cockpit={s.tab === 'home' && cockpit}>
      {s.tab === 'home' && (cockpit ? <Cockpit /> : <Dashboard />)}
      {s.tab === 'scanner' && <Scanner />}
      {s.tab === 'sniper' && <Sniper />}
      {s.tab === 'positions' && <Positions />}
      {s.tab === 'settings' && <Settings />}

      <nav className="nav">
        <div className="nav-brand"><Logo /></div>
        {tabs.map((t) => (
          <button key={t.id} className={s.tab === t.id ? 'on' : ''} onClick={() => s.setTab(t.id)} aria-label={t.label} title={t.label}>
            {t.icon}
            {t.label}
            {t.id === 'sniper' && s.bot.running && <span className={`live-dot ${s.bot.mode === 'live' ? 'red' : ''}`} />}
          </button>
        ))}
        <NavStatus />
      </nav>

      <div className="toasts">
        {s.toasts.map((n) => (
          <button key={n.id} className="toast" onClick={() => { s.dismissToast(n.id); if (n.tokenAddress) s.openToken(n.tokenAddress); }}>
            <span className="bar" style={{ background: noticeColor[n.kind] }} />
            <span className="grow" style={{ textAlign: 'left' }}>
              <div className="bold small">{n.title}</div>
              <div className="tiny muted">{n.message}</div>
            </span>
          </button>
        ))}
      </div>

      {s.storageWarning && <div className="toasts" style={{ top: 'auto', bottom: 'calc(var(--nav-h) + var(--sab) + 8px)' }}><div className="banner red">{s.storageWarning}</div></div>}

      {s.notificationsOpen && (
        <Sheet title="Notifications" full onClose={() => s.setNotificationsOpen(false)}
          right={s.notices.length > 0 && <button className="link" onClick={() => s.clearNotices()}>Effacer</button>}>
          <div className="card tight list">
            {s.notices.length === 0 ? <Empty title="Aucune notification" sub="Nouveaux tokens, entrées et sorties du bot, stop loss… apparaissent ici." /> :
              s.notices.map((n) => (
                <button key={n.id} className="notice" onClick={() => { if (n.tokenAddress) { s.setNotificationsOpen(false); s.openToken(n.tokenAddress); } }}>
                  <span className="dot" style={{ color: noticeColor[n.kind], marginTop: 6 }} />
                  <span className="grow">
                    <div className="row between"><span className="bold small">{n.title}</span><span className="tiny dim">{fmtDateTime(n.at)}</span></div>
                    <div className="tiny muted">{n.message}</div>
                  </span>
                </button>
              ))}
          </div>
        </Sheet>
      )}

      {s.tokenSheet && <TokenDetail key={s.tokenSheet} address={s.tokenSheet} onClose={() => s.openToken(undefined)} />}
    </div>
  );
}

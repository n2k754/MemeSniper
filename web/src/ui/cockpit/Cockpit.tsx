import { EmergencyButton } from '../components/Emergency';
import '@fontsource-variable/martian-mono/wdth.css';
import './cockpit.css';
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as RPointerEvent } from 'react';
import { desktop } from '../../app/desktop';
import { useStore } from '../../app/store';
import { fmtDuration, fmtPercent, fmtPrice, fmtSignedSol, fmtSol, fmtTime, shortAddress } from '../../core/format';
import { defaultVisual, type VisualSettings } from '../../core/settings';
import type { Position, TradingMode } from '../../core/types';
import { entryPrice, marketValue, reasonTitle, startOfDay, unrealizedPNL } from '../../core/types';
import { IconBell } from '../components/icons';
import { Logo } from '../components/ui';
import { UnlockSheet } from '../screens/WalletSheets';
import { heatCells, realizedCurve, stageOf, winStreak } from './data';
import { ParticleEngine } from './engine';
import { Performance } from './Performance';
import { engineLook, paletteOf, palettes, points, toRGB, tools } from './look';
import { normalizeSeries, shapes } from './shapes';
import { playResult } from './sound';

const RED = toRGB('#ff465c');
const LABEL_SLOTS = ['tl', 'tr', 'br', 'bl'] as const;
const STEPS = ['Recherche', 'Achat → vente', 'Gem gardé'];

interface Result {
  key: string;
  pnlSOL: number;
  text: string;
  replay: boolean;
}

/** Picks a stable particle for a position. Low indexes are always simulated. */
function anchorOf(id: string) {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  return h % 1200;
}

const usd = (v: number, signed = false) =>
  `${v < 0 ? '-' : signed && v > 0 ? '+' : ''}$${Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export function Cockpit() {
  const s = useStore();
  const now = Date.now();
  const v = s.settings.visual;
  const palette = paletteOf(v);
  const set = useCallback((fn: (x: VisualSettings) => void) => s.updateSettings((x) => fn(x.visual)), [s]);

  // Paper or real money: never mixed on this screen.
  const hasLive = s.settings.live.isEnabled && s.live.hasWallet;
  const [chosen, setChosen] = useState<TradingMode>(s.bot.running ? s.bot.mode : 'paper');
  const mode: TradingMode = s.bot.running ? s.bot.mode : hasLive ? chosen : 'paper';
  const live = mode === 'live';
  const ledger = live ? s.live.ledger : s.paper.state.ledger;
  const open = ledger.openPositions;
  const closed = ledger.closedPositions;
  const m = s.metrics(now);
  const priceOf = (p: Position) => s.priceOf(p);
  const equity = live ? (s.live.solBalance === undefined ? undefined : s.live.solBalance + open.reduce((x, p) => x + marketValue(p, priceOf(p)), 0)) : m.totalValueSOL;
  const today = live ? ledger.realizedPNLSince(startOfDay(now)) : m.dailyPNLSOL;
  const wins = closed.filter((p) => p.realizedPNLSOL > 0).length;
  const winRate = closed.length ? (wins / closed.length) * 100 : undefined;
  const inUsd = v.currency !== 'sol';
  const rate = s.market.solPriceUSD;
  const money = (sol: number, signed = false) => (inUsd ? usd(sol * rate, signed) : `${signed ? fmtSignedSol(sol, 4) : fmtSol(sol, 4)} SOL`);

  const [custom, setCustom] = useState(false);
  const [focus, setFocus] = useState(false);
  const [paused, setPaused] = useState(false);
  const [unlock, setUnlock] = useState(false);
  const [result, setResult] = useState<Result>();
  const [glError, setGlError] = useState<string>();

  // Particles

  const canvas = useRef<HTMLCanvasElement>(null);
  const engine = useRef<ParticleEngine | undefined>(undefined);
  const labels = useRef(new Map<string, { box: HTMLElement | null; line: SVGLineElement | null; dot: SVGRectElement | null }>());

  useEffect(() => {
    const el = canvas.current!;
    let e: ParticleEngine;
    try {
      e = new ParticleEngine(el, engineLook(s.settings.visual));
    } catch (err) {
      setGlError((err as Error).message);
      return;
    }
    engine.current = e;
    e.onFrame = () => {
      for (const [id, l] of labels.current) {
        if (!l.box || !l.line || !l.dot) continue;
        // Small screens only have room for two labels.
        const hidden = l.box.offsetParent === null;
        l.line.style.display = l.dot.style.display = hidden ? 'none' : '';
        if (hidden) continue;
        const [x, y] = e.project(anchorOf(id));
        const left = l.box.offsetLeft, right = left + l.box.offsetWidth;
        l.line.setAttribute('x1', String(x));
        l.line.setAttribute('y1', String(y));
        l.line.setAttribute('x2', String(x < left ? left : x > right ? right : (left + right) / 2));
        l.line.setAttribute('y2', String(l.box.offsetTop + l.box.offsetHeight / 2));
        l.dot.setAttribute('x', String(x - 5));
        l.dot.setAttribute('y', String(y - 5));
      }
    };
    e.start();
    // The bot keeps running in a minimized PC window, the drawing does not have to.
    const off = desktop?.onVisible?.((visible) => (visible ? e.start() : e.stop()));
    let saveZoom: ReturnType<typeof setTimeout> | undefined;
    const wheel = (ev: WheelEvent) => {
      ev.preventDefault();
      e.look.zoom = Math.min(2.5, Math.max(0.4, e.look.zoom * Math.exp(-ev.deltaY * 0.001)));
      clearTimeout(saveZoom);
      saveZoom = setTimeout(() => set((x) => { x.zoom = Math.round(e.look.zoom * 100) / 100; }), 300);
    };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => {
      off?.();
      clearTimeout(saveZoom);
      el.removeEventListener('wheel', wheel);
      e.destroy();
      engine.current = undefined;
    };
  }, [s, set]);

  const visualKey = JSON.stringify(v);
  useEffect(() => {
    if (engine.current) engine.current.look = engineLook(s.settings.visual);
  }, [visualKey, s]);
  useEffect(() => {
    if (engine.current) engine.current.paused = paused;
  }, [paused]);

  // The "Marché" shape draws the real chart of the token being traded, else the strongest mover.
  const movers = useMemo(() => {
    const held = new Set(open.map((p) => p.token.address));
    return [...s.market.tokens]
      .sort((a, b) => Number(held.has(b.address)) - Number(held.has(a.address)) || b.priceChange5m - a.priceChange5m)
      .slice(0, 9)
      .map((t) => ({ t, held: held.has(t.address), spark: normalizeSeries(s.market.history(t.address).slice(-300).map((h) => h.priceSOL), 40) }));
  }, [s.version, mode]); // eslint-disable-line react-hooks/exhaustive-deps
  const subject = movers[0]?.t;
  useEffect(() => {
    if (v.shape === 'marche' && subject) engine.current?.setSeries(normalizeSeries(s.market.history(subject.address).slice(-900).map((h) => h.priceSOL)));
  }, [s.version, v.shape, subject, s]);

  const nextLook = useCallback(() => {
    set((x) => {
      x.shape = shapes[(shapes.findIndex((k) => k.id === x.shape) + 1) % shapes.length].id;
      if (x.palette !== 'perso') x.palette = palettes[(palettes.findIndex((k) => k.id === x.palette) + 1) % palettes.length].id;
    });
  }, [set]);
  useEffect(() => {
    if (!v.auto) return;
    const id = setInterval(nextLook, Math.max(5, v.autoSeconds) * 1000);
    return () => clearInterval(id);
  }, [v.auto, v.autoSeconds, nextLook]);

  // Results: every sale recorded in the ledger, gains and losses alike

  const show = useCallback((r: Result, percent: number) => {
    const cfg = s.settings.visual;
    const e = engine.current;
    const strength = 1.1 + Math.min(2.2, Math.abs(percent) / 25);
    if (r.pnlSOL > 0) e?.burst(strength, toRGB(paletteOf(cfg).colors[2]));
    else e?.sink(strength, RED);
    if (cfg.sound) playResult(r.pnlSOL > 0);
    if (cfg.showGains) setResult(r);
  }, [s]);

  const describe = (tradeIds: string[], replay: boolean): [Result, number] | undefined => {
    const list = ledger.trades.filter((t) => tradeIds.includes(t.id));
    const last = list[list.length - 1];
    if (!last) return undefined;
    const pnl = list.reduce((x, t) => x + (t.realizedPNLSOL ?? 0), 0);
    const cost = list.reduce((x, t) => x + t.netSOL - (t.realizedPNLSOL ?? 0), 0);
    const p = ledger.position(last.positionId);
    const text = list.length > 1 ? `${list.length} ventes` : `${reasonTitle[last.reason]} · ${last.token.symbol}${p ? ` · ${fmtDuration(last.timestamp - p.openedAt)}` : ''}`;
    return [{ key: last.id + (replay ? now : ''), pnlSOL: pnl, text, replay }, cost > 0 ? (pnl / cost) * 100 : 0];
  };

  const seen = useRef<{ mode: TradingMode; count: number }>({ mode, count: ledger.trades.length });
  useEffect(() => {
    const prev = seen.current;
    const count = ledger.trades.length;
    seen.current = { mode, count };
    if (prev.mode !== mode || count <= prev.count) return;
    const sells = ledger.trades.slice(prev.count).filter((t) => t.side === 'sell').map((t) => t.id);
    const d = sells.length ? describe(sells, false) : undefined;
    if (!d) return;
    show(...d);
    if (s.settings.visual.auto) nextLook();
  }, [s.version, mode]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!result) return;
    const id = setTimeout(() => setResult(undefined), 3200);
    return () => clearTimeout(id);
  }, [result]);

  const lastSell = [...ledger.trades].reverse().find((t) => t.side === 'sell');
  const replay = () => {
    const d = lastSell && describe([lastSell.id], true);
    if (d) show(...d);
  };

  // Full view: only the sculpture and the results

  useEffect(() => {
    const root = document.documentElement;
    if (!focus) return;
    root.dataset.focus = 'true';
    root.requestFullscreen?.().catch(() => {});
    const key = (e: KeyboardEvent) => e.key === 'Escape' && setFocus(false);
    const change = () => !document.fullscreenElement && setFocus(false);
    window.addEventListener('keydown', key);
    document.addEventListener('fullscreenchange', change);
    return () => {
      delete root.dataset.focus;
      window.removeEventListener('keydown', key);
      document.removeEventListener('fullscreenchange', change);
      if (document.fullscreenElement) void document.exitFullscreen();
    };
  }, [focus]);

  // Pointer

  const at = (e: RPointerEvent) => {
    const r = canvas.current!.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top] as const;
  };
  // Two fingers zoom. The first finger stops acting on the particles meanwhile.
  const fingers = useRef(new Map<number, readonly [number, number]>());
  const spread = useRef(0);
  const span = () => {
    const [a, b] = [...fingers.current.values()];
    return Math.max(20, Math.hypot(a[0] - b[0], a[1] - b[1]));
  };
  const down = (e: RPointerEvent) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    const p = at(e);
    fingers.current.set(e.pointerId, p);
    if (fingers.current.size === 2) {
      engine.current?.pointerLeave();
      spread.current = span();
    } else if (fingers.current.size === 1) engine.current?.pointerDown(...p);
  };
  const move = (e: RPointerEvent) => {
    const p = at(e);
    if (fingers.current.has(e.pointerId)) fingers.current.set(e.pointerId, p);
    if (!spread.current) return engine.current?.pointerMove(...p);
    if (fingers.current.size < 2 || !engine.current) return;
    const now = span();
    const look = engine.current.look;
    look.zoom = Math.min(2.5, Math.max(0.4, (look.zoom * now) / spread.current));
    spread.current = now;
  };
  const up = (e: RPointerEvent) => {
    fingers.current.delete(e.pointerId);
    if (spread.current) {
      if (fingers.current.size) return;
      spread.current = 0;
      const zoom = Math.round((engine.current?.look.zoom ?? v.zoom) * 100) / 100;
      set((x) => { x.zoom = zoom; });
    } else release();
    // A finger leaves no pointer behind, unlike a mouse.
    if (e.pointerType !== 'mouse') engine.current?.pointerLeave();
  };
  const release = () => {
    const e = engine.current;
    if (!e) return;
    e.pointerUp();
    if (e.look.tool === 'move' && (e.look.offsetX !== v.offsetX || e.look.offsetY !== v.offsetY)) {
      const { offsetX, offsetY } = e.look;
      set((x) => { x.offsetX = offsetX; x.offsetY = offsetY; });
    }
  };

  const toggleBot = () => {
    if (s.bot.running) return s.stopBot();
    const why = s.botStartBlocker(mode);
    if (!why) return s.startBot(mode);
    if (why.startsWith('Déverrouillez')) return setUnlock(true);
    s.startBot(mode); // shows the reason
    s.setTab('sniper');
  };

  const stage = stageOf(open, priceOf, s.settings.strategy,
    live ? { ...s.settings.execution, feeSOL: s.live.maxNetworkFeeSOL } : s.settings.execution, s.bot.running);
  const cells = heatCells(closed, 96);
  const curve = live ? realizedCurve(ledger) : s.paper.state.equityHistory.map((e) => ({ t: e.t, v: e.equitySOL }));
  const tool = tools.find((t) => t.id === v.tool) ?? tools[0];
  const tagged = v.showLabels ? open.slice(-4).reverse() : [];

  return (
    <div className="ck" style={{ '--acc': palette.accent } as CSSProperties} data-custom={custom}>
      <header className="ck-top">
        <div className="ck-brand"><Logo /></div>
        <span className={`ck-flag ${live ? 'real' : ''}`}>{live ? 'Argent réel' : 'SOL virtuels'}</span>
        {s.market.source === 'simulated' && <span className="ck-flag soft">Marché simulé</span>}
        <div className="ck-kpi big"><span>Compte</span><b>{equity === undefined ? '—' : money(equity)}</b></div>
        <div className="ck-kpi"><span>{live ? 'Réalisé aujourd’hui' : 'Aujourd’hui'}</span><b className={today > 1e-9 ? 'up' : today < -1e-9 ? 'down' : ''}>{money(today, true)}</b></div>
        <div className="ck-kpi minor"><span>Réussite</span><b>{winRate === undefined ? '—' : `${winRate.toFixed(1)} %`}</b></div>
        <div className="ck-kpi minor"><span>Gains de suite</span><b>{winStreak(closed)}</b></div>
        <div className="ck-top-end">
          {hasLive && !s.bot.running && (
            <div className="ck-switch">
              <button className={mode === 'paper' ? 'on' : ''} onClick={() => setChosen('paper')}>Paper</button>
              <button className={live ? 'on real' : ''} onClick={() => setChosen('live')}>Réel</button>
            </div>
          )}
          <button className={`ck-run ${s.bot.running ? 'stop' : live ? 'real' : ''}`} onClick={toggleBot} aria-label={s.bot.running ? 'Arrêter le bot' : 'Démarrer le bot'}>
            {s.bot.running ? `Stop · ${fmtDuration(now - s.bot.startedAt)}` : live ? 'Démarrer en réel' : 'Démarrer'}
          </button>
          {s.halt ? <button className="ck-sos on" onClick={() => s.setTab('sniper')}>Arrêt actif</button>
            : <EmergencyButton className="ck-sos" label="Urgence" />}
          <button className="ck-bell" aria-label="Notifications" onClick={() => s.setNotificationsOpen(true)}>
            <IconBell />{s.unreadCount > 0 && <i>{s.unreadCount > 99 ? '99+' : s.unreadCount}</i>}
          </button>
        </div>
      </header>

      <section className="ck-stage">
        <canvas ref={canvas} className={`tool-${tool.id}`} aria-label="Sculpture de particules"
          onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}
          onPointerLeave={(e) => e.pointerType === 'mouse' && engine.current?.pointerLeave()} />
        {glError && <div className="ck-nogl">Les particules ne peuvent pas s'afficher sur cet appareil ({glError}). Le reste du tableau de bord fonctionne.</div>}

        <svg className="ck-lines" aria-hidden="true">
          {tagged.map((p) => (
            <g key={p.id}>
              <line ref={(el) => { ref(labels.current, p.id).line = el; }} />
              <rect width="10" height="10" ref={(el) => { ref(labels.current, p.id).dot = el; }} />
            </g>
          ))}
        </svg>
        {tagged.map((p, i) => {
          const pnl = unrealizedPNL(p, priceOf(p));
          return (
            <button key={p.id} className={`ck-label ${LABEL_SLOTS[i]}`} onClick={() => s.openToken(p.token.address)}
              ref={(el) => { if (el) ref(labels.current, p.id).box = el; else labels.current.delete(p.id); }}>
              <b>{p.token.symbol}{p.gem ? ` · gem ×${(priceOf(p) / entryPrice(p)).toFixed(1)}` : ''}</b>
              <span className={pnl >= 0 ? 'up' : 'down'}>{money(pnl, true)}</span>
            </button>
          );
        })}

        <div className="ck-shapes">
          {shapes.map((x) => <button key={x.id} className={x.id === v.shape ? 'on' : ''} onClick={() => set((y) => { y.shape = x.id; })}>{x.label}</button>)}
        </div>
        <div className="ck-actions">
          <button className={custom ? 'on' : ''} onClick={(e) => { e.currentTarget.closest('.ck')?.scrollTo(0, 0); setCustom(!custom); }}>Personnaliser</button>
          <button className={v.auto ? 'on' : ''} onClick={() => set((x) => { x.auto = !x.auto; })}>Auto</button>
          <button className={v.sound ? 'on' : ''} onClick={() => { if (!v.sound) playResult(true); set((x) => { x.sound = !x.sound; }); }}>Son</button>
          <button className={paused ? 'on' : ''} onClick={() => setPaused(!paused)}>Pause</button>
          <button onClick={replay} disabled={!lastSell} title="Rejoue l'animation de votre dernière vente">Revoir</button>
          <button className={focus ? 'on' : ''} onClick={() => { setCustom(false); setFocus(!focus); }}>{focus ? 'Quitter' : 'Plein écran'}</button>
        </div>

        <div className="ck-result" role="status">
          {result && (
            <div key={result.key} className={result.pnlSOL > 0 ? 'win' : 'loss'}>
              <strong>{money(result.pnlSOL, true)}</strong>
              <span>{result.replay ? 'Dernière vente · ' : ''}{result.text}{live ? '' : ' · paper'}</span>
            </div>
          )}
        </div>

        <div className="ck-tools">
          {tools.map((t) => <button key={t.id} className={t.id === tool.id ? 'on' : ''} title={t.hint} onClick={() => set((x) => { x.tool = t.id; })}>{t.label}</button>)}
          <em>{v.shape === 'marche' && subject ? `Courbe de ${subject.symbol}` : tool.hint}</em>
        </div>
      </section>
      {custom && <Customize v={v} set={set} onClose={() => setCustom(false)} />}

      <div className="ck-phase">
        {STEPS.map((label, i) => (
          <div key={label} className={i === stage.step ? 'on' : ''}>
            {i === stage.step && <i style={{ width: `${stage.progress * 100}%` }} />}
            <span>{label}</span>
          </div>
        ))}
        <p>{stage.detail}</p>
      </div>

      <section className="ck-panel ck-market">
        <h2>Marché <small>{s.market.source === 'simulated' ? 'prix fictifs' : 'DexScreener'}</small></h2>
        {movers.length === 0 && <div className="ck-none">{s.market.lastError ?? 'Chargement des prix…'}</div>}
        {movers.map(({ t, held, spark }) => (
          <button key={t.address} className={`ck-row ${held ? 'held' : ''}`} onClick={() => s.openToken(t.address)}>
            <b>{t.symbol}</b>
            <Spark points={spark} />
            <span className="ck-price">{fmtPrice(t.priceSOL)}</span>
            <span className={held ? '' : t.priceChange5m >= 0 ? 'up' : 'down'}>{fmtPercent(t.priceChange5m)}</span>
          </button>
        ))}
      </section>

      <section className="ck-panel ck-positions">
        <h2>Positions <small>{open.length} ouverte{open.length > 1 ? 's' : ''}</small></h2>
        {open.length === 0 && <div className="ck-none">Aucune position ouverte.</div>}
        {open.slice().reverse().slice(0, 8).map((p) => {
          const pnl = unrealizedPNL(p, priceOf(p));
          return (
            <button key={p.id} className="ck-row pos" onClick={() => s.openToken(p.token.address)}>
              <b>{p.token.symbol}{p.gem && <mark>GEM</mark>}</b>
              <span>{fmtDuration(now - p.openedAt)}</span>
              <span className={pnl >= 0 ? 'up' : 'down'}>{money(pnl, true)}</span>
            </button>
          );
        })}
      </section>

      <section className="ck-panel ck-equity">
        <h2>{live ? 'Résultats réalisés' : 'Valeur du compte'} <small>{curve.length ? money(curve[curve.length - 1].v, live) : ''}</small></h2>
        <Area points={curve} />
      </section>

      <section className="ck-panel ck-heat">
        <h2>{cells.length} derniers trades <small>{cells.filter((c) => c.win).length} gagnants</small></h2>
        {cells.length === 0 ? <div className="ck-none">Vos trades fermés s'affichent ici.</div> : (
          <div className="ck-cells">
            {cells.map((c) => <i key={c.id} title={c.title} className={c.win ? 'win' : 'loss'} style={{ opacity: c.level }} />)}
          </div>
        )}
      </section>

      <section className="ck-panel ck-log">
        <h2>Journal du bot</h2>
        {s.bot.log.length === 0 && <div className="ck-none">Démarrez le bot pour voir ses décisions.</div>}
        {s.bot.log.slice(0, 40).map((l) => (
          <div key={l.id} className="ck-line"><time>{fmtTime(l.at)}</time><span className={l.kind === 'error' || l.kind === 'emergency' ? 'down' : l.kind === 'gem' || l.kind === 'entry' ? 'acc' : ''}>{l.text}</span></div>
        ))}
      </section>

      <section className="ck-panel ck-trades">
        <h2>Derniers ordres</h2>
        {ledger.trades.length === 0 && <div className="ck-none">Aucun ordre.</div>}
        {ledger.trades.slice(-40).reverse().map((t) => (
          <button key={t.id} className="ck-row trade" onClick={() => s.openToken(t.token.address)} title={t.txSignature ? `tx ${shortAddress(t.txSignature)}` : undefined}>
            <time>{fmtTime(t.timestamp)}</time>
            <b>{t.token.symbol}</b>
            <span>{t.side === 'buy' ? 'achat' : reasonTitle[t.reason].toLowerCase()}</span>
            <span className={t.realizedPNLSOL === undefined ? '' : t.realizedPNLSOL >= 0 ? 'up' : 'down'}>{t.realizedPNLSOL === undefined ? money(t.netSOL) : money(t.realizedPNLSOL, true)}</span>
          </button>
        ))}
      </section>

      <Performance />

      {unlock && <UnlockSheet reason="Pour que le bot puisse signer, le wallet reste déverrouillé" onClose={() => setUnlock(false)} onUnlocked={() => { if (!s.bot.running && live) s.startBot('live'); }} />}
    </div>
  );
}

function ref(map: Map<string, { box: HTMLElement | null; line: SVGLineElement | null; dot: SVGRectElement | null }>, id: string) {
  let l = map.get(id);
  if (!l) map.set(id, (l = { box: null, line: null, dot: null }));
  return l;
}

function Spark({ points: p }: { points: number[] }) {
  if (p.length < 2) return <svg className="ck-spark" />;
  const d = p.map((y, i) => `${i ? 'L' : 'M'}${((i / (p.length - 1)) * 60).toFixed(1)} ${(15 - y * 14).toFixed(1)}`).join('');
  return <svg className="ck-spark" viewBox="0 0 60 16" preserveAspectRatio="none"><path d={d} /></svg>;
}

function Area({ points: p }: { points: { t: number; v: number }[] }) {
  if (p.length < 2) return <div className="ck-none">La courbe apparaît après les premiers trades.</div>;
  const step = Math.max(1, Math.ceil(p.length / 300));
  const q = p.filter((_, i) => i % step === 0 || i === p.length - 1);
  const lo = Math.min(...q.map((x) => x.v)), hi = Math.max(...q.map((x) => x.v));
  // By order, not by date: quiet hours would flatten everything else.
  const xy = q.map((x, i) => [(i / (q.length - 1)) * 100, hi > lo ? 95 - ((x.v - lo) / (hi - lo)) * 88 : 50] as const);
  const line = xy.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(2)} ${y.toFixed(2)}`).join('');
  const [ex, ey] = xy[xy.length - 1];
  return (
    <div className="ck-area">
      <svg viewBox="0 0 100 100" preserveAspectRatio="none">
        <path className="fill" d={`${line}L100 100L0 100Z`} />
        <path className="stroke" d={line} />
      </svg>
      <i style={{ left: `${ex}%`, top: `${ey}%` }} />
    </div>
  );
}

function Slider({ label, value, min, max, step, show, onChange }: { label: string; value: number; min: number; max: number; step: number; show: string; onChange: (v: number) => void }) {
  return (
    <label className="ck-slider">
      <span>{label}</span><small>{show}</small>
      <input type="range" aria-label={label} min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} />
    </label>
  );
}

function Customize({ v, set, onClose }: { v: VisualSettings; set: (fn: (x: VisualSettings) => void) => void; onClose: () => void }) {
  const p = paletteOf(v);
  const flag = (label: string, key: 'glow' | 'auto' | 'showGains' | 'showLabels') => (
    <button role="switch" aria-checked={v[key]} className={v[key] ? 'on' : ''} onClick={() => set((x) => { x[key] = !x[key]; })}>{label}</button>
  );
  return (
    <div className="ck-custom" role="dialog" aria-label="Personnaliser">
      <h2>Personnaliser <button onClick={onClose} aria-label="Fermer la personnalisation">Fermer</button></h2>
      <h3>Couleurs</h3>
      <div className="ck-palettes">
        {[...palettes, { ...p, id: 'perso', label: 'Perso', colors: [v.colorA, v.colorB, v.colorC] as const }].map((x) => (
          <button key={x.id} className={x.id === v.palette ? 'on' : ''} onClick={() => set((y) => { y.palette = x.id; })}>
            <i style={{ background: `linear-gradient(90deg, ${x.colors.join(', ')})` }} />{x.label}
          </button>
        ))}
      </div>
      {v.palette === 'perso' && (
        <div className="ck-colors">
          {(['colorA', 'colorB', 'colorC'] as const).map((k, i) => (
            <label key={k}><input type="color" value={p.colors[i]} onChange={(e) => { const c = e.target.value; set((x) => { x[k] = c; }); }} />{['Fond', 'Milieu', 'Éclat'][i]}</label>
          ))}
        </div>
      )}
      <h3>Particules</h3>
      <div className="ck-chips">
        {points.map((x) => <button key={x.id} className={x.id === v.point ? 'on' : ''} onClick={() => set((y) => { y.point = x.id; })}>{x.label}</button>)}
      </div>
      <Slider label="Nombre" value={v.count} min={2_000} max={60_000} step={1_000} show={v.count.toLocaleString('fr-FR')} onChange={(n) => set((x) => { x.count = n; })} />
      <Slider label="Taille" value={v.size} min={0.5} max={8} step={0.1} show={v.size.toFixed(1)} onChange={(n) => set((x) => { x.size = n; })} />
      <Slider label="Vitesse" value={v.speed} min={0} max={4} step={0.1} show={`×${v.speed.toFixed(1)}`} onChange={(n) => set((x) => { x.speed = n; })} />
      <Slider label="Agitation" value={v.turbulence} min={0} max={2} step={0.05} show={v.turbulence.toFixed(2)} onChange={(n) => set((x) => { x.turbulence = n; })} />
      <Slider label="Force du pointeur" value={v.force} min={0} max={3} step={0.1} show={`×${v.force.toFixed(1)}`} onChange={(n) => set((x) => { x.force = n; })} />
      <Slider label="Zoom" value={v.zoom} min={0.4} max={2.5} step={0.05} show={`×${v.zoom.toFixed(2)}`} onChange={(n) => set((x) => { x.zoom = n; })} />
      <h3>Affichage</h3>
      <div className="ck-chips">
        {flag('Lueur', 'glow')}{flag('Gains en grand', 'showGains')}{flag('Étiquettes', 'showLabels')}{flag('Changement auto', 'auto')}
      </div>
      {v.auto && <Slider label="Changer toutes les" value={v.autoSeconds} min={5} max={300} step={5} show={`${v.autoSeconds} s, et à chaque vente`} onChange={(n) => set((x) => { x.autoSeconds = n; })} />}
      <div className="ck-chips">
        <button className={v.currency !== 'sol' ? 'on' : ''} onClick={() => set((x) => { x.currency = 'usd'; })}>Gains en $</button>
        <button className={v.currency === 'sol' ? 'on' : ''} onClick={() => set((x) => { x.currency = 'sol'; })}>Gains en SOL</button>
      </div>
      <div className="ck-chips">
        <button onClick={() => set((x) => { Object.assign(x, defaultVisual); })}>Tout réinitialiser</button>
        <button onClick={() => set((x) => { x.home = 'classic'; })}>Ancien tableau de bord</button>
      </div>
    </div>
  );
}

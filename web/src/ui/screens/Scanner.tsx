import { useEffect, useMemo, useState } from 'react';
import { useStore } from '../../app/store';
import { assessGem } from '../../core/gem';
import { scannerPasses, type TokenSort } from '../../core/settings';
import type { Token } from '../../core/types';
import { IconFilter, IconSearch } from '../components/icons';
import { TokenRow } from '../components/rows';
import { DetectionList, FeedStatus, Terminal } from '../components/Terminal';
import { Empty, NumberRow, Segmented, Sheet, SourceTag } from '../components/ui';

type View = 'terminal' | 'list' | 'history' | 'rejected';

const sorts: { value: TokenSort; label: string }[] = [
  { value: 'newest', label: 'Nouveaux' },
  { value: 'movers', label: 'Movers 5m' },
  { value: 'volume', label: 'Volume' },
  { value: 'liquidity', label: 'Liquidité' },
  { value: 'detected', label: 'Détectés' },
  { value: 'score', label: 'Meilleur score' },
];

function sortTokens(tokens: Token[], sort: TokenSort, score: (t: Token) => number) {
  const t = [...tokens];
  switch (sort) {
    case 'newest': return t.sort((a, b) => b.createdAt - a.createdAt);
    case 'volume': return t.sort((a, b) => b.volume24hUSD - a.volume24hUSD);
    case 'liquidity': return t.sort((a, b) => b.liquidityUSD - a.liquidityUSD);
    case 'movers': return t.sort((a, b) => Math.abs(b.priceChange5m) - Math.abs(a.priceChange5m));
    case 'score': return t.sort((a, b) => score(b) - score(a));
    case 'detected': return t.sort((a, b) => b.detectedAt - a.detectedAt);
  }
}

export function Scanner() {
  const s = useStore();
  const now = Date.now();
  const [sort, setSort] = useState<TokenSort>(s.settings.scanner.defaultSort);
  const [query, setQuery] = useState('');
  const [remote, setRemote] = useState<Token[] | undefined>();
  const [searching, setSearching] = useState(false);
  const [filters, setFilters] = useState(false);
  const [view, setView] = useState<View>('terminal');
  const live = s.market.source === 'dexscreener';

  // Live search goes to DexScreener after a short pause; simulated search is local.
  useEffect(() => {
    if (!live || query.trim().length < 2) {
      setRemote(undefined);
      return;
    }
    setSearching(true);
    const id = setTimeout(async () => {
      const r = await s.market.search(query);
      setRemote(r);
      setSearching(false);
    }, 450);
    return () => clearTimeout(id);
  }, [query, live, s.market]);

  const held = useMemo(
    () => new Set([...s.paper.state.ledger.openPositions, ...s.live.ledger.openPositions].map((p) => p.token.address)),
    [s.version], // eslint-disable-line react-hooks/exhaustive-deps
  );

  const strat = s.settings.strategy;
  const isGem = (t: Token) => strat.gemEnabled && assessGem(t, now).score >= strat.gemMinScore;

  const sc = s.settings.scanner;
  const filtersActive = sc.minLiquidityUSD > 0 || sc.minVolumeUSD > 0 || sc.maxTokenAgeMinutes > 0;
  let list: Token[];
  if (remote) list = remote;
  else {
    const q = query.trim().toLowerCase();
    list = s.market.tokens.filter((t) => scannerPasses(sc, t, now));
    if (q) list = list.filter((t) => t.name.toLowerCase().includes(q) || t.symbol.toLowerCase().includes(q) || t.address.toLowerCase().startsWith(q));
    list = sortTokens(list, sort, (t) => s.verdict(t).opportunity.score);
  }

  return (
    <div className="screen">
      <div className="header">
        <h1>Scanner</h1>
        <div className="row">
          <SourceTag source={s.market.source} />
          <button className="icon-btn" aria-label="Filtres" onClick={() => setFilters(true)} style={filtersActive ? { color: 'var(--green)', borderColor: 'var(--green)' } : undefined}>
            <IconFilter />
          </button>
        </div>
      </div>
      <FeedStatus now={now} />
      <Segmented value={view} onChange={setView} options={[
        { value: 'terminal', label: 'Terminal' }, { value: 'list', label: 'Liste' }, { value: 'history', label: 'Détectés' }, { value: 'rejected', label: 'Rejetés' }]} />
      {(view === 'history' || view === 'rejected') ? <DetectionList now={now} list={s.detections.all.filter((d) => view === 'history' || d.status === 'rejected').slice(0, 150)} /> : <>
      <div className="search">
        <IconSearch />
        <input placeholder={live ? 'Rechercher sur DexScreener (nom, symbole, adresse)' : 'Rechercher un token'} value={query} onChange={(e) => setQuery(e.target.value)} />
      </div>
      {!remote && (
        <div className="chips">
          {sorts.map((o) => <button key={o.value} className={`chip ${sort === o.value ? 'on' : ''}`} onClick={() => setSort(o.value)}>{o.label}</button>)}
        </div>
      )}
      {live && s.market.lastError && <div className="banner red">{s.market.lastError}</div>}
      <div className="row between tiny muted">
        <span>{remote ? `${list.length} résultats DexScreener` : `${list.length} tokens${filtersActive ? ' (filtrés)' : ''}`}</span>
        <span>{searching || s.market.isLoading ? <span className="spinner" /> : live ? 'actualisé toutes les 5 s' : 'marché simulé, 1 tick/s'}</span>
      </div>
      {view === 'terminal' && !remote ? <Terminal tokens={list.slice(0, 80)} held={held} now={now} /> : <div className="card tight list token-grid">
        {list.length === 0 ? (
          <Empty title={live && s.market.tokens.length === 0 && !s.market.lastError ? 'Chargement des données live…' : 'Aucun token'} sub={filtersActive ? 'Assouplissez les filtres.' : undefined} />
        ) : (
          list.slice(0, 120).map((t) => <TokenRow key={t.address} token={t} now={now} held={held.has(t.address)} gem={isGem(t)} onClick={() => (remote ? s.openSearchResult(t) : s.openToken(t.address))} />)
        )}
      </div>}
      </>}

      {filters && (
        <Sheet title="Filtres du scanner" onClose={() => setFilters(false)}>
          <div className="card tight list">
            <NumberRow label="Liquidité minimum" unit="$" value={sc.minLiquidityUSD} onChange={(v) => s.updateSettings((x) => { x.scanner.minLiquidityUSD = v; })} />
            <NumberRow label="Volume 24h minimum" unit="$" value={sc.minVolumeUSD} onChange={(v) => s.updateSettings((x) => { x.scanner.minVolumeUSD = v; })} />
            <NumberRow label="Âge maximum" hint="0 = pas de limite" unit="min" value={sc.maxTokenAgeMinutes} onChange={(v) => s.updateSettings((x) => { x.scanner.maxTokenAgeMinutes = v; })} />
          </div>
          <div className="micro">Tri par défaut</div>
          <div className="chips wrap">
            {sorts.map((o) => <button key={o.value} className={`chip ${sc.defaultSort === o.value ? 'on' : ''}`} onClick={() => { setSort(o.value); s.updateSettings((x) => { x.scanner.defaultSort = o.value; }); }}>{o.label}</button>)}
          </div>
          <button className="btn block" onClick={() => s.updateSettings((x) => { x.scanner.minLiquidityUSD = 0; x.scanner.minVolumeUSD = 0; x.scanner.maxTokenAgeMinutes = 0; })}>Réinitialiser les filtres</button>
        </Sheet>
      )}
    </div>
  );
}

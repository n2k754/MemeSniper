import { useStore } from '../../app/store';
import { fmtTime } from '../../core/format';

const ms = (v: number | undefined) => (v === undefined ? '—' : v < 0.1 ? '< 0.1 ms' : v < 10 ? `${v.toFixed(1)} ms` : v < 1_000 ? `${Math.round(v)} ms` : `${(v / 1_000).toFixed(1)} s`);
const rate = (v: number) => (v === 0 ? '0' : v < 10 ? v.toFixed(2) : v.toFixed(0));

/** What the engine is doing and how fast, measured in this session. A dash means: not measured yet. */
export function Performance() {
  const s = useStore();
  const p = s.perf;
  const now = Date.now();
  const e = s.engine.status;
  const analysis = p.latency('analysis');
  const simulated = s.market.source === 'simulated';
  const stream = s.stream.state;
  const rpc = !s.engine.chain ? { text: simulated ? 'inutile en simulation' : 'aucun RPC privé', tone: simulated ? '' : 'warn' }
    : s.live.rpcState.ok === false ? { text: 'en panne', tone: 'down' }
    : stream === 'live' ? { text: `connecté · ${ms(p.latency('rpc')?.p50)}`, tone: 'up' }
    : { text: stream === 'connecting' ? 'connexion…' : 'reconnexion…', tone: 'warn' };
  const groups: [string, [string, string | number, string?, string?][]][] = [
    ['Flux', [
      ['Détectés / s', rate(p.rate('detected', now)), '', 'Nouveaux tokens par seconde, sur la dernière minute'],
      ['Analysés / s', rate(p.rate('analysed', now)), '', 'Analyses terminées par seconde, sur la dernière minute'],
      ['En analyse', e.running, '', `${s.settings.engine.workers} au maximum en même temps`],
      ['En attente', e.waiting + e.parked, '', e.parked ? `${e.parked} mis de côté : la file est pleine, ils reviennent dès qu'il y a de la place` : 'Tokens dans la file de priorité'],
    ]],
    ['Durée d’une analyse', [
      ['Analyse, moyenne', ms(analysis?.avg)],
      ['Analyse, P50', ms(analysis?.p50), '', 'La moitié des analyses sont plus rapides'],
      ['Analyse, P95', ms(analysis?.p95), '', '95 % des analyses sont plus rapides'],
      ['Analyse, P99', ms(analysis?.p99), '', '99 % des analyses sont plus rapides'],
    ]],
    ['Réactivité', [
      ['Détection → décision', ms(p.latency('decision')?.avg), '', 'Moyenne, du moment où le token est vu à sa première réponse définitive'],
      ['Décision → confirmation', ms(p.latency('confirm')?.avg), '', 'Moyenne des ordres réels confirmés par la blockchain'],
      ['Contrôle d’une position', ms(p.latency('watch')?.p50), '', 'Médiane, d’un échange dans le pool à la vérification de la position'],
      ['RPC Solana', rpc.text, rpc.tone],
    ]],
    ['Bilan', [
      ['Approuvés', p.total('approved')],
      ['Refusés', p.total('rejected')],
      ['Achats tentés', p.total('attempts')],
      ['Transactions échouées', p.total('orderFailures'), p.total('orderFailures') ? 'down' : ''],
    ]],
  ];
  const notes = [
    p.total('failed') && `${p.total('failed')} analyse${p.total('failed') > 1 ? 's' : ''} en échec`, p.total('recovered') && `${p.total('recovered')} événements récupérés après une coupure`,
    p.total('lost') && `${p.total('lost')} événements perdus`,
  ].filter(Boolean);
  return (
    <section className="ck-panel ck-perf">
      <h2>Performance <small>{simulated ? 'marché simulé, ' : ''}mesuré depuis {fmtTime(p.startedAt)}{notes.length ? ` · ${notes.join(' · ')}` : ''}</small></h2>
      <div className="ck-perfs">
        {groups.map(([title, items]) => (
          <dl key={title} aria-label={title}>
            {items.map(([label, value, tone, hint]) => <div key={label} title={hint}><dt>{label}</dt><dd className={tone}>{value}</dd></div>)}
          </dl>
        ))}
      </div>
    </section>
  );
}

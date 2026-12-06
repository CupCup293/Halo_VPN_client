// Серверы: список узлов подписки, поиск, проверка задержки, выбор узла.
import { motion } from 'framer-motion';
import { useMemo, useRef, useState } from 'react';
import type { Node } from '../api';
import { Flag, Icon, itemVariants, listVariants } from '../components/ui';
import { useHalo } from '../store';
import { cleanName, countryCode, delayClass, protocolLabel, serverRegionFilters } from '../util';

const AUTO = 'Авто · лучший';
const FASTEST_KEY = 'halo:servers-fastest-first';
const EMPTY_NODES: Node[] = [];
const countries = new Intl.DisplayNames(['ru'], { type: 'region' });

export function Servers() {
  const { state, run, delays, setDelays, currentNode, refreshProxies, toast } = useHalo();
  const [q, setQ] = useState('');
  const [testing, setTesting] = useState(false);
  const [fastestFirst, setFastestFirst] = useState(() => {
    try { return localStorage.getItem(FASTEST_KEY) === 'true'; }
    catch { return false; }
  });
  const delayScope = JSON.stringify([state?.activeProfileId, state?.connectedAt, state?.proxyRevision]);
  const latestDelayScope = useRef(delayScope);
  latestDelayScope.current = delayScope;
  const [region, setRegion] = useState('all');
  const [testingOne, setTestingOne] = useState<string | null>(null);
  const profile = state?.profiles.find((p) => p.id === state.activeProfileId);
  const nodes = profile?.nodes || EMPTY_NODES;
  const indexed = useMemo(() => nodes.map((node) => {
    const country = countryCode(node.sourceName ?? node.name);
    const iso = country === 'UK' ? 'GB' : country;
    const label = /^[A-Z]{2}$/.test(iso) ? countries.of(iso) || '' : '';
    const search = [node.name, node.type, node.server, country, iso, label].map((value) => value.toLocaleLowerCase('ru'));
    return { node, country, search };
  }), [nodes]);

  const { active: activeRegion, visible: regions } = useMemo(() => serverRegionFilters(nodes, region), [nodes, region]);
  const query = q.trim().toLocaleLowerCase('ru');
  const filtered = useMemo(() => indexed.filter(({ country, search }) =>
    (activeRegion === 'all' || country === activeRegion) && (!query || search.some((value) => value.includes(query))))
    .map(({ node }) => node), [indexed, activeRegion, query]);
  const list = useMemo(() => {
    if (!fastestFirst) return filtered;
    const rank = (name: string) => delays[name] > 0 ? delays[name] : delays[name] === 0 ? Number.MAX_SAFE_INTEGER : Number.MAX_SAFE_INTEGER - 1;
    return [...filtered].sort((a, b) => rank(a.name) - rank(b.name));
  }, [filtered, fastestFirst, delays]);

  async function testAll() {
    setTesting(true);
    const r = await run<Record<string, number> | null>('proxy:testAll');
    if (r && latestDelayScope.current === delayScope) {
      setDelays((previous) => ({ ...previous, ...Object.fromEntries(nodes.map((n) => [n.name, r[n.name] || 0])) }));
      const alive = nodes.filter((n) => r[n.name] > 0).length;
      if (!alive) toast('Ни один сервер не ответил за 5 с — проверьте интернет или подписку');
    }
    setTesting(false);
  }

  async function testOne(name: string) {
    setTestingOne(name);
    const d = await run<number | null>('proxy:test', name);
    if (d != null && latestDelayScope.current === delayScope) setDelays((previous) => ({ ...previous, [name]: d }));
    setTestingOne(null);
  }

  async function select(name: string) {
    await run('proxy:select', name);
    refreshProxies();
  }

  if (!profile) {
    return (
      <div className="screen">
        <header className="screen-head">
          <h1>Серверы</h1>
        </header>
        <div className="empty">Добавьте подписку, чтобы увидеть серверы.</div>
      </div>
    );
  }

  return (
    <div className="screen">
      <header className="screen-head">
        <h1>Серверы</h1>
        <label className="search">
          <Icon name="search" size={16} />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Поиск узла, страны или протокола" />
        </label>
        <span className="spacer" />
        <button className="btn btn-soft" onClick={testAll} disabled={testing || testingOne !== null}>
          {testing ? <span className="spinner" /> : <Icon name="bolt" size={16} />} Проверить задержку
        </button>
      </header>

      <div className="chips">
        <button className={`chip ${activeRegion === 'all' ? 'on' : ''}`} onClick={() => setRegion('all')}>
          Все узлы · {nodes.length}
        </button>
        {regions.map(([code, n]) => (
          <button key={code} className={`chip ${activeRegion === code ? 'on' : ''}`} onClick={() => setRegion(code)}>
            <Flag code={code} size="sm" /> {n}
          </button>
        ))}
        <span className="spacer" />
        <button className={`chip ${fastestFirst ? 'on' : ''}`} aria-pressed={fastestFirst} onClick={() => {
          const next = !fastestFirst;
          setFastestFirst(next);
          try { localStorage.setItem(FASTEST_KEY, String(next)); }
          catch { /* Sorting remains available for the current session. */ }
        }}>
          Сначала быстрые
        </button>
        <motion.button className={`chip ${!state?.selectedNode || state.selectedNode === AUTO ? 'on' : ''}`} aria-pressed={!state?.selectedNode || state.selectedNode === AUTO} whileTap={{ scale: 0.96 }} onClick={() => select(AUTO)}>
          ⚡ Авто · лучший
        </motion.button>
      </div>

      <motion.div className="node-grid" variants={listVariants} initial="hidden" animate="show" key={activeRegion + q}>
        {list.length === 0 && <div className="empty">Узлы не найдены. <button className="btn btn-soft" onClick={() => { setQ(''); setRegion('all'); }}>Сбросить поиск и фильтры</button></div>}
        {list.map((n) => {
          const active = n.name === currentNode;
          const d = delays[n.name];
          return (
            <motion.div key={n.name} className={`node ${active ? 'active' : ''}`} variants={itemVariants} layout="position">
              <button type="button" className="node-select grow" onClick={() => select(n.name)} aria-pressed={active}>
                <Flag name={n.sourceName ?? n.name} active={active} />
                <span className="grow col">
                  <b className="ellipsis">{cleanName(n.name)}</b>
                  <span className="muted">{protocolLabel(n)}</span>
                </span>
                {active && <Icon name="check" size={20} className="accent" />}
              </button>
              <button type="button"
                className={`mono delay-btn ${d === 0 ? 'orange' : delayClass(d)}`}
                title={d === 0 ? 'Сервер не ответил за 5 секунд. Нажмите, чтобы проверить ещё раз' : 'Проверить этот узел'}
                aria-label={`Проверить задержку: ${n.name}`}
                disabled={testing || testingOne !== null}
                onClick={() => {
                  if (state?.connected) void testOne(n.name);
                  else toast('Подключитесь, чтобы проверить задержку');
                }}
              >
                {testingOne === n.name ? <span className="spinner" /> : d === 0 ? 'таймаут' : d ? `${d} мс` : '—'}
              </button>
            </motion.div>
          );
        })}
      </motion.div>
    </div>
  );
}

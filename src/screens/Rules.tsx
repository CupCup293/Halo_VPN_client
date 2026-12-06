// Правила: категории обхода блокировок, личные исключения по сайтам, итоговые правила ядра.
import { AnimatePresence, motion } from 'framer-motion';
import { useEffect, useRef, useState } from 'react';
import { halo, type UserSite } from '../api';
import { Card, Icon } from '../components/ui';
import { useHalo } from '../store';

interface SiteResult {
  host: string;
  ok: boolean;
  status?: number;
  ms: number | null;
  rule: string | null;
  route: 'vpn' | 'direct' | 'block' | null;
  node: string | null;
}

interface CoreRule {
  type: string;
  payload: string;
  proxy: string;
}

function cleanDomain(input: string): string {
  const s = input.trim().toLowerCase();
  try {
    return new URL(s.includes('://') ? s : `https://${s}`).hostname.replace(/^www\./, '');
  } catch {
    return s;
  }
}

export function Rules() {
  const { state, run, currentNode } = useHalo();
  const [site, setSite] = useState('');
  const [rules, setRules] = useState<CoreRule[] | null>(null);
  const scope = state?.connected
    ? JSON.stringify([state.connectedAt, state.activeProfileId, currentNode, state.settings.mode, state.userSites, state.settings.categories])
    : null;
  const [siteCheck, setSiteCheck] = useState<{ scope: string | null; pending: boolean; result?: SiteResult } | null>(null);
  const scopeRef = useRef(scope);
  const matchingCheck = siteCheck?.scope === scope ? siteCheck : null;
  const checking = !!matchingCheck?.pending;
  const result = matchingCheck?.result;
  const checkRevision = useRef(0);
  const inputRevision = useRef(0);
  if (scopeRef.current !== scope) {
    scopeRef.current = scope;
    checkRevision.current++;
  }

  useEffect(() => {
    if (!state?.connected) return setRules(null);
    let active = true;
    halo
      .call<{ rules: CoreRule[] }>('core:api-rules')
      .then((r) => { if (active) setRules(r.rules); })
      .catch(() => { if (active) setRules(null); });
    return () => { active = false; };
  }, [state?.connected, state?.connectedAt, state?.settings, state?.appRules, state?.userSites]);

  useEffect(() => { setSiteCheck(null); }, [scope]);

  if (!state) return null;
  const s = state.settings;
  const geoHint = state.geo?.waitingReconnect ? 'Переподключите VPN, чтобы применить геобазы.' : 'Загрузите геобазы отдельно в настройках.';

  function setCategory(id: string, on: boolean) {
    run('settings:set', { categories: { [id]: on } });
  }

  async function addSite(action: UserSite['action'], value = site) {
    const domain = cleanDomain(value);
    if (!domain || !domain.includes('.')) return;
    const revision = inputRevision.current;
    if (!(await run<boolean>('sites:change', { domain, action })) || revision !== inputRevision.current) return;
    editSite('');
  }

  function editSite(value: string) {
    inputRevision.current++;
    checkRevision.current++;
    setSite(value);
    setSiteCheck(null);
  }

  async function check() {
    const domain = cleanDomain(site);
    if (!domain.includes('.')) return;
    const revision = ++checkRevision.current;
    setSiteCheck({ scope, pending: true });
    const r = await run<SiteResult>('check:site', domain);
    if (revision !== checkRevision.current) return;
    setSiteCheck({ scope, pending: false, result: r });
  }

  return (
    <div className="screen">
      <header className="screen-head">
        <h1>Правила</h1>
        <span className="muted">{rules ? `${rules.length} правил в ядре` : 'Гео-базы обновляются раз в сутки'}</span>
      </header>

      <Card>
        <div className="row-between">
          <b>Через VPN — только заблокированное в РФ</b>
          <span className="muted">Для режима «Только заблокированное»</span>
        </div>
        <div className="chips wrap" title={state.geo?.unavailable ? geoHint : undefined}>
          {Object.entries(state.categories).map(([id, title]) => {
            const on = !!s.categories[id];
            return (
              <motion.button key={id} className={`chip big ${on ? 'filled' : ''}`} disabled={state.geo?.unavailable}
                title={state.geo?.unavailable ? geoHint : undefined} style={state.geo?.unavailable ? { opacity: 0.45 } : undefined}
                onClick={() => setCategory(id, !on)} whileTap={state.geo?.unavailable ? undefined : { scale: 0.94 }} layout="position">
                <AnimatePresence initial={false}>
                  {on && (
                    <motion.span initial={{ width: 0, opacity: 0 }} animate={{ width: 'auto', opacity: 1 }} exit={{ width: 0, opacity: 0 }} className="chip-check">
                      ✓
                    </motion.span>
                  )}
                </AnimatePresence>
                {title}
              </motion.button>
            );
          })}
        </div>
      </Card>

      <Card delay={0.05}>
        <b>Свои сайты</b>
        <div className="site-input">
          <Icon name="search" size={18} className="accent" />
          <input value={site} onChange={(e) => editSite(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && check()} placeholder="Сайт не открывается? Введите адрес, например rutracker.org" />
          <button className="btn btn-soft sm" onClick={check} disabled={checking}>
            {checking ? <span className="spinner" /> : null} Проверить
          </button>
          <button className="btn btn-accent sm" onClick={() => addSite('vpn')}>
            Всегда через VPN
          </button>
          <button className="btn sm" onClick={() => addSite('direct')}>
            Всегда напрямую
          </button>
        </div>
        <AnimatePresence>
          {result && (
            <motion.div className={`site-result ${result.route || ''}`} initial={{ opacity: 0, y: -6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}>
              <b>{result.host}</b>
              <span>
                {result.route === 'vpn' ? `идёт через VPN${result.node ? ` (${result.node})` : ''}` : result.route === 'direct' ? 'идёт напрямую' : result.route === 'block' ? 'заблокирован правилом' : 'маршрут не определён'}
                {result.rule ? ` · правило ${result.rule}` : ''}
              </span>
              <span className={result.ok ? 'muted' : 'orange'}>{result.ok ? `открылся за ${result.ms} мс` : result.status ? `HTTP ${result.status}` : 'не открылся'}</span>
              <span className="spacer" />
              {result.route !== 'vpn' && (
                <button className="btn btn-accent sm" onClick={() => addSite('vpn', result.host)}>
                  Пустить через VPN
                </button>
              )}
              {result.route === 'vpn' && (
                <button className="btn sm" onClick={() => addSite('direct', result.host)}>
                  Пустить напрямую
                </button>
              )}
            </motion.div>
          )}
        </AnimatePresence>
        <div className="chips wrap">
          <AnimatePresence>
            {state.userSites.map((x) => (
              <motion.span key={x.domain} className={`chip ${x.action === 'vpn' ? 'blue' : ''}`} initial={{ opacity: 0, scale: 0.8 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, scale: 0.8 }} layout="position">
                {x.domain} · {x.action === 'vpn' ? 'VPN' : x.action === 'block' ? 'заблокирован' : 'напрямую'}
                <button className="icon-btn" onClick={() => run('sites:change', { domain: x.domain, action: null })}>
                  <Icon name="x" size={12} />
                </button>
              </motion.span>
            ))}
          </AnimatePresence>
          {!state.userSites.length && <span className="muted">Пока пусто</span>}
        </div>
      </Card>

      <Card delay={0.1} className="grow-card scroll">
        <div className="row-between">
          <b>Правила ядра</b>
          <span className="muted">первое совпадение выигрывает</span>
        </div>
        {rules ? (
          <table className="table">
            <thead>
              <tr>
                <th style={{ width: 40 }}>#</th>
                <th>Тип</th>
                <th>Значение</th>
                <th>Действие</th>
              </tr>
            </thead>
            <tbody>
              {rules.map((r, i) => (
                <tr key={i}>
                  <td className="muted">{i + 1}</td>
                  <td>{r.type}</td>
                  <td className="mono">{r.payload || '*'}</td>
                  <td className={r.proxy === 'DIRECT' ? '' : r.proxy === 'REJECT' ? 'orange' : 'accent'}>{r.proxy === 'DIRECT' ? 'Напрямую' : r.proxy === 'REJECT' ? 'Блокировать' : `→ ${r.proxy}`}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="muted">Подключитесь, чтобы увидеть, какие правила применило ядро.</p>
        )}
      </Card>
    </div>
  );
}

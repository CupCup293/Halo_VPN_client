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

const RULE_PAGE = 100;

function siteAddress(input: string): URL | null {
  const value = input.trim();
  if (!value) return null;
  try {
    const url = new URL(value.includes('://') ? value : `https://${value}`);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password ||
        !url.hostname.includes('.') || url.hostname.includes('*')) return null;
    return url;
  } catch {
    return null;
  }
}

function coreRules(value: unknown): CoreRule[] {
  if (!Array.isArray(value)) throw new Error('Ядро не вернуло список правил');
  if (value.some((rule) => typeof rule?.type !== 'string' || typeof rule.proxy !== 'string')) {
    throw new Error('Ядро вернуло неполный список правил');
  }
  return value;
}

export function Rules() {
  const { state, run, currentNode } = useHalo();
  const [site, setSite] = useState('');
  const configScope = state?.connected ? JSON.stringify([state.connectedAt, state.rulesRevision ?? 0]) : null;
  const scope = configScope === null ? null : JSON.stringify([configScope, state?.activeProfileId, state?.proxyRevision, currentNode]);
  const [ruleView, setRuleView] = useState<{ scope: string; rules?: CoreRule[]; failed?: boolean } | null>(null);
  const [rulesRetry, setRulesRetry] = useState(0);
  const [page, setPage] = useState<{ scope: string | null; index: number }>({ scope: null, index: 0 });
  const activeRuleView = ruleView?.scope === configScope ? ruleView : null;
  const rules = activeRuleView?.rules;
  const pages = Math.ceil((rules?.length ?? 0) / RULE_PAGE);
  const pageIndex = page.scope === configScope ? Math.min(page.index, Math.max(0, pages - 1)) : 0;
  const offset = pageIndex * RULE_PAGE;
  const [siteCheck, setSiteCheck] = useState<{ scope: string | null; pending: boolean; result?: SiteResult } | null>(null);
  const scopeRef = useRef(scope);
  const matchingCheck = siteCheck?.scope === scope ? siteCheck : null;
  const checking = !!matchingCheck?.pending;
  const result = matchingCheck?.result;
  const checkRevision = useRef(0);
  const inputRevision = useRef(0);
  const checkInFlight = useRef<{ scope: string; url: string; revision: number } | null>(null);
  if (scopeRef.current !== scope) {
    scopeRef.current = scope;
    checkRevision.current++;
  }

  useEffect(() => {
    if (configScope === null) return;
    let active = true;
    setRuleView(null);
    halo.call<{ rules: unknown }>('core:api-rules')
      .then(({ rules: response }) => {
        if (active) setRuleView({ scope: configScope, rules: coreRules(response) });
      })
      .catch(() => { if (active) setRuleView({ scope: configScope, failed: true }); });
    return () => { active = false; };
  }, [configScope, rulesRetry]);

  if (!state) return null;
  const s = state.settings;
  const geoHint = state.geo?.waitingReconnect ? 'Переподключите VPN, чтобы применить геобазы.' : 'Загрузите геобазы отдельно в настройках.';

  function setCategory(id: string, on: boolean) {
    run('settings:set', { categories: { [id]: on } });
  }

  async function addSite(action: UserSite['action'], value = site) {
    const domain = siteAddress(value)?.hostname;
    if (!domain) return;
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

  const address = siteAddress(site);
  const canCheck = scope !== null && address?.protocol === 'https:';

  async function check() {
    if (!canCheck || !address || scope === null) return;
    address.hash = '';
    const url = address.href;
    const pending = checkInFlight.current;
    if (pending?.scope === scope && pending.url === url && pending.revision === checkRevision.current) return;
    const revision = ++checkRevision.current;
    const task = { scope, url, revision };
    checkInFlight.current = task;
    setSiteCheck({ scope, pending: true });
    try {
      const result = await run<SiteResult>('check:site', url);
      if (revision !== checkRevision.current) return;
      setSiteCheck({ scope, pending: false, result });
    } finally {
      if (checkInFlight.current === task) checkInFlight.current = null;
    }
  }

  return (
    <div className="screen">
      <header className="screen-head">
        <h1>Правила</h1>
        <span className="muted">{rules ? `${rules.length} правил в ядре` : 'Правила текущего подключения'}</span>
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
          <input value={site} onChange={(e) => editSite(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && !e.nativeEvent?.isComposing && check()} placeholder="Сайт не открывается? Введите адрес, например rutracker.org" />
          <button className="btn btn-soft sm" onClick={check} disabled={!canCheck || checking}
            title={scope === null ? 'Для проверки подключите VPN' : !canCheck ? 'Укажите HTTPS-адрес' : undefined}>
            {checking ? <span className="spinner" /> : null} Проверить
          </button>
          <button className="btn btn-accent sm" disabled={!address} onClick={() => addSite('vpn')}>
            Всегда через VPN
          </button>
          <button className="btn sm" disabled={!address} onClick={() => addSite('direct')}>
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
              <span className={result.ok ? 'muted' : 'orange'}>{result.ok ? result.ms === null ? 'открылся' : `открылся за ${result.ms} мс` : result.status ? `HTTP ${result.status}` : 'не открылся'}</span>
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
        {pages > 1 && (
          <div className="row-between" aria-label="Страницы списка правил">
            <button type="button" className="btn sm" disabled={pageIndex === 0}
              onClick={() => setPage({ scope: configScope, index: pageIndex - 1 })}>Назад</button>
            <span className="muted">{offset + 1}–{Math.min(offset + RULE_PAGE, rules!.length)} из {rules!.length}</span>
            <button type="button" className="btn sm" disabled={pageIndex + 1 === pages}
              onClick={() => setPage({ scope: configScope, index: pageIndex + 1 })}>Дальше</button>
          </div>
        )}
        {rules?.length ? (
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
              {rules.slice(offset, offset + RULE_PAGE).map((r, i) => (
                <tr key={offset + i}>
                  <td className="muted">{offset + i + 1}</td>
                  <td>{r.type}</td>
                  <td className="mono">{r.payload || '*'}</td>
                  <td className={r.proxy === 'DIRECT' ? '' : r.proxy.startsWith('REJECT') ? 'orange' : 'accent'}>{r.proxy === 'DIRECT' ? 'Напрямую' : r.proxy.startsWith('REJECT') ? 'Блокировать' : `→ ${r.proxy}`}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : configScope === null ? (
          <p className="muted">Подключитесь, чтобы увидеть, какие правила применило ядро.</p>
        ) : activeRuleView?.failed ? (
          <div className="row-between" role="status">
            <span className="muted">Не удалось прочитать правила ядра.</span>
            <button className="btn sm" onClick={() => setRulesRetry(rulesRetry + 1)}>Повторить</button>
          </div>
        ) : (
          <p className="muted" role="status">{rules ? 'Ядро не вернуло ни одного правила.' : 'Читаем правила ядра…'}</p>
        )}
      </Card>
    </div>
  );
}

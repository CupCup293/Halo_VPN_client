// Соединения: график трафика и живой список с приложением, правилом и узлом.
import { AnimatePresence, motion } from 'framer-motion';
import { useEffect, useState } from 'react';
import { halo, type Connection } from '../api';
import { Card, Icon, Sparkline } from '../components/ui';
import { RouteDetails, routeLabel } from '../components/RouteDetails';
import { useHalo, useTraffic } from '../store';
import { cleanName, formatBytes } from '../util';

export function Connections() {
  const { state, run, go, toast } = useHalo();
  const scope = state?.connected ? state.connectedAt : null;
  const [snapshot, setSnapshot] = useState<{ scope: number; list: Connection[]; up: number; down: number } | null>(null);
  const [failedScope, setFailedScope] = useState<number | null>(null);
  const stale = scope !== null && failedScope === scope;
  const active = snapshot && snapshot.scope === scope ? snapshot : null;
  const list = active?.list || [];
  const totals = active || { up: 0, down: 0 };
  const [q, setQ] = useState('');
  const [expanded, setExpanded] = useState<{ id: string; scope: number | null } | null>(null);
  const expandedId = expanded?.scope === scope ? expanded?.id : null;
  const [closing, setClosing] = useState(false);

  async function close(id: string | null) {
    if (closing || stale || scope === null) return;
    setClosing(true);
    try { await run('connections:close', scope, id); }
    finally { setClosing(false); }
  }

  async function configure(c: Connection) {
    if (!c.process) {
      toast('Halo не определил процесс. Выберите .exe во вкладке «Приложения».');
      go('apps');
      return;
    }
    const existing = state?.appRules.find((rule) => rule.process.toLowerCase() === c.process);
    if (!existing && !(await run('apps:rule', { process: c.process, name: c.metadata.process || c.process, path: c.metadata.processPath, action: 'rules' }))) return;
    try { sessionStorage.setItem('halo:edit-rule', existing?.process || c.process); }
    catch { /* The Apps tab is still useful if session storage is disabled. */ }
    go('apps');
  }

  useEffect(() => {
    if (scope === null) return;
    let alive = true;
    let loading = false;
    const bytes = (value: number) => Number.isSafeInteger(value) && value >= 0 ? value : 0;
    const load = async () => {
      if (loading) return;
      loading = true;
      try {
        const r = await halo.call<{ connections: Connection[]; uploadTotal: number; downloadTotal: number }>('connections:get');
        if (!alive) return;
        setSnapshot({ scope, list: (r.connections || []).slice().sort((a, b) => bytes(b.download) - bytes(a.download)),
          up: bytes(r.uploadTotal), down: bytes(r.downloadTotal) });
        setFailedScope(null);
      } catch {
        if (alive) setFailedScope(scope);
      } finally {
        loading = false;
      }
    };
    load();
    const t = setInterval(load, 1500);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [scope]);

  const query = q.trim().toLowerCase();
  const shown = visibleConnections(list, query);

  return (
    <div className="screen">
      <header className="screen-head">
        <h1>Соединения</h1>
        <span className="badge soft">Активные · {list.length}</span>
        <label className="search">
          <Icon name="search" size={16} />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Хост или приложение" />
        </label>
        <span className="spacer" />
        <button className="btn orange-text" onClick={() => close(null)} disabled={stale || closing || !list.length}>
          Закрыть все
        </button>
      </header>

      {stale && <div className="muted" role="status">Не удалось обновить список.{active ? ' Показаны последние данные.' : ' Halo повторит запрос автоматически.'}</div>}

      <Card>
        <div className="row-between">
          <b>Трафик за последнюю минуту</b>
          <span className="muted mono">
            Всего ↓ {formatBytes(totals.down)} · ↑ {formatBytes(totals.up)}
          </span>
        </div>
        <TrafficGraph />
      </Card>

      <div className="card list-card grow-card scroll">
        {!state?.connected ? (
          <div className="empty">Подключитесь, чтобы увидеть соединения.</div>
        ) : !active ? (
          <div className="empty" role="status">{stale ? 'Список пока недоступен.' : 'Загружаем соединения…'}</div>
        ) : !shown.length ? (
          <div className="empty">{list.length ? 'По этому запросу ничего не найдено.' : 'Нет активных соединений.'}</div>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>Приложение</th>
                <th>Хост</th>
                <th>Правило</th>
                <th>Узел</th>
                <th style={{ textAlign: 'right' }}>↓ Получено</th>
                <th style={{ width: 36 }} />
              </tr>
            </thead>
            <tbody>
              <AnimatePresence initial={false}>
                {shown.map((c) => {
                  const chain = c.chains[0] || '';
                  const blocked = c.observation?.kind === 'block' || chain.startsWith('REJECT');
                  return (
                    <motion.tr key={c.id} initial={{ opacity: 0, backgroundColor: 'rgba(123,147,255,0.12)' }} animate={{ opacity: 1, backgroundColor: 'rgba(0,0,0,0)' }} exit={{ opacity: 0 }} transition={{ duration: 0.6 }}>
                      <td>
                        <button className="btn sm" title={c.metadata.processPath || 'Настроить приложение'} disabled={stale} onClick={() => configure(c)}>
                          {c.process || c.metadata.process || 'Выбрать .exe'}
                        </button>
                      </td>
                      <td className="ellipsis">{c.metadata.host || c.metadata.destinationIP}</td>
                      <td className="muted ellipsis">{c.rulePayload ? `${c.rule} ${c.rulePayload}` : c.rule}</td>
                      <td className={blocked ? 'orange' : chain === 'DIRECT' ? '' : 'accent'}>
                        {c.observation ? (
                          <div className="col">
                            <button className="btn sm" aria-expanded={expandedId === c.id} title="Почему этот маршрут?" onClick={() => setExpanded(expandedId === c.id ? null : { id: c.id, scope })}>{routeLabel(c.observation)}</button>
                            {expandedId === c.id && <RouteDetails route={c.observation} />}
                          </div>
                        ) : blocked ? 'Заблокировано' : chain === 'DIRECT' ? 'Напрямую' : cleanName(chain)}
                      </td>
                      <td className="mono" style={{ textAlign: 'right' }}>
                        {Number.isSafeInteger(c.download) && c.download >= 0 ? formatBytes(c.download) : '—'}
                      </td>
                      <td>
                        <button className="icon-btn" title="Закрыть" disabled={stale || closing} onClick={() => close(c.id)}>
                          <Icon name="x" size={13} />
                        </button>
                      </td>
                    </motion.tr>
                  );
                })}
              </AnimatePresence>
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}

function TrafficGraph() {
  const { history } = useTraffic();
  return <Sparkline down={history.down} up={history.up} height={110} />;
}

function visibleConnections(list: Connection[], query: string) {
  if (!query) return list.slice(0, 200);
  const matches = (value?: string) => value?.toLowerCase().includes(query);
  const shown: Connection[] = [];
  for (const c of list) {
    if (matches(c.metadata.host) || matches(c.metadata.destinationIP) ||
        matches(c.metadata.process) || matches(c.process)) {
      shown.push(c);
      if (shown.length === 200) break;
    }
  }
  return shown;
}

// Приложения: раздельное туннелирование по процессам.
import { AnimatePresence, motion } from 'framer-motion';
import { useEffect, useState } from 'react';
import { halo, type AppAction, type AppRule, type RouteObservation, type WifiNetwork } from '../api';
import { RulePanel } from '../components/RulePanel';
import { Collapse, Icon, Segmented, itemVariants, listVariants } from '../components/ui';
import { useHalo } from '../store';

interface RunningApp {
  name: string;
  process: string;
  path?: string;
  icon?: string;
  readOnly?: boolean;
  tcpEstablished?: number | null;
  udpEndpoints?: number | null;
}
type AppListRow = AppRule & Pick<RunningApp, 'readOnly' | 'tcpEstablished' | 'udpEndpoints'>;

type InventoryTab = 'installed' | 'running';
type AppsTab = 'saved' | InventoryTab;
type InventoryEntry = {
  revision: number;
  phase: 'loading' | 'ready' | 'failed';
  rows?: RunningApp[];
};
type Inventory = Partial<Record<InventoryTab, InventoryEntry>>;

function nextInventory(current: Inventory, tab: InventoryTab, revision: number, phase: InventoryEntry['phase'], rows?: RunningApp[]): Inventory {
  const previous = current[tab];
  // Never combine an obsolete response with a later refresh of the same tab.
  if (previous && revision < previous.revision) return current;
  return { ...current, [tab]: { revision, phase, rows: rows ?? previous?.rows } };
}

const ACTIONS: { value: AppAction; label: string }[] = [
  { value: 'vpn', label: 'VPN' },
  { value: 'rules', label: 'Правила' },
  { value: 'direct', label: 'Напрямую' },
];

// Старые правила с маршрутом через Wi-Fi/Ethernet или блокировкой показываем как есть, чтобы их можно было сменить.
const LEGACY: Partial<Record<AppAction, string>> = { wifi: 'Wi-Fi', ethernet: 'Ethernet', block: 'Блок' };
function optionsFor(action: AppAction) {
  const legacy = LEGACY[action];
  return legacy ? [...ACTIONS, { value: action, label: legacy }] : ACTIONS;
}

export function Apps() {
  const { state, run } = useHalo();
  const [tab, setTab] = useState<AppsTab>('saved');
  const [listRevision, setListRevision] = useState(0);
  const [inventory, setInventory] = useState<Inventory>({});
  const [q, setQ] = useState('');
  const [settingsProcess, setSettingsProcess] = useState<string | null>(() => sessionStorage.getItem('halo:edit-rule'));
  const [observation, setObservation] = useState<{ process: string; session: number; route: RouteObservation | null }>();
  const [wifi, setWifi] = useState<WifiNetwork | null | undefined>();

  useEffect(() => {
    if (tab === 'saved') return;
    let current = true;
    setInventory((all) => nextInventory(all, tab, listRevision, 'loading'));
    halo.call<RunningApp[]>(tab === 'running' ? 'apps:running' : 'apps:installed')
      .then((rows) => {
        if (!Array.isArray(rows)) throw new Error('Halo не вернул список программ');
        if (current) setInventory((all) => nextInventory(all, tab, listRevision, 'ready', rows));
      })
      .catch(() => {
        if (current) setInventory((all) => nextInventory(all, tab, listRevision, 'failed'));
      });
    return () => { current = false; };
  }, [tab, listRevision]);

  useEffect(() => {
    sessionStorage.removeItem('halo:edit-rule');
  }, []);

  const session = state?.connected ? state.connectedAt : null;
  useEffect(() => {
    if (!settingsProcess) return;
    let cancelled = false;
    run<WifiNetwork | null>('apps:wifi').then((network) => {
      if (!cancelled) setWifi(network ?? null);
    });
    return () => { cancelled = true; };
  }, [settingsProcess, run]);

  useEffect(() => {
    if (!settingsProcess || session == null) return;
    let cancelled = false;
    let pending = false;
    const observe = async () => {
      if (pending) return;
      pending = true;
      try {
        const route = await halo.call<RouteObservation | null>('apps:observed', settingsProcess);
        if (!cancelled) setObservation({ process: settingsProcess, session, route });
      } catch {
        if (!cancelled) setObservation(undefined);
      } finally {
        pending = false;
      }
    };
    void observe();
    const interval = setInterval(observe, 1500);
    return () => { cancelled = true; clearInterval(interval); };
  }, [settingsProcess, session]);

  if (!state) return null;
  const rules = state.appRules;
  const s = state.settings;
  const savedRules = new Map(rules.map((rule) => [rule.process.toLowerCase(), rule]));

  function setAction(app: { process: string; name: string; icon?: string; path?: string }, action: AppAction) {
    return run('apps:rule', { ...app, action });
  }

  function toggleRuleSettings(process: string) {
    setWifi(undefined);
    setSettingsProcess(settingsProcess === process ? null : process);
  }

  async function pickExe() {
    const app = await run<RunningApp | null>('apps:pickExe');
    if (app) setAction(app, 'vpn');
  }

  const currentInventory = tab === 'saved' ? undefined : inventory[tab];
  const phase = tab === 'saved' ? 'ready' : currentInventory?.revision === listRevision ? currentInventory.phase : 'loading';
  const external = currentInventory?.rows;
  const cached = tab !== 'saved' && phase !== 'ready' && Boolean(external);
  const source: AppListRow[] =
    tab === 'saved'
      ? rules.map((r) => ({ ...r }))
      : (external || []).map((a) => ({ ...a, action: savedRules.get(a.process.toLowerCase())?.action || ('rules' as AppAction) }));
  const query = q.trim().toLowerCase();
  const list = source.filter((a) => !query || a.name.toLowerCase().includes(query) || a.process.toLowerCase().includes(query));
  const lastRoute = observation?.process === settingsProcess && observation?.session === session ? observation?.route : null;

  return (
    <div className="screen">
      <header className="screen-head">
        <h1>Приложения</h1>
        <span className="muted grow">Раздельное туннелирование</span>
        <span className="muted">Остальные приложения:</span>
        <Segmented
          value={s.otherApps}
          options={[
            { value: 'rules', label: 'По правилам' },
            { value: 'direct', label: 'Напрямую' },
          ]}
          onChange={(otherApps) => run('settings:set', { otherApps })}
        />
      </header>

      <div className="toolbar">
        <Segmented
          value={tab}
          options={[
            { value: 'saved', label: `Мои правила · ${rules.length}` },
            { value: 'installed', label: `Установленные${tab === 'installed' && external ? ` · ${external.length}` : ''}` },
            { value: 'running', label: `Запущенные${tab === 'running' && external ? ` · ${external.length}` : ''}` },
          ]}
          onChange={(next) => { setTab(next); setListRevision((value) => value + 1); setSettingsProcess(null); }}
        />
        <label className="search grow">
          <Icon name="search" size={16} />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Поиск приложения" />
        </label>
        {tab !== 'saved' && (
          <button className="btn" onClick={() => setListRevision((value) => value + 1)} disabled={phase === 'loading'}>
            <Icon name="refresh" size={15} /> Обновить
          </button>
        )}
        <button className="btn btn-accent" onClick={pickExe}>
          <Icon name="plus" size={15} /> Выбрать .exe
        </button>
      </div>

      {tab === 'running' && (
        <p className="muted">Снимок Windows: TCP — установленные соединения, UDP — открытые сокеты. Это не измерение трафика Halo. Если путь недоступен, процесс показан только для просмотра.</p>
      )}

      {cached && (
        <p className="muted" role="status">
          {phase === 'failed' ? 'Не удалось обновить список. Показаны предыдущие данные.' : 'Обновляю список. Пока показаны предыдущие данные.'}
        </p>
      )}

      <div className="card list-card grow-card scroll" aria-busy={phase === 'loading'}>
        {phase === 'failed' && !external ? (
          <div className="empty" role="status">Не удалось получить список программ. Нажмите «Обновить», чтобы повторить.</div>
        ) : phase === 'loading' && !external ? (
          <div className="empty" role="status">
            <span className="spinner" /> Собираю список программ…
          </div>
        ) : list.length === 0 ? (
          <div className="empty">{tab === 'saved' ? 'Правил пока нет — выберите программу во вкладке «Установленные» или «Запущенные» либо укажите .exe' : 'Ничего не найдено'}</div>
        ) : (
          <motion.div className="app-list" variants={listVariants} initial="hidden" animate="show" key={tab}>
            <AnimatePresence initial={false}>
              {list.map((a) => (
                <motion.div key={a.process} className="collapse" variants={itemVariants} exit={{ opacity: 0, height: 0, transition: { duration: 0.22, ease: [0.22, 1, 0.36, 1] } }}>
                  <div className="app-row">
                  {a.icon ? <img src={a.icon} className="app-icon" alt="" /> : <span className="app-icon letter">{a.name[0]?.toUpperCase()}</span>}
                  <b className="app-name ellipsis">{a.name}</b>
                  <span className="mono muted grow ellipsis">{a.process}</span>
                  {state.connected && state.decisions?.[a.process.toLowerCase()]?.action === 'block' && <span className="muted">Заблокировано</span>}
                  {tab === 'running' && (
                    <span className="muted mono" title="Сокеты Windows, не объём трафика и не подтверждение маршрута через Halo">
                      TCP {a.tcpEstablished ?? '—'} · UDP {a.udpEndpoints ?? '—'}
                    </span>
                  )}
                  {a.readOnly ? (
                    <span className="muted" title="Windows не предоставила путь к исполняемому файлу; только наблюдение">
                      Только просмотр
                    </span>
                  ) : (
                    <Segmented
                      size="sm"
                      accentValue="vpn"
                      value={a.action}
                      options={optionsFor(a.action).map((option) => cached ? { ...option, disabled: true } : option)}
                      allowReselect={!savedRules.has(a.process.toLowerCase())}
                      onChange={(v) => cached ? undefined : setAction(a, v)}
                    />
                  )}
                  {tab === 'saved' && (
                    <>
                      <button className="icon-btn" onClick={() => toggleRuleSettings(a.process)} aria-expanded={settingsProcess === a.process} aria-label={`Настройки ${a.name}`} title="Настройки правила">
                        <Icon name="settings" size={15} />
                      </button>
                      <button className="icon-btn" onClick={() => run('apps:rule', { process: a.process, action: null })} title="Убрать правило" aria-label={`Убрать правило ${a.name}`}>
                        <Icon name="trash" size={15} />
                      </button>
                    </>
                  )}
                  </div>
                  <Collapse open={tab === 'saved' && settingsProcess === a.process}>
                    <RulePanel rule={a} state={state} route={lastRoute ?? null} wifi={wifi} />
                  </Collapse>
                </motion.div>
              ))}
            </AnimatePresence>
          </motion.div>
        )}
      </div>
    </div>
  );
}

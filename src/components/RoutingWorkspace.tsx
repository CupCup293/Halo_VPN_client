import { useState } from 'react';
import type { AppAction, AppRule, NetworkAdapter, NetworkRoute, RoutingGroup, State } from '../api';
import { useHalo } from '../store';
import { formatBytes } from '../util';

const NAMES: Record<AppAction, string> = {
  wifi: 'Wi-Fi', ethernet: 'Ethernet', vpn: 'VPN', direct: 'Напрямую', rules: 'Правила', block: 'Блокировка',
};
const ACTIONS = Object.entries(NAMES) as Array<[AppAction, string]>;
const EXITS: NetworkRoute[] = ['wifi', 'ethernet', 'vpn'];

type Change = { process: string; from: AppAction | null; to: AppAction | null };
type ImportRule = AppRule & { pathFound: boolean; adapterFound: boolean; replaces: boolean };
type ImportPreview = { token: string; rules: ImportRule[]; adapters: NetworkAdapter[]; profiles: number; groups: number };
type Usage = { process: string; route: string; up: number; down: number };

function localDate(daysAgo = 0) {
  const date = new Date();
  date.setDate(date.getDate() - daysAgo);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}

export function RoutingWorkspace({ state }: { state: State }) {
  const { run } = useHalo();
  const [name, setName] = useState('');
  const [profile, setProfile] = useState('');
  const [review, setReview] = useState<{ id: string; changes: Change[] }>();
  const [network, setNetwork] = useState('*');
  const [mode, setMode] = useState<'ask' | 'auto'>('ask');
  const [priority, setPriority] = useState(10);
  const [group, setGroup] = useState<Partial<RoutingGroup>>({ action: 'vpn' });
  const [trust, setTrust] = useState<boolean>();
  const [importing, setImporting] = useState<ImportPreview>();
  const [mappings, setMappings] = useState<Record<string, { path?: string; adapterId?: string }>>({});
  const [skipped, setSkipped] = useState<string[]>([]);
  const [from, setFrom] = useState(localDate());
  const [to, setTo] = useState(localDate());
  const [usage, setUsage] = useState<Usage[]>();
  const routing = state.routing;
  if (!routing) return null;
  const activeName = routing.profiles.find(({ id }) => id === routing.active)?.name;
  const suggested = routing.suggestion && routing.profiles.find(({ id }) => id === routing.suggestion?.profileId);
  const networks = [...new Map(Object.values(state.uplinks || {}).filter((item) => item?.id).map((item) => [item!.id, item!])).values()];

  async function showProfile(id: string) {
    const changes = await run<Change[]>('routing:preview', id);
    if (changes) setReview({ id, changes });
  }

  async function openImport() {
    const result = await run<ImportPreview | null>('routing:import:preview');
    if (!result) return;
    setMappings({});
    setSkipped([]);
    setImporting(result);
  }

  async function showUsage(start: string, end: string) {
    const result = await run<Usage[]>('routing:traffic', { from: start, to: end });
    if (result) setUsage(result);
  }

  return (
    <>
      <details className="card">
        <summary>Профили маршрутизации{activeName && ` · ${activeName}`}</summary>
        <div className="col">
          {suggested && routing.active !== suggested.id && <div className="toolbar">
            <span>Сеть «{routing.suggestion?.name}» предлагает профиль «{suggested.name}»</span>
            <button className="btn sm" onClick={() => showProfile(suggested.id)}>Посмотреть изменения</button>
          </div>}
          {routing.manual && <button className="btn sm" onClick={() => run('routing:auto')}>Возобновить автовыбор</button>}
          <div className="toolbar">
            <select className="btn sm" value={profile} onChange={(event) => { setProfile(event.target.value); setReview(undefined); }}>
              <option value="">Выберите профиль</option>
              {routing.profiles.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select>
            <input className="btn sm" maxLength={80} placeholder="Дом, Работа, Поездка" aria-label="Имя профиля" value={name} onChange={(event) => setName(event.target.value)} />
            <button className="btn sm" disabled={!name.trim()} onClick={() => run('routing:profile', null, name)}>Сохранить текущие правила</button>
            <button className="btn sm" disabled={!profile || !name.trim()} onClick={() => run('routing:profile', profile, name)}>Переименовать</button>
            <button className="btn sm" disabled={!profile || !name.trim()} onClick={() => run('routing:copy', profile, name)}>Копировать</button>
            <button className="btn btn-accent sm" disabled={!profile} onClick={() => showProfile(profile)}>Предпросмотр</button>
          </div>
          {review && <div className="note col">
            {review.changes.length ? review.changes.map(({ process, from, to }) => (
              <span key={process}>{process} · {from ? NAMES[from] : 'Без правила'} → {to ? NAMES[to] : 'Без правила'}</span>
            )) : <span>Действующие правила совпадают с профилем.</span>}
            <button className="btn btn-accent sm" onClick={async () => { if (await run('routing:apply', review.id)) setReview(undefined); }}>Применить профиль</button>
          </div>}
          <div className="toolbar">
            <select className="btn sm" aria-label="Сеть для автовыбора" value={network} onChange={(event) => setNetwork(event.target.value)}>
              <option value="*">Неизвестные сети</option>
              {networks.map((item) => <option key={item.id} value={item.id}>{item.name || item.interfaceName}</option>)}
            </select>
            <select className="btn sm" aria-label="Режим автовыбора" value={mode} onChange={(event) => setMode(event.target.value as 'ask' | 'auto')}>
              <option value="ask">Спросить</option>
              <option value="auto">Применять автоматически</option>
            </select>
            <label>Приоритет <input type="number" className="btn sm" min={0} max={100} value={priority} onChange={(event) => setPriority(Number(event.target.value))} /></label>
            <button className="btn sm" disabled={!profile} onClick={() => run('routing:bind', { networkId: network, profileId: profile, mode, priority })}>Привязать выбранный профиль</button>
          </div>
          {routing.bindings.map((binding) => <div className="row-between" key={binding.networkId}>
            <span>{binding.name} → {routing.profiles.find(({ id }) => id === binding.profileId)?.name} · {binding.mode === 'auto' ? 'Авто' : 'Спросить'} · приоритет {binding.priority}</span>
            <button className="btn sm" onClick={() => run('routing:bind', { networkId: binding.networkId })}>Убрать</button>
          </div>)}
        </div>
      </details>

      <details className="card">
        <summary>Группы приложений</summary>
        <div className="col">
          <div className="toolbar">
            <select className="btn sm" aria-label="Группа приложений" value={group.id || ''} onChange={(event) => {
              setGroup(routing.groups.find(({ id }) => id === event.target.value) || { action: 'vpn' });
              setTrust(undefined);
            }}>
              <option value="">Новая группа</option>
              {routing.groups.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select>
            <input className="btn sm" maxLength={80} aria-label="Имя группы" placeholder="Браузеры, Игры, Мессенджеры" value={group.name || ''} onChange={(event) => setGroup({ ...group, name: event.target.value })} />
            <select className="btn sm" aria-label="Маршрут группы" value={group.action} onChange={(event) => setGroup({ ...group, action: event.target.value as AppAction })}>
              {ACTIONS.map(([action, label]) => <option key={action} value={action}>{label}</option>)}
            </select>
            <input className="btn sm" aria-label="Код страны группы" placeholder="KZ" size={3} maxLength={2} value={group.country || ''} onChange={(event) => setGroup({ ...group, country: event.target.value.toUpperCase() })} />
            <label><input type="checkbox" checked={trust ?? Boolean(group.trustedWifi)} onChange={(event) => setTrust(event.target.checked)} /> Доверенный Wi-Fi</label>
            <button className="btn sm" disabled={!group.name?.trim()} onClick={() => run('routing:group', { ...group, trust })}>Сохранить группу</button>
            {group.id && <button className="btn sm" onClick={async () => { if (await run('routing:group', { id: group.id, name: null })) setGroup({ action: 'vpn' }); }}>Удалить пустую группу</button>}
          </div>
          <span className="muted">Назначьте группу в шестерёнке приложения. Ограничения группы действуют и при индивидуальном маршруте.</span>
        </div>
      </details>

      <details className="card">
        <summary>Учтённый трафик по приложениям</summary>
        <div className="col">
          <span className="muted">Счётчики наблюдаемых соединений Halo. Хранятся до 90 записанных дней.</span>
          <div className="toolbar">
            <button className="btn sm" onClick={() => { setFrom(localDate()); setTo(localDate()); void showUsage(localDate(), localDate()); }}>Сегодня</button>
            <button className="btn sm" onClick={() => { setFrom(localDate(6)); setTo(localDate()); void showUsage(localDate(6), localDate()); }}>Неделя</button>
            <input type="date" aria-label="Начало периода" value={from} onChange={(event) => setFrom(event.target.value)} />
            <input type="date" aria-label="Конец периода" value={to} onChange={(event) => setTo(event.target.value)} />
            <button className="btn sm" disabled={!from || !to || from > to} onClick={() => showUsage(from, to)}>Показать</button>
            <button className="btn sm" onClick={async () => { if (confirm('Сбросить статистику трафика Halo?')) { await run('routing:traffic:reset'); setUsage([]); } }}>Сбросить</button>
          </div>
          <div className="col scroll app-network-events">
            {usage?.length === 0 && <span>За этот период данных нет.</span>}
            {usage?.map((item) => <span key={JSON.stringify([item.process, item.route])}>{item.process} · {item.route} · ↓ {formatBytes(item.down)} · ↑ {formatBytes(item.up)}</span>)}
          </div>
        </div>
      </details>

      <details className="card">
        <summary>Перенос правил и профилей</summary>
        <div className="toolbar">
          <button className="btn sm" onClick={() => run('routing:export')}>Экспортировать правила</button>
          <button className="btn sm" onClick={openImport}>Выбрать файл для импорта</button>
        </div>
        {importing && <div className="col">
          <b>Импорт · {importing.groups} групп, {importing.profiles} профилей</b>
          <span className="muted">Подтвердите доверенные сети на этом компьютере после импорта. Системные правила брандмауэра настраиваются на каждом ПК отдельно.</span>
          <div className="col scroll app-network-events">
            {importing.rules.map((item) => <div className="toolbar" key={item.process}>
              <label><input type="checkbox" checked={!skipped.includes(item.process)} onChange={(event) => setSkipped(event.target.checked ? skipped.filter((name) => name !== item.process) : [...skipped, item.process])} /> {item.process} · {item.replaces ? 'заменить' : 'добавить'} · {NAMES[item.action]}</label>
              {(!item.pathFound || mappings[item.process]?.path) && <button className="btn sm" onClick={async () => {
                const app = await run<{ path: string }>('apps:pickExe');
                if (app) setMappings((previous) => ({ ...previous, [item.process]: { ...previous[item.process], path: app.path } }));
              }}>{mappings[item.process]?.path || 'Выбрать .exe'}</button>}
              {item.adapterId && !item.adapterFound && <select className="btn sm" aria-label={`Адаптер ${item.process}`} value={mappings[item.process]?.adapterId || ''} onChange={(event) => {
                const adapterId = event.target.value;
                setMappings((previous) => ({ ...previous, [item.process]: { ...previous[item.process], adapterId } }));
              }}>
                <option value="">Сохранить блокировку до сопоставления</option>
                {importing.adapters.filter(({ kind }) => kind === item.action).map((adapter) => <option key={adapter.adapterId} value={adapter.adapterId}>{adapter.interfaceName}</option>)}
              </select>}
            </div>)}
          </div>
          <div className="toolbar">
            <button className="btn sm" onClick={() => setImporting(undefined)}>Отмена</button>
            <button className="btn btn-accent sm" onClick={async () => {
              const result = await run('routing:import:apply', {
                token: importing.token, skipped,
                mappings: Object.entries(mappings).map(([process, mapping]) => ({ process, ...mapping })),
              });
              if (result) setImporting(undefined);
            }}>Применить импорт</button>
          </div>
        </div>}
      </details>
    </>
  );
}

export function AppRoutingOptions({ state, rule }: { state: State; rule: AppRule }) {
  const { run } = useHalo();
  const [route, setRoute] = useState<NetworkRoute>('vpn');
  const [duration, setDuration] = useState<number | 'process'>(30);
  const temp = state.routing?.temporary[rule.process.toLowerCase()];
  const group = state.routing?.groups.find(({ id }) => id === rule.groupId);
  return <div className="note col app-network-settings">
    <b>Группа и временный маршрут</b>
    <label>Группа{' '}
      <select className="btn sm" value={rule.groupId || ''} onChange={(event) => run('apps:rule', { ...rule, groupId: event.target.value || null, inheritRoute: Boolean(event.target.value) })}>
        <option value="">Без группы</option>
        {state.routing?.groups.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
      </select>
    </label>
    {group && <label><input type="checkbox" checked={Boolean(rule.inheritRoute)} onChange={(event) => run('apps:rule', { ...rule, inheritRoute: event.target.checked })} /> Использовать маршрут группы · {NAMES[group.action]}</label>}
    {group?.trustedWifi && <span>Доверенная сеть группы · {group.trustedWifi.name}</span>}
    {group?.country && <span>Разрешённая страна группы · {group.country}</span>}
    {temp && <div className="toolbar">
      <span>Временно {NAMES[temp.action]} · {temp.until ? `до ${new Date(temp.until).toLocaleTimeString()}` : 'до закрытия программы'}</span>
      <button className="btn sm" onClick={() => run('routing:temporary', { process: rule.process, action: null })}>Отменить</button>
    </div>}
    <div className="toolbar">
      <select className="btn sm" aria-label="Временный маршрут" value={route} onChange={(event) => setRoute(event.target.value as NetworkRoute)}>
        {EXITS.map((item) => <option key={item} value={item}>{NAMES[item]}</option>)}
      </select>
      <select className="btn sm" aria-label="Длительность временного маршрута" value={duration} onChange={(event) => setDuration(event.target.value === 'process' ? 'process' : Number(event.target.value))}>
        <option value={15}>15 минут</option><option value={30}>30 минут</option><option value={60}>1 час</option><option value="process">До закрытия приложения</option>
      </select>
      <button className="btn sm" onClick={() => run('routing:temporary', { process: rule.process, action: route, duration })}>Применить временно</button>
    </div>
  </div>;
}

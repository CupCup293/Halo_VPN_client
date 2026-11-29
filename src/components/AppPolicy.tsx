import { useEffect, useState } from 'react';
import { halo, type AppAction, type AppRule, type RouteDecision, type State } from '../api';
import { useHalo } from '../store';

const ROUTE_NAMES: Record<AppAction, string> = { wifi: 'Wi-Fi', ethernet: 'Ethernet', vpn: 'VPN', block: 'Блокировка', rules: 'Правила', direct: 'Напрямую' };
const CHANNELS = ['wifi', 'ethernet', 'vpn'] as const;
type Preview = RouteDecision & { title: string };
type FirewallStatus = 'unknown' | 'absent' | 'configured' | 'partial';
const FIREWALL_STATUS: Record<FirewallStatus, string> = {
  unknown: 'Состояние брандмауэра не подтверждено',
  absent: 'Системное правило отсутствует',
  configured: 'Брандмауэр подтвердил правило',
  partial: 'Windows вернула неполное состояние правила',
};

export function AppPolicy({ rule, state }: { rule: AppRule; state: State }) {
  const { run } = useHalo();
  const [fallback, setFallback] = useState<AppRule['fallback']>(rule.fallback);
  const [country, setCountry] = useState(rule.country || '');
  const [returnMode, setReturnMode] = useState<AppRule['returnMode']>(rule.returnMode || 'automatic');
  const [preview, setPreview] = useState<Preview[]>([]);
  const [saving, setSaving] = useState(false);
  const [firewall, setFirewall] = useState<FirewallStatus>('unknown');
  const [firewallBusy, setFirewallBusy] = useState(false);
  const action = rule.action;
  const eligible = CHANNELS.some((channel) => action === channel);
  const decision = state.decisions?.[rule.process.toLowerCase()];
  const channel = decision?.action || action;
  const key = rule.adapterId && channel === action ? `${channel}:${rule.adapterId}` : channel;
  const evidence = state.channelHealth?.[key];
  const validCountry = !country || /^[A-Z]{2}$/.test(country);

  useEffect(() => {
    if (!validCountry) return;
    let current = true;
    halo.call<Preview[]>('apps:preview-rule', { ...rule, fallback, country, returnMode })
      .then((rows) => { if (current) setPreview(rows || []); }).catch(() => {});
    return () => { current = false; };
  }, [rule, fallback, country, returnMode, validCountry]);

  useEffect(() => {
    let current = true;
    if (rule.path) halo.call<FirewallStatus>('apps:firewall:get', rule.process)
      .then((result) => { if (current && result) setFirewall(result); }).catch(() => {});
    return () => { current = false; };
  }, [rule.path, rule.process]);

  async function setProtection(enable: boolean) {
    setFirewallBusy(true);
    try {
      const result = await run<FirewallStatus>('apps:firewall:set', rule.process, enable);
      if (result) setFirewall(result);
    } finally { setFirewallBusy(false); }
  }

  return (
    <div className="note app-network-settings col">
      <b>Резервный маршрут и защита</b>
      {state.connected && decision && (
        <span aria-live="polite">
          {decision.reserve ? 'Резерв · ' : 'Активное правило · '}{ROUTE_NAMES[decision.action]}{decision.reason && ` · ${decision.reason}`}
        </span>
      )}
      {evidence && <span className="muted">
        {evidence.ok ? `${evidence.ip} · ${evidence.country || 'Страна неизвестна'}` : 'Канал не прошёл проверку'} · ipinfo.io · {new Date(evidence.checkedAt).toLocaleTimeString()}
      </span>}
      {decision?.reserve && rule.returnMode === 'manual' && (
        <button className="btn sm" onClick={() => run('apps:primary', rule.process)}>Вернуться на основной канал</button>
      )}
      {eligible && (
        <form className="col" onSubmit={async (event) => {
          event.preventDefault();
          setSaving(true);
          try { await run('apps:rule', { ...rule, fallback: fallback || null, country: country || null, returnMode }); }
          finally { setSaving(false); }
        }}>
          <label>Если основной канал недоступен{' '}
            <select className="btn sm" value={fallback || ''} onChange={(event) => setFallback((event.target.value || undefined) as AppRule['fallback'])}>
              <option value="">Обычное поведение</option>
              <option value="block">Блокировать при сбое</option>
              {CHANNELS.filter((item) => item !== action).map((item) => <option key={item} value={item}>{ROUTE_NAMES[item]}</option>)}
            </select>
          </label>
          <label>Разрешённая страна выхода{' '}
            <input className="btn sm" value={country} maxLength={2} size={3} placeholder="KZ" onChange={(event) => setCountry(event.target.value.toUpperCase())} />
          </label>
          <span className="muted">Укажите двухбуквенный код страны. Пустое поле отключает проверку страны.</span>
          {fallback && fallback !== 'block' && (
            <label>После восстановления основного канала{' '}
              <select className="btn sm" value={returnMode} onChange={(event) => setReturnMode(event.target.value as AppRule['returnMode'])}>
                <option value="automatic">Вернуться автоматически</option>
                <option value="manual">Остаться на резервном</option>
              </select>
            </label>
          )}
          <details>
            <summary>Предпросмотр поведения</summary>
            {validCountry && preview.map((item) => (
              <div key={item.title}>{item.title} · {ROUTE_NAMES[item.action]}{item.reason && ` · ${item.reason}`}</div>
            ))}
            <div>Halo остановлен · {firewall === 'configured' ? 'брандмауэр блокирует удалённые адреса для выбранного .exe' : 'системная блокировка не подтверждена'}</div>
          </details>
          <button className="btn btn-accent sm" disabled={!validCountry || saving}>Сохранить политику</button>
        </form>
      )}
      <details>
        <summary>Системная блокировка прямого выхода</summary>
        <div className="col">
          <span>Для программ, использующих локальный прокси Halo. Брандмауэр Windows ограничивает исходящие соединения выбранного файла .exe, в том числе после закрытия Halo. Для изменения правила нужны права администратора.</span>
          <span aria-live="polite">{FIREWALL_STATUS[firewall]}</span>
          {!rule.path && <span className="muted">Добавьте приложение через выбор файла .exe.</span>}
          <div className="toolbar">
            <button className="btn sm" disabled={!rule.path || !state.settings.systemProxy || firewall === 'configured' || firewallBusy} onClick={() => setProtection(true)}>Блокировать прямой выход</button>
            <button className="btn sm" disabled={!rule.path || firewall === 'absent' || firewallBusy} onClick={() => setProtection(false)}>Снять блокировку</button>
          </div>
        </div>
      </details>
    </div>
  );
}

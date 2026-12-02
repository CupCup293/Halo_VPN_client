// Панель под шестерёнкой правила приложения: куда сейчас идёт трафик, Kill Switch по сети Wi-Fi и временный VPN.
import { useEffect, useState } from 'react';
import { halo, type AppRule, type RouteObservation, type State, type WifiNetwork } from '../api';
import { useHalo } from '../store';
import { Segmented, Toggle } from './ui';

function routeLabel(route: RouteObservation) {
  if (route.kind === 'adapter') return route.adapter || 'Сетевой адаптер';
  if (route.kind === 'vpn') return route.outbound ? `VPN · ${route.outbound}` : 'VPN';
  if (route.kind === 'direct') return 'Напрямую';
  if (route.kind === 'block') return 'Заблокировано';
  return 'Не определён';
}

const DURATIONS = [
  { value: '15', label: '15 мин' },
  { value: '30', label: '30 мин' },
  { value: '60', label: '1 час' },
  { value: 'process', label: 'До закрытия' },
];

export function RulePanel({ rule, state, route, wifi }: { rule: AppRule; state: State; route: RouteObservation | null; wifi: WifiNetwork | null | undefined }) {
  const { run } = useHalo();
  const [duration, setDuration] = useState('30');
  // Системная блокировка брандмауэра из прежних версий: настроить её больше нельзя, но снять — можно.
  const [firewall, setFirewall] = useState<string>('unknown');
  const [firewallBusy, setFirewallBusy] = useState(false);
  useEffect(() => {
    let current = true;
    if (rule.path) halo.call<string>('apps:firewall:get', rule.process).then((status) => current && setFirewall(status)).catch(() => {});
    return () => {
      current = false;
    };
  }, [rule.path, rule.process]);
  const temp = state.routing?.temporary[rule.process.toLowerCase()];
  const blocked = state.connected && state.decisions?.[rule.process.toLowerCase()]?.action === 'block';
  const stale = route && rule.routeUpdatedAt && (Date.parse(route.start || '') || route.observedAt) < rule.routeUpdatedAt;

  const wifiHint = rule.trustedWifi
    ? `Доверенная сеть — ${rule.trustedWifi.name}. В другой сети трафик ${rule.name} блокируется`
    : wifi
      ? `Разрешить трафик только в сети «${wifi.name}»`
      : wifi === undefined
        ? 'Определяем сеть Wi-Fi…'
        : 'Нет подключения к Wi-Fi';

  return (
    <div className="rule-panel">
      <div className="rule-panel-row">
        <div className="grow col">
          <span className="setting-title">Сейчас</span>
          {!state.connected ? (
            <span className="muted">Подключите Halo, чтобы увидеть маршрут</span>
          ) : route ? (
            <span className="muted">
              {route.rule ? `Правило ${route.rule}${route.rulePayload ? ` ${route.rulePayload}` : ''} · ` : ''}
              {new Date(route.observedAt).toLocaleTimeString()}
              {stale ? ' · соединение открыто до изменения правила' : ''}
            </span>
          ) : (
            <span className="muted">Ожидаем трафик {rule.name}</span>
          )}
        </div>
        {state.connected && (
          <span className={`route-pill ${blocked || route?.kind === 'block' ? 'block' : route?.kind || 'unknown'}`}>
            {blocked ? 'Заблокировано' : route ? routeLabel(route) : '—'}
          </span>
        )}
      </div>

      <div className="rule-panel-row">
        <div className="grow col">
          <span className="setting-title">Kill Switch по сети</span>
          <span className="muted">{wifiHint}</span>
        </div>
        <Toggle
          on={!!rule.trustedWifi}
          disabled={!rule.trustedWifi && !wifi}
          onChange={(on) => run('apps:rule', on ? { ...rule, trust: true, expectedWifiId: wifi?.id } : { ...rule, trust: false })}
        />
      </div>

      {(firewall === 'configured' || firewall === 'partial') && (
        <div className="rule-panel-row">
          <div className="grow col">
            <span className="setting-title">Системная блокировка Windows</span>
            <span className="muted">Брандмауэр не выпускает {rule.name} в интернет напрямую. Правило осталось от прежней версии Halo</span>
          </div>
          <button
            className="btn sm"
            disabled={firewallBusy}
            onClick={async () => {
              setFirewallBusy(true);
              const status = await run<string>('apps:firewall:set', rule.process, false);
              if (status) setFirewall(status);
              setFirewallBusy(false);
            }}
          >
            {firewallBusy ? <span className="spinner" /> : null} Снять
          </button>
        </div>
      )}

      {rule.action !== 'vpn' && (
        <div className="rule-panel-row">
          <div className="grow col">
            <span className="setting-title">Временно через VPN</span>
            <span className="muted">
              {temp ? `Включено ${temp.until ? `до ${new Date(temp.until).toLocaleTimeString().slice(0, 5)}` : 'до закрытия программы'}` : 'Потом правило вернётся само'}
            </span>
          </div>
          {temp ? (
            <button className="btn sm" onClick={() => run('routing:temporary', { process: rule.process, action: null })}>
              Отменить
            </button>
          ) : (
            <>
              <Segmented size="sm" value={duration} options={DURATIONS} onChange={setDuration} />
              <button
                className="btn btn-accent sm"
                onClick={() => run('routing:temporary', { process: rule.process, action: 'vpn', duration: duration === 'process' ? 'process' : Number(duration) })}
              >
                Включить
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}

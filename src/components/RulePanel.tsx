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
  const [firewall, setFirewall] = useState<string>('unknown');
  const [firewallBusy, setFirewallBusy] = useState(false);
  useEffect(() => {
    let current = true;
    setFirewall('unknown');
    if (rule.path) halo.call<string>('apps:firewall:get', rule.process).then((status) => current && setFirewall(status)).catch(() => {});
    return () => {
      current = false;
    };
  }, [rule.path, rule.process, rule.killSwitch]);
  const armed = Boolean(rule.killSwitch || firewall === 'configured' || firewall === 'partial');
  const switching = async () => {
    setFirewallBusy(true);
    try {
      const status = await run<string>('apps:firewall:set', rule.process, !armed);
      if (status) setFirewall(status);
    } finally {
      setFirewallBusy(false);
    }
  };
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
          disabled={Boolean(rule.killSwitch) || (!rule.trustedWifi && !wifi)}
          onChange={(on) => run('apps:rule', on ? { ...rule, trust: true, expectedWifiId: wifi?.id } : { ...rule, trust: false })}
        />
      </div>

      {state.platform === 'win32' && (
        <div className="rule-panel-row">
          <div className="grow col">
            <span className="setting-title">Kill Switch при отключении VPN</span>
            <span className="muted">
              {!rule.path ? 'Добавьте приложение через выбор файла .exe.'
                : armed && firewall !== 'configured' ? 'Состояние правила брандмауэра требует проверки.'
                : armed ? state.connected ? 'Прямой выход заблокирован.' : 'VPN отключён. Прямой выход заблокирован.'
                : rule.trustedWifi ? 'Для этой защиты сначала выключите Kill Switch по сети Wi-Fi.'
                : 'Брандмауэр блокирует прямой выход даже после отключения или сбоя Halo.'}
            </span>
            {rule.path && (rule.action === 'vpn' || armed) && state.killSwitchPort && (
              <span className="muted">Укажите в приложении прокси 127.0.0.1:{state.killSwitchPort} (HTTP или SOCKS5).</span>
            )}
          </div>
          <Toggle on={armed} disabled={firewallBusy || !rule.path || (!armed && (rule.action !== 'vpn' || Boolean(rule.trustedWifi)))} onChange={switching} />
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

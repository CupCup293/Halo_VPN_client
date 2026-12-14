// Панель под шестерёнкой правила приложения: куда сейчас идёт трафик, Kill Switch по сети Wi-Fi и временный VPN.
import { useEffect, useState } from 'react';
import { halo, type AppRule, type RouteObservation, type State, type WifiNetwork } from '../api';
import { useHalo } from '../store';
import { Segmented, Toggle, PingSlider } from './ui';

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

const regionLabels = new Intl.DisplayNames('ru', { type: 'region' });
const regions = ('AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS XK YE YT ZA ZM ZW')
  .split(' ').map((code) => ({ code, label: regionLabels.of(code) || code }))
  .sort((a, b) => a.label.localeCompare(b.label, 'ru'));

function ExitPicker({ rule, state }: { rule: AppRule; state: State }) {
  const { run } = useHalo();
  const savedMode = rule.vpnExit?.mode || 'main';
  const [mode, setMode] = useState<'main' | 'country' | 'node' | 'stable'>(savedMode);
  const [busy, setBusy] = useState(false);
  useEffect(() => { setMode(savedMode); }, [savedMode, rule.process]);
  const selected = rule.vpnExit;
  const decision = state.decisions?.[rule.process.toLowerCase()];
  const profile = state.profiles.find((item) => item.id === state.activeProfileId);
  const node = selected?.mode === 'node' && selected.profileId === profile?.id ? selected.name : '';
  const actual = state.mainExit || state.selectedNode;
  const save = async (next: typeof mode, value?: string | number) => {
    setBusy(true);
    try {
      const ok = await run<boolean>('apps:exit:set', rule.process, next, value);
      if (!ok) setMode(savedMode);
    } finally {
      setBusy(false);
    }
  };
  const hint = mode === 'main'
    ? actual ? `Основной узел Halo — ${actual}` : 'Автоматический выбор основного узла Halo'
    : rule.killSwitch ? 'Для отдельного выхода выключите системный Kill Switch этого приложения.'
    : !state.settings.tun ? 'Для отдельного выхода включите TUN в настройках Halo.'
    : mode === 'stable' ? decision?.reason || 'Автовыбор независимо от основного сервера.'
    : !state.connected ? 'Выход будет применён после подключения Halo.'
    : selected?.mode !== mode ? 'Выберите значение, чтобы применить маршрут.'
    : decision?.ip && decision.country ? `${regionLabels.of(decision.country)} · ${decision.ip} · ${decision.vpnNode}`
    : decision?.reason || decision?.vpnNode || 'Проверяем адрес выхода…';
  return (
    <div className="rule-panel-row">
      <div className="grow col">
        <span className="setting-title">Выход VPN</span>
        <span className="muted">{hint}</span>
      </div>
      <select className="field rule-exit-select" aria-label="Выход VPN" value={mode} disabled={busy} onChange={(event) => {
        const next = event.target.value as typeof mode;
        setMode(next);
        if (next === 'main' || next === 'stable') void save(next);
      }}>
        <option value="main">Основное подключение</option>
        <option value="country" disabled={Boolean(rule.killSwitch)}>Страна</option>
        <option value="node" disabled={Boolean(rule.killSwitch)}>Конкретный сервер</option>
        <option value="stable" disabled={Boolean(rule.killSwitch)}>Стабильный сервер</option>
      </select>
      {mode === 'stable' && (
        <PingSlider label="Допуск пинга приложения" disabled={busy}
          value={selected?.mode === 'stable' ? selected.tolerance ?? 200 : 200}
          onSave={(ms) => save('stable', ms)} />
      )}
      {mode === 'country' && (
        <select className="field rule-exit-select" aria-label="Страна выхода" value={selected?.mode === 'country' ? selected.country : ''} disabled={busy} onChange={(event) => void save('country', event.target.value)}>
          <option value="" disabled>Выберите страну</option>
          {regions.map(({ code, label }) => <option value={code} key={code}>{label}</option>)}
        </select>
      )}
      {mode === 'node' && (
        <select className="field rule-exit-select" aria-label="Сервер выхода" value={node} disabled={busy || !profile?.nodes.length} onChange={(event) => void save('node', event.target.value)}>
          <option value="" disabled>{profile?.nodes.length ? 'Выберите сервер' : 'В подписке нет серверов'}</option>
          {profile?.nodes.map(({ name }) => <option value={name} key={name}>{name}</option>)}
        </select>
      )}
    </div>
  );
}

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

      {state.platform === 'win32' && <ExitPicker rule={rule} state={state} />}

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
          <Toggle on={armed} disabled={firewallBusy || !rule.path || (!armed && (rule.action !== 'vpn' || Boolean(rule.trustedWifi || rule.vpnExit)))} onChange={switching} />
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

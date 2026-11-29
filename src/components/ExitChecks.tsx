import { useState } from 'react';
import { halo } from '../api';

const CHANNELS = [['wifi', 'Wi-Fi'], ['ethernet', 'Ethernet'], ['vpn', 'VPN']] as const;
type Channel = typeof CHANNELS[number][0];
type Result = { ip: string; country: string | null; route: string; checkedAt: number };
type Check = { busy?: boolean; error?: string; result?: Result };

export function ExitChecks({ connected }: { connected: boolean }) {
  const [checks, setChecks] = useState<Partial<Record<Channel, Check>>>({});

  async function check(channel: Channel) {
    setChecks((previous) => ({ ...previous, [channel]: { result: previous[channel]?.result, busy: true } }));
    try {
      const result = await halo.call<Result>('apps:probe', channel);
      setChecks((previous) => ({ ...previous, [channel]: { result } }));
    } catch (error) {
      setChecks((previous) => ({ ...previous, [channel]: { result: previous[channel]?.result, error: (error as Error).message } }));
    }
  }

  return (
    <details className="card">
      <summary>Проверить выход в интернет</summary>
      <div className="col">
        <span className="muted">Сервис определения IP и страны · ipinfo.io</span>
        <button className="btn sm" disabled={!connected || Object.values(checks).some((item) => item.busy)} onClick={() => CHANNELS.forEach(([channel]) => void check(channel))}>Проверить все</button>
        {CHANNELS.map(([channel, name]) => {
          const state = checks[channel];
          const result = state?.result;
          return (
            <div className="row-between" key={channel}>
              <button className="btn sm" disabled={!connected || state?.busy} onClick={() => check(channel)}>{name}</button>
              <span aria-live="polite" className={state?.error ? 'orange-text' : 'muted'}>
                {state?.busy ? 'Проверка…' : state?.error}
                {result && <> {result.route} · {result.ip} · {result.country || 'Страна не определена'} · {new Date(result.checkedAt).toLocaleTimeString()}</>}
              </span>
            </div>
          );
        })}
      </div>
    </details>
  );
}

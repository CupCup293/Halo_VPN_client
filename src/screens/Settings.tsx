// Настройки: сеть, DNS, приложение, обход блокировок.
import { useEffect, useRef, useState } from 'react';
import { Card, Collapse, Segmented, Toggle, PingSlider } from '../components/ui';
import { useHalo } from '../store';
import { halo, type UpdateState } from '../api';
import { geoDiagnosticReport, updateDiagnosticReport } from '../geo-diagnostics';

export function Settings() {
  const { state, run, toast, go } = useHalo();
  const [developer, setDeveloper] = useState(() => {
    try { return localStorage.getItem('halo:developer') === '1'; } catch { return false; }
  });
  const [port, setPort] = useState<string | null>(null);
  const [doh, setDoh] = useState<string | null>(null);
  if (!state) return null;
  const s = state.settings;
  const set = (p: object) => run('settings:set', p);
  const handleFieldKey = (event: React.KeyboardEvent<HTMLInputElement>, reset: () => void) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      event.currentTarget.blur();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      reset();
    }
  };
  const windows = (state.platform ?? 'win32') === 'win32';
  const geoHint = state.geo?.waitingReconnect ? 'Переподключите VPN, чтобы применить геобазы.' : 'Загрузите геобазы отдельно ниже.';
  const geoReport = state.geo?.diagnostic ? geoDiagnosticReport(state.geo.diagnostic, state.version ?? "—", state.geo.version) : '';
  const copyGeoReport = async () => {
    try {
      await halo.call<void>('clipboard:write', geoReport);
      toast('Отчёт скопирован', undefined, 'success');
    } catch {
      toast('Не удалось скопировать отчёт', undefined, 'error');
    }
  };

  return (
    <div className="screen">
      <header className="screen-head">
        <h1>Настройки</h1>
      </header>
      <div className="settings-grid">
        <div className="col gap">
          <h3 className="group-title">Сеть</h3>
          <Card className="settings-list">
            <Row title="TUN-режим" hint={windows ? 'Весь трафик системы через Halo, нужен для правил приложений' : 'Весь трафик системы через Halo; нужны права root или CAP_NET_ADMIN у ядра'}>
              <Toggle on={s.tun} onChange={(tun) => set({ tun })} />
            </Row>
            {windows && <ServiceRow />}
            {windows && (
              <Row title="Игровой режим совместимости" hint={s.tun
                ? 'Известные игры подключаются напрямую автоматически; личные правила и блокировки важнее. Не скрывает VPN и не гарантирует отсутствие банов.'
                : 'Для автоматических маршрутов игр включите TUN.'}>
                <div className="col gap" title={state.gameCompatibility?.supported.join(', ')}>
                  <Toggle on={!!s.gameCompatibility} disabled={!s.tun && !s.gameCompatibility}
                    onChange={(gameCompatibility) => set({ gameCompatibility })} />
                  {s.gameCompatibility && s.tun && (
                    <small className="muted">{!state.connected ? 'При подключении VPN'
                      : state.gameCompatibility?.active.length ? `Напрямую: ${state.gameCompatibility.active.join(', ')}`
                      : 'Ожидание игрового трафика'}</small>
                  )}
                </div>
              </Row>
            )}
            <Row title="Умный резерв" hint="Если выбранный сервер недоступен, новые соединения пойдут через рабочий VPN-узел">
              <Toggle on={s.smartReserve} onChange={(smartReserve) => set({ smartReserve })} />
            </Row>
            <div className="setting">
              <PingSlider label="Автопинг · допуск для «Авто»" value={s.autoTolerance ?? 30}
                onSave={(autoTolerance) => set({ autoTolerance })} />
            </div>
            <Row title="Системный прокси" hint="Для браузеров и приложений">
              <Toggle on={s.systemProxy} onChange={(systemProxy) => set({ systemProxy })} />
            </Row>
            <Row title="Разрешить LAN" hint="Раздавать прокси в локальную сеть">
              <Toggle on={s.allowLan} onChange={(allowLan) => set({ allowLan })} />
            </Row>
            <Row title="Смешанный порт" hint="HTTP и SOCKS5 на одном порту">
              <input
                className="field mono"
                style={{ width: 90 }}
                value={port ?? String(s.mixedPort)}
                inputMode="numeric"
                aria-label="Смешанный порт"
                onChange={(e) => setPort(e.target.value)}
                onKeyDown={(e) => handleFieldKey(e, () => setPort(null))}
                onBlur={() => {
                  if (port !== null) {
                    const value = port.trim();
                    const n = Number(value);
                    if (!/^\d+$/.test(value) || n < 1024 || n > 65535) toast('Порт должен быть целым числом от 1024 до 65535', undefined, 'error');
                    else if (n !== s.mixedPort) set({ mixedPort: n });
                  }
                  setPort(null);
                }}
              />
            </Row>
            <Row title="Блокировать рекламу" hint={state.geo?.unavailable ? geoHint : 'Список category-ads-all'}>
              <span title={state.geo?.unavailable ? geoHint : undefined}>
                <Toggle on={s.adblock} disabled={state.geo?.unavailable && !s.adblock} onChange={(adblock) => set({ adblock })} />
              </span>
            </Row>
          </Card>
        </div>

        <div className="col gap">
          <h3 className="group-title">DNS</h3>
          <Card className="settings-list" delay={0.04}>
            <Row title="Режим">
              <Segmented
                size="sm"
                value={s.dnsMode}
                options={[
                  { value: 'fake-ip', label: 'fake-ip' },
                  { value: 'redir-host', label: 'redir-host' },
                ]}
                onChange={(dnsMode) => set({ dnsMode })}
              />
            </Row>
            <Row title="DoH для заблокированных" hint={state.geo?.unavailable ? geoHint : 'Запросы идут внутри туннеля'}>
              <input
                className="field mono"
                style={{ width: 230 }}
                value={doh ?? s.doh}
                disabled={state.geo?.unavailable}
                title={state.geo?.unavailable ? geoHint : undefined}
                aria-label="DoH для заблокированных"
                onChange={(e) => setDoh(e.target.value)}
                onKeyDown={(e) => handleFieldKey(e, () => setDoh(null))}
                onBlur={() => {
                  const input = doh?.trim();
                  if (input !== undefined && input !== s.doh) set({ doh: input });
                  setDoh(null);
                }}
              />
            </Row>
          </Card>

          <h3 className="group-title">Запуск</h3>
          <Card className="settings-list" delay={0.08}>
            <Row title={windows ? 'Запускать вместе с Windows' : 'Запускать при входе в систему'} hint="Halo стартует при входе в систему">
              <Toggle on={s.launchAtLogin} onChange={(launchAtLogin) => set({ launchAtLogin })} />
            </Row>
            <Row title="Подключаться при запуске" hint="VPN включается сам, без нажатия кнопки">
              <Toggle on={s.autoConnect} onChange={(autoConnect) => set({ autoConnect })} />
            </Row>
            <Row title="Запускать свёрнутым в трей" hint="Окно не открывается — Halo тихо работает в трее">
              <Toggle on={s.startHidden} onChange={(startHidden) => set({ startHidden })} />
            </Row>
          </Card>

          <h3 className="group-title">Приложение</h3>
          <Card className="settings-list" delay={0.1}>
            <UpdateRow />
            <Row title={windows ? 'Автообновление' : 'Проверять обновления'} hint={windows
              ? 'Каждые 6 часов Halo проверяет и скачивает обновления. При активном VPN запросит перезапуск, при отключённом установит автоматически.'
              : 'Каждые 6 часов. В Linux установите новую версию со страницы релиза.'}>
              <Toggle on={s.autoUpdateApp ?? true} onChange={(autoUpdateApp) => set({ autoUpdateApp })} />
            </Row>
            <Row title="Discord Rich Presence" hint="Показывать Halo VPN и время работы в профиле Discord, в том числе в трее. Сервер и IP скрыты.">
              <Toggle label="Discord Rich Presence" on={!!s.discordPresence}
                onChange={(discordPresence) => set({ discordPresence })} />
            </Row>
            <Row title="Режим разработчика" hint="Предпросмотр экрана первого запуска">
              <Toggle on={developer} onChange={(on) => {
                setDeveloper(on);
                try { localStorage.setItem('halo:developer', on ? '1' : '0'); }
                catch { toast('Режим изменён только до перезапуска Halo'); }
              }} />
            </Row>
            {developer && <button className="btn sm preview-welcome" onClick={() => go('welcome')}>Показать приветственный экран</button>}
            <Row title="Ядро" hint="Поставляется и обновляется вместе с Halo VPN">
              <span className="field">{state.coreVersion}</span>
            </Row>
          </Card>

          <h3 className="group-title">Обход блокировок</h3>
          <Card className="settings-list" delay={0.12}>
            <Row
              title="Списки блокировок"
              hint={
                state.geo?.updating
                  ? 'Обновляем… при подключении — через VPN'
                  : state.geo?.error
                    ? state.geo.error
                    : state.geo?.updatedAt
                      ? `Обновлены ${new Date(state.geo.updatedAt).toLocaleString('ru-RU', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' })}`
                      : state.geo?.bundled
                        ? 'Встроенная база — работает без интернета'
                        : windows ? 'Геобазы можно загрузить отдельно. Обычный VPN доступен без них.' : 'Скачаются при первом подключении'
              }
            >
              <button className="btn sm" disabled={!!state.geo?.updating} onClick={() => run('geo:update')}>
                {state.geo?.updating ? <span className="spinner" /> : null} Обновить сейчас
              </button>
            </Row>
            {geoReport && (
              <Row title="Диагностика обновления геобаз">
                <div className="col gap">
                  <pre className="muted" style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', margin: 0 }}>{geoReport}</pre>
                  <button className="btn sm" onClick={copyGeoReport}>Копировать отчёт</button>
                </div>
              </Row>
            )}
            <Row title="Обновлять списки ежедневно">
              <Toggle on={s.autoUpdateLists} onChange={(autoUpdateLists) => set({ autoUpdateLists })} />
            </Row>
            <Row title="Источник списков">
              <span className="field">runetfreedom (РКН + геоблок)</span>
            </Row>
            {state.geo?.version && (
              <Row title="Версия геобаз" hint={state.geo.waitingReconnect ? 'Будет применена при следующем подключении' : state.geo.reason || undefined}>
                <span className="field" title={state.geo.version}>{state.geo.version.slice(0, 12)}</span>
              </Row>
            )}
          </Card>
        </div>
      </div>
      <CoreLogs />
    </div>
  );
}

/** Последние строки журнала ядра — чтобы понять, почему не подключается. */
function CoreLogs() {
  const [open, setOpen] = useState(false);
  const [lines, setLines] = useState<{ t: number; line: string }[]>([]);
  const [historyFailed, setHistoryFailed] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const followTail = useRef(true);
  const [following, setFollowing] = useState(true);
  const jumpToLatest = () => {
    followTail.current = true;
    setFollowing(true);
    box.current?.scrollTo({ top: box.current.scrollHeight });
  };
  useEffect(() => {
    if (!open) return;
    followTail.current = true;
    setFollowing(true);
    let closed = false;
    let pending: { t: number; line: string }[] | null = [];
    setHistoryFailed(false);
    const off = halo.onLog((entry) => {
      if (closed) return;
      if (pending) pending = [...pending.slice(-199), entry];
      setLines((prev) => [...prev.slice(-199), entry]);
    });
    halo.call<{ t: number; line: string }[]>('core:logs').then((history) => {
      if (closed || !pending) return;
      const previous = history.slice(-200);
      let overlap = Math.min(previous.length, pending.length);
      while (overlap && !pending.slice(0, overlap).every((entry, index) => {
        const known = previous[previous.length - overlap + index];
        return entry.t === known.t && entry.line === known.line;
      })) overlap--;
      setLines([...previous, ...pending.slice(overlap)].slice(-200));
      pending = null;
    }).catch(() => {
      pending = null;
      if (!closed) setHistoryFailed(true);
    });
    return () => { closed = true; off(); };
  }, [open]);
  useEffect(() => {
    if (followTail.current) box.current?.scrollTo({ top: box.current.scrollHeight });
  }, [lines]);
  const clean = (line: string) => line.replace(/^time="[^"]+"\s*/, '').replace(/^level=/, '');
  return (
    <div className="col gap">
      <div className="row-between">
        <h3 className="group-title">Журнал ядра</h3>
        <button className="link" onClick={() => setOpen(!open)}>
          {open ? 'Скрыть' : 'Показать'}
        </button>
      </div>
      <Collapse open={open}>
        <div className="card logs" ref={box} onScroll={({ currentTarget }) => {
          const atEnd = currentTarget.scrollHeight - currentTarget.scrollTop - currentTarget.clientHeight < 16;
          followTail.current = atEnd;
          setFollowing(atEnd);
        }}>
          {historyFailed && <div className="muted">Не удалось загрузить предыдущие записи. Новые появятся здесь.</div>}
          {lines.length ? lines.map((l, i) => <div key={i} className={/level=(error|fatal)/.test(l.line) ? 'orange' : /level=warn/.test(l.line) ? 'accent' : ''}>{clean(l.line)}</div>) : !historyFailed && <span className="muted">Пусто — ядро ещё не запускалось</span>}
        </div>
        {!following && <button className="btn sm logs-jump" onClick={jumpToLatest}>К последним записям</button>}
      </Collapse>
    </div>
  );
}

function updateProgress(u: UpdateState | null | undefined) {
  const ratio = u?.progress;
  return typeof ratio === 'number' && Number.isFinite(ratio) ? Math.min(100, Math.max(0, Math.round(ratio * 100))) : 0;
}

export function updateHint(u: UpdateState | null | undefined) {
  if (!u) return 'Проверка обновлений недоступна';
  if (u.preparingRecovery) {
    const pct = typeof u.recoveryProgress === 'number' ? ` · ${Math.round(u.recoveryProgress * 100)}%` : '';
    return `Сохраняем установщик для возврата и копию настроек${pct}. VPN пока не отключается.`;
  }
  switch (u.status) {
    case 'checking':
      return 'Проверяем GitHub…';
    case 'latest':
      return 'Установлена последняя версия';
    case 'available':
      return u.canInstall ? `Доступна версия ${u.latest}` : `Доступна версия ${u.latest} — скачайте её со страницы релиза`;
    case 'downloading':
      return `Скачиваем ${u.latest}${u.progress ? ` · ${updateProgress(u)}%` : '…'}`;
    case 'ready':
      return u.error || `Версия ${u.latest} проверена. Перед установкой Halo сохранит прежнюю версию и копию настроек.`;
    case 'error':
      return u.error || 'Ошибка обновления';
    default:
      return 'Обновления ещё не проверялись';
  }
}

/** Версия Halo и обновление: проверить → скачать (SHA-256 сверяется) → установить и перезапустить. */
function UpdateRow() {
  const { state, run, toast } = useHalo();
  const [busy, setBusy] = useState(false);
  const [notes, setNotes] = useState(false);
  if (!state) return null;
  const u = state.update;
  const act = async (channel: string) => {
    setBusy(true);
    await run(channel);
    setBusy(false);
  };
  const newer = !!u?.latest && u.latest !== u.current && u.status !== 'latest';
  const working = busy || u?.preparingRecovery || u?.status === 'checking' || u?.status === 'downloading';
  const report = u?.diagnostic ? updateDiagnosticReport(u.diagnostic, u.current) : '';
  const copyUpdateReport = async () => {
    try {
      await halo.call<void>('clipboard:write', report);
      toast('Отчёт скопирован', undefined, 'success');
    } catch {
      toast('Не удалось скопировать отчёт', undefined, 'error');
    }
  };
  return (
    <>
      <Row title={`Halo ${state.version ?? u?.current ?? ''}`} hint={updateHint(u)}>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
          {u?.status === 'ready' && u.canInstall ? (
            <button className="btn btn-accent sm" disabled={working} onClick={() => act('update:install')}>
              Установить и перезапустить
            </button>
          ) : newer && u?.canInstall ? (
            <button className="btn btn-accent sm" disabled={working} onClick={() => act('update:download')}>
              {u?.status === 'downloading' ? <span className="spinner" /> : null} {u?.status === 'error' ? 'Повторить загрузку' : 'Скачать обновление'}
            </button>
          ) : newer ? (
            <button className="btn btn-accent sm" onClick={() => run('update:page')}>
              Страница релиза
            </button>
          ) : null}
          {u?.diagnostic?.code === 'RECOVERY_PREP_FAILED' && (
            <button className="btn sm" onClick={() => run('update:page')}>Страница релиза</button>
          )}
          <button className="btn sm" disabled={working || u?.status === 'ready'} onClick={() => act('update:check')}>
            {u?.status === 'checking' ? <span className="spinner" /> : null} Проверить
          </button>
        </div>
      </Row>
      {u?.recoveryVersion ? (
        <Row title={`Возврат к Halo ${u.recoveryVersion}`} hint="Предыдущий установщик и копия настроек сохранены на этом компьютере">
          <button className="btn sm" disabled={working} onClick={() => act('update:recovery')}>Открыть папку</button>
        </Row>
      ) : u?.recoveryFallback && (
        <Row title={`Комплект для возврата к Halo ${u.recoveryFallback}`} hint="Скачает прежний установщик и сохранит копию текущих настроек; ничего не переустановит">
          <button className="btn sm" disabled={working} onClick={() => act('update:recovery:prepare')}>Сохранить комплект</button>
        </Row>
      )}
      {report && (
        <Row title="Диагностика обновления Halo">
          <div className="col gap">
            <pre className="muted" style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', margin: 0 }}>{report}</pre>
            <button className="btn sm" onClick={copyUpdateReport}>Копировать отчёт</button>
          </div>
        </Row>
      )}
      {u?.status === 'downloading' && (
        <div className="update-progress" role="progressbar" aria-label="Загрузка обновления Halo"
          aria-valuemin={0} aria-valuemax={100} aria-valuenow={updateProgress(u)}>
          <div style={{ width: `${updateProgress(u)}%` }} />
        </div>
      )}
      {newer && u?.notes && (
        <div className="update-notes">
          <button className="link" onClick={() => setNotes(!notes)}>
            {notes ? 'Скрыть список изменений' : `Что нового в ${u.latest}`}
          </button>
          <Collapse open={notes}>
            <pre>{u.notes}</pre>
          </Collapse>
        </div>
      )}
    </>
  );
}

function ServiceRow() {
  const { state, toast } = useHalo();
  const [busy, setBusy] = useState(false);
  if (!state) return null;
  const sv = state.service;
  const act = async (channel: string, done: string) => {
    setBusy(true);
    try {
      await halo.call(channel);
      toast(done, undefined, 'success');
    } catch (e) {
      toast((e as Error).message, undefined, 'error');
    } finally {
      setBusy(false);
    }
  };
  const hint = !sv.installed
    ? 'Не установлена — TUN требует запуска от администратора'
    : !sv.running
      ? `Установлена, но не отвечает${sv.error ? `: ${sv.error}` : ''}`
      : sv.outdated
        ? 'Halo уже обновлён. Подтвердите обновление службы Windows, чтобы TUN запустил новое ядро'
        : 'Работает — TUN включается без прав администратора';
  return (
    <Row title="Служба Halo" hint={hint}>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
        <button className="btn sm" disabled={busy} onClick={() => act('admin:relaunch', 'Запрошен запуск Halo от администратора')}>
          Запустить от администратора
        </button>
        <button className="btn btn-accent sm" disabled={busy || (state.settings.tun && sv.running && !sv.outdated)} onClick={() => act('service:enable-tun', 'Служба Halo и TUN включены')}>
          Включить службу и TUN
        </button>
        {sv.installed && (
          <button className="btn sm" disabled={busy} onClick={() => act('service:uninstall', 'Служба Halo удалена')}>
            Удалить
          </button>
        )}
        {(!sv.installed || !sv.running || sv.outdated) && (
          <button className="btn btn-accent sm" disabled={busy} onClick={() => act('service:install', 'Служба Halo установлена')}>
            {busy ? 'Ждём Windows…' : sv.outdated ? 'Обновить службу' : sv.installed ? 'Переустановить' : 'Установить службу'}
          </button>
        )}
      </div>
    </Row>
  );
}

function Row({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="setting">
      <div className="grow col">
        <span className="setting-title">{title}</span>
        {hint && <span className="muted">{hint}</span>}
      </div>
      {children}
    </div>
  );
}

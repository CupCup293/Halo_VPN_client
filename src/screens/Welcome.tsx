import { useEffect, useRef, useState } from 'react';
import { halo } from '../api';
import { Icon, Toggle } from '../components/ui';
import { useHalo } from '../store';
import { updateHint } from './Settings';

// Accept a single address. Never pass arbitrary clipboard text to the network.
function subscriptionAddress(text: string) {
  const value = text.trim();
  if (!/^https?:\/\/[^\s]+$/i.test(value)) return null;
  try { return new URL(value).href; } catch { return null; }
}

function Orbit() {
  return (
    <div className="welcome-orbit" aria-hidden="true">
      <svg viewBox="0 0 280 160" fill="none">
        <defs>
          <linearGradient id="orbit" x1="0%" y1="0%" x2="95%" y2="100%">
            <stop stopColor="#c2d5ff" /><stop offset="1" stopColor="#5164fa" />
          </linearGradient>
        </defs>
        <circle className="orbit-dashes" cx="140" cy="80" r="73" stroke="#758fff" strokeOpacity=".22" strokeDasharray="2 6" />
        <circle cx="140" cy="80" r="57" fill="#22294b" stroke="#445798" />
        <ellipse cx="140" cy="80" rx="118" ry="27" transform="rotate(-20 140 80)" stroke="url(#orbit)" strokeWidth="2" />
        <g transform="rotate(-20 140 80)">
          <circle className="orbit-light" r="5" fill="#d0d9ff" />
          <circle className="orbit-light opposite" r="3" fill="#96aaff" />
        </g>
        <circle cx="140" cy="80" r="47" fill="#1c2140" stroke="url(#orbit)" strokeWidth="3" />
        <path d="M140 53v25m-13-17a24 24 0 1 0 26 0" stroke="#bdcbff" strokeWidth="5" strokeLinecap="round" />
      </svg>
    </div>
  );
}

const baseSteps = ['Подписка', 'Подключение'];
const lights = Array.from({ length: 22 }, (_, i) => ({
  left: (i % 2 ? 72 : 2) + ((i * 13.73) % 26) + '%',
  top: 8 + ((i * 23.89) % 89) + '%',
  animationDuration: 6 + (i % 7) + 's',
  animationDelay: -(i * 1.53) + 's',
}));

export function Welcome({ onClose }: { onClose: () => void }) {
  const { state } = useHalo();
  const [step, setStep] = useState(0);
  const [manual, setManual] = useState(false);
  const [url, setUrl] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const lock = useRef(false);
  const update = state?.update;
  const newer = Boolean(update?.latest && update.latest !== update.current &&
    ['available', 'downloading', 'ready', 'error'].includes(update.status));
  const steps = newer ? [...baseSteps, 'Обновления'] : baseSteps;
  useEffect(() => {
    if (step === 2 && !newer) onClose();
  }, [step, newer, onClose]);
  if (!state || (step === 2 && !newer)) return null;
  const windows = state.platform === 'win32';
  const tunReady = state.settings.tun && (!windows || (state.service.running && !state.service.outdated));
  const updating = update?.preparingRecovery || update?.status === 'checking' || update?.status === 'downloading';
  const auto = state.settings.autoUpdateApp;
  const next = (page: number) => { setError(''); setStep(page); };

  async function perform(label: string, action: () => Promise<unknown>) {
    if (lock.current) return;
    lock.current = true;
    setError('');
    setBusy(label);
    try { await action(); }
    catch (e) { setError(e instanceof Error ? e.message : 'Не удалось выполнить действие. Попробуйте ещё раз.'); }
    finally { lock.current = false; setBusy(''); }
  }

  function addSubscription(fromClipboard: boolean) {
    return perform('Проверяем подписку…', async () => {
      const raw = fromClipboard ? await halo.call<string>('clipboard:read').catch(() => '') : url;
      const link = subscriptionAddress(raw || '');
      if (!link) {
        setManual(true);
        if (!fromClipboard) setError('Введите одну ссылку, начинающуюся с https:// или http://');
        return;
      }
      if (!state?.profiles.some((profile) => profile.url === link)) {
        try {
          const id = await halo.call<string>('profile:add', link);
          if (!id) throw new Error();
        } catch {
          setManual(true);
          setError('Не удалось загрузить подписку. Проверьте ссылку и подключение к интернету.');
          return;
        }
      }
      setUrl('');
      next(1);
    });
  }

  const checkAction = update?.status === 'ready' ? 'install'
    : update?.status === 'available' ? update.canInstall ? 'download' : 'page' : 'check';
  const updateLabels = { check: 'Проверить сейчас', download: 'Скачать', install: 'Установить и перезапустить', page: 'Открыть релиз' };
  return (
    <main className="welcome page-in">
      <div className="halo-lights" aria-hidden="true">
        {lights.map((style, index) => <i key={index} style={style} />)}
      </div>
      <ol className="welcome-steps" aria-label="Начальная настройка">
        {steps.map((label, index) => (
          <li key={label} aria-current={index === step ? 'step' : undefined} className={index <= step ? 'lit' : ''}>
            <span>{index < step ? <Icon name="check" size={14} /> : index + 1}</span>{label}
          </li>
        ))}
      </ol>
      <section key={step} aria-busy={!!busy}>
        {step === 0 && <>
          <Orbit />
          <h1>Добро пожаловать в <span>Halo VPN</span></h1>
          <p>{manual ? 'Вставьте ссылку, которую вы получили от VPN-провайдера.' : 'Скопируйте ссылку на подписку. По нажатию кнопки Halo прочитает её из буфера обмена и загрузит серверы.'}</p>
          {manual ? (
            <form className="welcome-form" onSubmit={(event) => { event.preventDefault(); void addSubscription(false); }}>
              <input autoFocus aria-label="Ссылка на подписку" type="password" autoComplete="off" spellCheck={false}
                placeholder="https://…" value={url} disabled={!!busy} onChange={(e) => { setUrl(e.target.value); setError(''); }} />
              <button className="btn btn-accent" disabled={!!busy || !url.trim()}>{busy || 'Добавить'}</button>
            </form>
          ) : (
            <div className="welcome-actions">
              <button className="btn btn-accent" disabled={!!busy} onClick={() => void addSubscription(true)}>
                <Icon name="link" />{busy || 'Добавить подписку'}
              </button>
            </div>
          )}
          {state.profiles.length > 0
            ? <button className="setup-link" disabled={!!busy} onClick={() => next(1)}>Продолжить с текущей подпиской</button>
            : !manual && <button className="setup-link" disabled={!!busy} onClick={() => setManual(true)}>Ввести ссылку вручную</button>}
        </>}
        {step === 1 && <>
          <div className="setup-icon"><Icon name="shield" size={42} /></div>
          <h1>{tunReady ? 'TUN уже включён' : 'Включить режим TUN?'}</h1>
          <p>TUN позволяет направлять через Halo трафик приложений, которые игнорируют системный прокси.</p>
          <div className="setup-note">
            <Icon name="check" /><span>Подписка готова. Выбрать узел можно в разделе «Серверы».</span>
          </div>
          {!tunReady && <small>{windows
            ? 'Windows может запросить разрешение на установку службы Halo. Активное соединение прервётся на время настройки.'
            : 'Для запуска TUN в Linux ядру нужны права на управление сетью.'}</small>}
          <div className="welcome-actions">
            <button className="btn btn-accent" disabled={!!busy} onClick={() => {
              if (tunReady) return next(2);
              void perform('Включаем TUN…', async () => {
                if (windows) await halo.call('service:enable-tun');
                else await halo.call('settings:set', { tun: true });
                next(2);
              });
            }}>{busy || (tunReady ? (newer ? 'Далее' : 'Готово') : windows ? 'Включить службу и TUN' : 'Включить TUN')}</button>
          </div>
        </>}
        {step === 2 && <>
          <div className="setup-icon"><Icon name="refresh" size={42} /></div>
          <h1>Доступна версия <span>Halo VPN {update?.latest}</span></h1>
          <p>{windows ? 'С автообновлением Halo проверяет версию каждые 6 часов. При активном VPN запросит перезапуск, при отключённом установит обновление автоматически.'
            : 'Halo может проверять версию каждые 6 часов. В Linux установка выполняется вручную.'}</p>
          <div className="setup-options">
            <div className="row-between"><b>{windows ? 'Автообновление' : 'Проверять обновления'}</b>
              <Toggle label={windows ? 'Автообновление' : 'Проверять обновления'} on={auto} disabled={!!busy} onChange={(on) => void perform('Сохраняем…', () => halo.call('settings:set', { autoUpdateApp: on }))} />
            </div>
            <div className="row-between">
              <span role="status">{updateHint(update)}</span>
              <button className="btn sm" disabled={!!busy || updating} onClick={() => void perform('Проверяем…', () => halo.call('update:' + checkAction))}>
                {updateLabels[checkAction]}
              </button>
            </div>
          </div>
          <div className="welcome-actions"><button className="btn btn-accent" disabled={!!busy} onClick={onClose}>Готово</button></div>
        </>}
        {error && <div role="alert" className="setup-error">{error}</div>}
      </section>
      {step < 2 ? <button className="welcome-skip" disabled={!!busy} onClick={() => step === 0 ? onClose() : next(2)}>Пропустить</button>
        : <button className="welcome-skip" disabled={!!busy} onClick={() => next(1)}>Назад</button>}
    </main>
  );
}

// Демо-мост для просмотра интерфейса в обычном браузере (npm run vite) — без Electron и ядра.
import type { State } from './api';

const nodes = [
  ['🇯🇵 Токио-03', 'vless', true],
  ['🇰🇿 Алматы-01', 'ss', false],
  ['🇸🇬 Сингапур-01', 'hysteria2', false],
  ['🇳🇱 Амстердам-02', 'vless', true],
  ['🇩🇪 Франкфурт-01', 'tuic', false],
  ['🇫🇮 Хельсинки-01', 'trojan', false],
  ['🇹🇷 Стамбул-02', 'vless', false],
  ['🇺🇸 Нью-Йорк-04', 'hysteria2', false],
] as const;

export function installMock() {
  let state: State = {
    profiles: [
      {
        id: 'p1',
        name: 'Основная',
        url: 'https://example.com/sub',
        format: 'Clash YAML',
        nodes: nodes.map(([name, type, reality]) => ({ name, type, server: '45.76.12.34', reality })),
        usage: { upload: 4e9, download: 58.4e9, total: 200e9, expire: Date.now() + 28 * 864e5 },
        updatedAt: Date.now() - 5 * 60e3,
      },
      {
        id: 'p2',
        name: 'Резерв',
        url: 'https://example.org/sub',
        format: 'Base64',
        nodes: nodes.slice(4).map(([name, type, reality]) => ({ name, type, server: '45.76.12.35', reality })),
        usage: { upload: 1e9, download: 9e9, total: 100e9, expire: Date.now() + 60 * 864e5 },
        updatedAt: Date.now() - 50 * 60e3,
      },
      {
        id: 'halo-all-subscriptions',
        name: 'Все подписки',
        url: '',
        merged: true,
        sources: 2,
        format: 'Объединено подписок: 2',
        nodes: [...nodes, ...nodes.slice(4)].map(([name, type, reality]) => ({ name, type, server: '45.76.12.34', reality })),
        usage: { upload: 5e9, download: 67.4e9, total: 300e9, expire: Date.now() + 60 * 864e5 },
        updatedAt: Date.now() - 5 * 60e3,
      },
    ],
    subscriptionPool: { id: 'halo-all-subscriptions', scanning: false, selected: 'p1', scores: [{ id: 'p1', name: 'Основная', working: 7, total: 8, median: 52 }] },
    activeProfileId: 'p1',
    settings: {
      mode: 'blocked',
      tun: true,
      gameCompatibility: false,
      systemProxy: true,
      mixedPort: 7890,
      allowLan: false,
      dnsMode: 'fake-ip',
      doh: 'https://1.1.1.1/dns-query',
      categories: { rkn: true, youtube: true, meta: true, twitter: true, ai: true, discord: true, telegram: true, spotify: false, torrents: false },
      otherApps: 'rules',
      adblock: false,
      autoUpdateLists: true,
      launchAtLogin: true,
      autoConnect: true,
      smartReserve: true,
      autoTolerance: 30,
      startHidden: true,
      updateSubsHours: 12,
      updateViaProxy: false,
      discordPresence: false,
      autoUpdateApp: true,
    },
    appRules: [
      { process: 'Discord.exe', name: 'Discord', action: 'vpn' },
      { process: 'Telegram.exe', name: 'Telegram', action: 'vpn' },
      { process: 'chrome.exe', name: 'Google Chrome', action: 'rules' },
      { process: 'steam.exe', name: 'Steam', action: 'direct' },
    ],
    userSites: [{ domain: 'rutracker.org', action: 'vpn' }],
    categories: { rkn: 'Реестр РКН', youtube: 'YouTube', meta: 'Instagram · Facebook', twitter: 'X (Twitter)', ai: 'AI-сервисы', discord: 'Discord', telegram: 'Telegram', spotify: 'Spotify', torrents: 'Торрент-трекеры' },
    connected: true,
    connectedAt: Date.now() - 8077e3,
    platform: 'win32',
    coreVersion: 'mihomo 1.19',
    version: '1.6.0',
    update: { status: 'available', current: '1.6.0', latest: '1.7.0', canInstall: true, notes: '— Демо-релиз\n— Исправления', checkedAt: Date.now() },
    conflicts: [],
    service: { installed: false, running: false, outdated: false },
  };
  const listeners: Record<string, ((p: unknown) => void)[]> = {};
  const emit = (ch: string, p: unknown) => (listeners[ch] || []).forEach((f) => f(p));
  const on = (ch: string) => (cb: (p: never) => void) => {
    (listeners[ch] ||= []).push(cb as (p: unknown) => void);
    return () => (listeners[ch] = listeners[ch].filter((f) => f !== cb));
  };
  setInterval(() => emit('traffic', { down: 30e6 + Math.random() * 25e6, up: 4e6 + Math.random() * 3e6 }), 1000);
  const delays = Object.fromEntries(nodes.map(([n], i) => [n, [38, 29, 52, 61, 64, 71, 84, 118][i]]));

  window.halo = {
    async call<T>(ch: string, ...args: unknown[]): Promise<T> {
      const set = (patch: Partial<State>) => {
        state = { ...state, ...patch };
        emit('state', state);
      };
      switch (ch) {
        case 'state:get':
          return state as T;
        case 'vpn:toggle':
        case 'vpn:connect':
        case 'vpn:disconnect': {
          const connected = ch === 'vpn:toggle' ? !state.connected : ch === 'vpn:connect';
          if (connected === state.connected) return undefined as T;
          await new Promise((r) => setTimeout(r, 900));
          set({
            connected, connectedAt: connected ? Date.now() : 0,
            mainExit: connected ? state.selectedNode || nodes[0][0] : null,
          });
          return undefined as T;
        }
        case 'settings:set': {
          const p = args[0] as Partial<State['settings']>;
          set({ settings: { ...state.settings, ...p, categories: { ...state.settings.categories, ...(p.categories || {}) } } });
          return state as T;
        }
        case 'clipboard:read':
          return '' as T;
        case 'profile:add': {
          const id = crypto.randomUUID();
          set({ profiles: [...state.profiles, { ...state.profiles[0], id, name: 'Демо-подписка', url: String(args[0]) }] });
          return id as T;
        }
        case 'service:enable-tun':
          set({ settings: { ...state.settings, tun: true }, service: { installed: true, running: true, outdated: false } });
          return undefined as T;
        case 'service:install':
          await new Promise((r) => setTimeout(r, 900));
          set({ service: { installed: true, running: true, outdated: false } });
          return undefined as T;
        case 'profile:select':
          set({ activeProfileId: args[0] as string, selectedNode: null });
          return undefined as T;
        case 'proxy:select':
          set({
            selectedNode: args[0] as string,
            mainExit: state.connected ? (args[0] === 'Авто · лучший' ? nodes[0][0] : args[0] as string) : null,
          });
          return true as T;
        case 'update:check':
          await new Promise((r) => setTimeout(r, 600));
          set({ update: { ...state.update!, status: 'available', checkedAt: Date.now() } });
          return state.update as T;
        case 'update:download':
          for (let i = 1; i <= 10; i++) {
            await new Promise((r) => setTimeout(r, 150));
            emit('update', (state = { ...state, update: { ...state.update!, status: 'downloading', progress: i / 10 } }).update);
          }
          set({ update: { ...state.update!, status: 'ready', progress: 1 } });
          return state.update as T;
        case 'geo:update':
          set({ geo: { updatedAt: null, updating: true, error: null } });
          await new Promise((r) => setTimeout(r, 1200));
          set({ geo: { updatedAt: Date.now(), updating: false, error: null } });
          return undefined as T;
        case 'update:install':
        case 'update:page':
          return undefined as T;
        case 'service:uninstall':
          set({ service: { installed: false, running: false, outdated: false } });
          return undefined as T;
        case 'apps:wifi':
        case 'apps:observed':
          return null as T;
        case 'apps:adapters':
          return [] as T;
        case 'apps:network-events:clear':
          set({ networkEvents: [] });
          return undefined as T;
        case 'apps:probe':
          throw new Error('Для проверки выхода запустите Halo VPN для Windows');
        case 'apps:exit:set': {
          const [process, mode, value] = args as [string, 'main' | 'country' | 'node' | 'stable', string];
          const { activeProfileId } = state;
          set({ appRules: state.appRules.map((rule) => {
            if (rule.process !== process) return rule;
            if (mode === 'stable') return { ...rule, action: 'vpn', vpnExit: { mode, tolerance: Number(value ?? 200) } };
            if (mode === 'country') return { ...rule, action: 'vpn', vpnExit: { mode, country: value } };
            if (mode === 'node' && activeProfileId) return { ...rule, action: 'vpn', vpnExit: { mode, name: value, profileId: activeProfileId } };
            return { ...rule, vpnExit: undefined };
          }) });
          return true as T;
        }
        case 'apps:rule': {
          const { action, trust, ...rule } = args[0] as Omit<State['appRules'][number], 'action'> & {
            action: State['appRules'][number]['action'] | null;
            trust?: boolean;
          };
          const others = state.appRules.filter((app) => app.process.toLowerCase() !== rule.process.toLowerCase());
          if (trust === false) delete rule.trustedWifi;
          set({ appRules: action === null ? others : [...others, { ...rule, action }] });
          return true as T;
        }
        case 'sites:set':
          set({ userSites: args[0] as State['userSites'] });
          return undefined as T;
        case 'sites:change': {
          const { domain, action } = args[0] as { domain: string; action: State['userSites'][number]['action'] | null };
          const remaining = state.userSites.filter((entry) => entry.domain !== domain);
          set({ userSites: action ? [...remaining, { domain, action }] : remaining });
          return true as T;
        }
        case 'proxies:get':
          return (state.connected ? Object.entries(delays).map(([name, delay]) => [name, delay, null]) : null) as T;
        case 'proxy:testAll':
          for (const [name, delay] of Object.entries(delays)) {
            emit('delay', { name, delay, profileId: state.activeProfileId, connectedAt: state.connectedAt,
              proxyRevision: state.proxyRevision, checkedAt: Date.now() });
          }
          return delays as T;
        case 'check:services':
          await new Promise((r) => setTimeout(r, 1200));
          return [
            { id: 'youtube', name: 'YouTube', ok: true, ms: 112, route: 'vpn' },
            { id: 'chatgpt', name: 'ChatGPT', ok: true, ms: 184, route: 'vpn' },
            { id: 'discord', name: 'Discord', ok: true, ms: 96, route: 'vpn' },
            { id: 'instagram', name: 'Instagram', ok: true, ms: 140, route: 'vpn' },
            { id: 'telegram', name: 'Telegram', ok: true, ms: 58, route: 'vpn' },
            { id: 'gosuslugi', name: 'Госуслуги', ok: true, ms: 31, route: 'direct' },
          ] as T;
        case 'check:speed':
          await new Promise((r) => setTimeout(r, 1500));
          return { mbps: 86.4 } as T;
        case 'connections:get':
          return {
            uploadTotal: 1.2e9,
            downloadTotal: 12.6e9,
            connections: [
              ['chrome.exe', 'rr4.googlevideo.com', 'GeoSite', 'ru-blocked', '🇯🇵 Токио-03', 38.6e6],
              ['Discord.exe', 'gateway.discord.gg', 'ProcessName', 'Discord.exe', '🇯🇵 Токио-03', 1.2e6],
              ['chrome.exe', 'github.com', 'Match', '', 'DIRECT', 4.1e6],
              ['steam.exe', 'cdn.steamstatic.com', 'ProcessName', 'steam.exe', 'DIRECT', 22.4e6],
            ].map(([process, host, rule, rulePayload, chain, dl], i) => ({
              id: String(i),
              process: String(process).toLowerCase(),
              metadata: { host, destinationIP: '', destinationPort: '443', process, network: 'tcp' },
              upload: 0,
              download: dl,
              start: '',
              chains: [chain],
              rule,
              rulePayload,
            })),
          } as T;
        case 'core:api-rules':
          return { rules: [{ type: 'ProcessName', payload: 'Discord.exe', proxy: 'VPN' }, { type: 'GeoSite', payload: 'ru-blocked', proxy: 'VPN' }, { type: 'Match', payload: '', proxy: 'DIRECT' }] } as T;
        case 'check:ip':
          await new Promise((r) => setTimeout(r, 700));
          return { direct: { ip: '95.24.118.7', country: 'Россия', city: 'Москва', code: 'RU' }, vpn: { ip: '45.76.12.34', country: 'Japan', city: 'Tokyo', code: 'JP' } } as T;
        case 'check:site': {
          await new Promise((r) => setTimeout(r, 800));
          const host = String(args[0]).replace(/^\w+:\/\//, '').split('/')[0];
          const ru = /\.ru$|\.рф$/.test(host);
          return { host, ok: true, ms: ru ? 34 : 140, rule: ru ? 'Match' : 'GeoSite ru-blocked', route: ru ? 'direct' : 'vpn', node: ru ? null : nodes[0][0] } as T;
        }
        case 'proxy:test':
          await new Promise((r) => setTimeout(r, 500));
          return (delays[String(args[0])] || 0) as T;
        case 'apps:installed':
          return [{ name: 'Brave', process: 'brave.exe', path: '' }, { name: 'Google Chrome', process: 'chrome.exe', path: '' }, { name: 'Steam', process: 'steam.exe', path: '' }] as T;
        case 'apps:running':
          return [{ name: 'Spotify', process: 'Spotify.exe', path: '' }, { name: 'Code', process: 'Code.exe', path: '' }] as T;
        default:
          return undefined as T;
      }
    },
    onState: on('state'),
    onTraffic: on('traffic'),
    onError: on('error'),
    onLog: on('log'),
    onDelay: on('delay'),
    onUpdate: on('update'),
  } as Window['halo'];
}

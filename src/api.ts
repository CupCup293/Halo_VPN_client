// Типы состояния и обёртка над window.halo (preload).

export type Mode = 'blocked' | 'except-ru' | 'global' | 'direct';
export type AppAction = 'vpn' | 'rules' | 'direct' | 'block' | 'wifi' | 'ethernet';
export type NetworkRoute = 'vpn' | 'wifi' | 'ethernet';
export type AppVpnExit = { mode: 'stable'; tolerance: number } | { mode: 'country'; country: string } | { mode: 'node'; name: string; profileId: string };
export interface RouteDecision {
  action: AppAction;
  reason?: string;
  reserve?: boolean;
  vpnNode?: string;
  country?: string;
  ip?: string;
  checkedAt?: number;
}

export interface WifiNetwork {
  id: string;
  name: string;
  interfaceName: string;
}

export interface NetworkAdapter {
  adapterId: string;
  kind: 'wifi' | 'ethernet';
  interfaceName: string;
  up: boolean;
  ready: boolean;
}

export interface RouteObservation {
  kind: 'adapter' | 'vpn' | 'direct' | 'block' | 'unknown';
  outbound?: string;
  adapter?: string;
  rule?: string;
  rulePayload?: string;
  start?: string;
  observedAt: number;
}

export interface NetworkEvent {
  at: number;
  process: string;
  network?: string;
  message: string;
}

export interface Settings {
  mode: Mode;
  tun: boolean;
  gameCompatibility?: boolean;
  systemProxy: boolean;
  mixedPort: number;
  allowLan: boolean;
  dnsMode: 'fake-ip' | 'redir-host';
  doh: string;
  categories: Record<string, boolean>;
  otherApps: 'rules' | 'direct';
  adblock: boolean;
  autoUpdateLists: boolean;
  launchAtLogin: boolean;
  autoConnect: boolean;
  smartReserve: boolean;
  autoTolerance: number;
  startHidden: boolean;
  updateSubsHours: number;
  updateViaProxy: boolean;
  discordPresence: boolean;
  autoUpdateApp: boolean;
}

export interface Node {
  name: string;
  type: string;
  server: string;
  network?: string;
  reality?: boolean;
  sourceProfile?: string;
  sourceName?: string;
}

export interface Profile {
  id: string;
  name: string;
  url: string;
  format: string;
  nodes: Node[];
  usage: { upload: number; download: number; total: number; expire: number } | null;
  supportUrl?: string;
  updatedAt: number;
  /** «Все подписки»: серверы всех подписок вместе. */
  merged?: boolean;
  sources?: number;
  usageIncomplete?: boolean;
}

export interface AppRule {
  process: string;
  name: string;
  action: AppAction;
  icon?: string;
  path?: string;
  killSwitch?: boolean;
  vpnExit?: AppVpnExit;
  trustedWifi?: Pick<WifiNetwork, 'id' | 'name'>;
  adapterId?: string;
  routeUpdatedAt?: number;
  fallback?: NetworkRoute | 'block';
  country?: string;
  returnMode?: 'automatic' | 'manual';
  groupId?: string;
  inheritRoute?: boolean;
}

export interface RoutingGroup {
  id: string;
  name: string;
  action: AppAction;
  country?: string;
  trustedWifi?: Pick<WifiNetwork, 'id' | 'name'>;
}

export interface RoutingBinding {
  networkId: string;
  name: string;
  profileId: string;
  mode: 'ask' | 'auto';
  priority: number;
}

export interface RoutingState {
  active: string | null;
  profiles: Array<{ id: string; name: string }>;
  groups: RoutingGroup[];
  bindings: RoutingBinding[];
  manual: boolean;
  temporary: Record<string, { action: NetworkRoute; until: number | null }>;
  suggestion?: RoutingBinding;
}

export interface UserSite {
  domain: string;
  action: 'vpn' | 'direct' | 'block';
}

export interface Conflict {
  kind: 'client' | 'tun' | 'proxy';
  title: string;
}

export interface IpInfo {
  ip: string;
  country: string;
  city: string;
  code: string;
}

export interface GeoDiagnostic {
  stage: 'revision' | 'geoip' | 'geosite';
  host: string;
  checkedAt: number;
  reason: 'rate-limit' | 'denied' | 'http' | 'timeout' | 'network' | 'invalid';
  status?: number;
  retryAt?: number;
  remaining?: number;
  code?: string;
}

// A null timestamp means the core only supplied a delay, not when it was measured.
export type ProxyDelaySample = [name: string, delay: number, at: number | null];

export interface State {
  profiles: Profile[];
  activeProfileId: string | null;
  proxyRevision?: number;
  rulesRevision?: number;
  /** Сервер, выбранный для активной подписки (в том числе до подключения). */
  selectedNode?: string | null;
  mainExit?: string | null;
  settings: Settings;
  gameCompatibility?: { supported: string[]; active: string[] };
  appRules: AppRule[];
  userSites: UserSite[];
  categories: Record<string, string>;
  connected: boolean;
  connectedAt: number;
  killSwitchPort?: number | null;
  version?: string;
  platform?: string;
  firstLaunch?: boolean;
  update?: UpdateState | null;
  /** Списки блокировок (гео-базы): когда обновлены, идёт ли обновление, последняя ошибка. */
  geo?: { updatedAt: number | null; updating: boolean; error: string | null; diagnostic?: GeoDiagnostic; bundled?: boolean; version?: string | null; reason?: string | null; waitingReconnect?: boolean; unavailable?: boolean; basicActive?: boolean };
  coreVersion: string;
  service: ServiceInfo;
  conflicts: Conflict[];
  uplinks?: Partial<Record<'wifi' | 'ethernet', WifiNetwork>>;
  adapters?: NetworkAdapter[];
  networkEvents?: NetworkEvent[];
  channelHealth?: Record<string, { ip?: string; country?: string | null; ok: boolean; checkedAt: number }>;
  decisions?: Record<string, RouteDecision>;
  subscriptionPool?: { id: string; scanning: boolean; selected: string | null; scores: Array<{ id: string; name: string; working: number; total: number; median: number | null }> };
  routing?: RoutingState;
}

/** Служба Halo Service: запускает ядро с правами SYSTEM, чтобы TUN работал без администратора. */
export interface ServiceInfo {
  installed: boolean;
  running: boolean;
  outdated: boolean;
  error?: string;
}

/** Обновление Halo с GitHub Releases. */
export interface UpdateDiagnostic {
  phase: 'check' | 'checksum' | 'download' | 'verify' | 'file' | 'launch';
  code: string;
  httpStatus?: number;
}

export interface UpdateState {
  status: 'idle' | 'checking' | 'latest' | 'available' | 'downloading' | 'ready' | 'error';
  current: string;
  canInstall: boolean;
  latest?: string;
  notes?: string;
  page?: string;
  publishedAt?: number;
  progress?: number;
  error?: string;
  checkedAt?: number;
  preparingRecovery?: boolean;
  recoveryProgress?: number;
  recoveryVersion?: string;
  recoveryFallback?: string;
  diagnostic?: UpdateDiagnostic;
}

export interface Traffic {
  up: number;
  down: number;
}

export interface Connection {
  id: string;
  metadata: { host: string; destinationIP: string; destinationPort: string; process?: string; processPath?: string; network: string };
  process?: string;
  observation?: RouteObservation;
  upload: number;
  download: number;
  start: string;
  chains: string[];
  rule: string;
  rulePayload: string;
}

export type NoticeKind = 'error' | 'success' | 'info' | 'update';

interface HaloBridge {
  onNotice?(cb: (notice: { title: string; message: string; kind: NoticeKind }) => void): () => void;
  call<T = unknown>(channel: string, ...args: unknown[]): Promise<T>;
  onState(cb: (s: State) => void): () => void;
  onTraffic(cb: (t: Traffic) => void): () => void;
  onError(cb: (e: { message: string; code?: string }) => void): () => void;
  onLog(cb: (l: { t: number; line: string }) => void): () => void;
  onDelay(cb: (d: { name: string; delay: number; profileId: string; connectedAt: number; proxyRevision?: number; checkedAt?: number }) => void): () => void;
  onUpdate?(cb: (u: UpdateState) => void): () => void;
}

declare global {
  interface Window {
    halo: HaloBridge;
  }
}

// Мост читается лениво: в браузере его подставляет демо-режим после загрузки модуля.
export const halo: HaloBridge = new Proxy({} as HaloBridge, { get: (_t, k) => (window.halo as never)[k] });

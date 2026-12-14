// Общее состояние приложения: состояние главного процесса, трафик, уведомления.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { halo, type State, type NoticeKind, type Traffic, type UpdateState, type ProxyDelaySample } from './api';

const SCREENS = ['home', 'servers', 'rules', 'apps', 'profiles', 'connections', 'settings'] as const;
export type Screen = (typeof SCREENS)[number] | 'welcome';

export interface Toast {
  kind: NoticeKind;
  title?: string;
  id: number;
  message: string;
  action?: { label: string; run: () => void };
}

interface Ctx {
  state: State | null;
  selectedProfileId: string | null;
  screen: Screen;
  go: (s: Screen) => void;
  toasts: Toast[];
  toast: (message: string, action?: Toast['action'], kind?: NoticeKind, title?: string) => void;
  closeToast: (id: number) => void;
  run: <T>(channel: string, ...args: unknown[]) => Promise<T | undefined>;
  delays: Record<string, number>;
  recordDelays: (values: Record<string, number>) => void;
  currentNode: string | null;
  refreshProxies: () => void;
}

const HaloCtx = createContext<Ctx | null>(null);
const HISTORY = 60;
const EMPTY_DELAYS: Record<string, number> = {};
const scopeFor = (profileId: string | null | undefined, connectedAt: number | undefined, revision?: number) =>
  JSON.stringify([profileId ?? null, connectedAt ?? 0, revision ?? 0]);

type DelayCache = {
  scope: string;
  values: Record<string, number>;
  times: Record<string, number>;
};

function applyDelaySamples(previous: DelayCache, scope: string, samples: Iterable<ProxyDelaySample>): DelayCache {
  const values = previous.scope === scope ? previous.values : EMPTY_DELAYS;
  const times = previous.scope === scope ? previous.times : EMPTY_DELAYS;
  let nextValues = values;
  let nextTimes = times;
  for (const [name, delay, at] of samples) {
    if (!Number.isFinite(delay) || delay < 0) continue;
    const newest = Object.hasOwn(nextTimes, name) ? nextTimes[name] : undefined;
    if (newest != null && (at == null || at < newest)) continue;
    if (!Object.hasOwn(nextValues, name) || nextValues[name] !== delay) {
      if (nextValues === values) nextValues = { ...values };
      // A server name should always be an ordinary own key.
      Object.defineProperty(nextValues, name, { value: delay, enumerable: true, writable: true, configurable: true });
    }
    if (at != null && newest !== at) {
      if (nextTimes === times) nextTimes = { ...times };
      Object.defineProperty(nextTimes, name, { value: at, enumerable: true, writable: true, configurable: true });
    }
  }
  if (previous.scope === scope && nextValues === values && nextTimes === times) return previous;
  return { scope, values: nextValues, times: nextTimes };
}

export function HaloProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<State | null>(null);
  const [screen, setScreen] = useState<Screen>(() => SCREENS.find((candidate) => location.hash === `#${candidate}`) ?? 'home');
  const [pendingProfile, setPendingProfile] = useState<string | null>(null);
  const selection = useRef(0);
  const selectedProfileId = pendingProfile && state?.profiles.some((p) => p.id === pendingProfile)
    ? pendingProfile : state?.activeProfileId ?? null;
  const [toasts, setToasts] = useState<Toast[]>([]);
  const scope = scopeFor(state?.activeProfileId, state?.connectedAt, state?.proxyRevision);
  const scopeRef = useRef<string | null>(null);
  const proxyRead = useRef<{ scope: string; done: Promise<void> } | null>(null);
  const [delayCache, setDelayCache] = useState<DelayCache>({ scope, values: EMPTY_DELAYS, times: EMPTY_DELAYS });
  const delays = state?.connected && delayCache.scope === scope ? delayCache.values : EMPTY_DELAYS;
  const applySamples = useCallback((forScope: string, samples: ProxyDelaySample[]) => {
    if (scopeRef.current !== forScope || samples.length === 0) return;
    setDelayCache((previous) => scopeRef.current === forScope ? applyDelaySamples(previous, forScope, samples) : previous);
  }, []);
  const recordDelays = useCallback((values: Record<string, number>) => {
    const at = Date.now();
    applySamples(scope, Object.entries(values).map(([name, delay]) => [name, delay, at]));
  }, [scope, applySamples]);
  const currentNode = state?.connected
    ? state.mainExit ?? null
    : state?.selectedNode && state.selectedNode !== 'Авто · лучший' ? state.selectedNode : null;
  const toastId = useRef(0);

  const closeToast = useCallback((id: number) => setToasts((t) => t.filter((x) => x.id !== id)), []);
  const toast = useCallback(
    (message: string, action?: Toast['action'], kind: NoticeKind = 'info', title?: string) => {
      const id = ++toastId.current;
      setToasts((t) => [...t.filter((item) => item.message !== message || item.kind !== kind).slice(-2),
        { id, message, action, kind, title }]);
      setTimeout(() => closeToast(id), action ? 12000 : kind === 'error' ? 8500 : 5000);
    },
    [closeToast],
  );

  const adminAction = useMemo(
    () => ({
      label: 'Установить службу',
      run: () =>
        halo
          .call('service:install')
          .then(() => toast('Служба Halo установлена — TUN работает без прав администратора', undefined, 'success'))
          .catch((e: Error) => toast(e.message, undefined, 'error')),
    }),
    [toast],
  );

  const serviceUpdateAction = useMemo(
    () => ({
      label: 'Обновить службу',
      run: () => halo.call('service:install')
        .then(() => toast('Служба Halo обновлена. Можно подключить TUN', undefined, 'success'))
        .catch((e: Error) => toast(e.message, undefined, 'error')),
    }),
    [toast],
  );
  const actionForError = useCallback((code?: string) =>
    code === 'NEED_SERVICE_UPDATE' ? serviceUpdateAction : code === 'NEED_ADMIN' ? adminAction : undefined,
  [adminAction, serviceUpdateAction]);

  const run = useCallback(
    async <T,>(channel: string, ...args: unknown[]) => {
      // Only the visual selection changes early. Routes, node lists and sampling
      // scopes stay tied to the state confirmed by the main process.
      const id = channel === 'profile:select' && typeof args[0] === 'string' ? args[0] : null;
      const ticket = id ? ++selection.current : 0;
      if (id) setPendingProfile(id);
      try {
        return await halo.call<T>(channel, ...args);
      } catch (e) {
        const err = e as Error & { code?: string };
        if (!ticket || ticket === selection.current) toast(err.message, actionForError(err.code), 'error');
        return undefined;
      } finally {
        if (ticket && ticket === selection.current) setPendingProfile(null);
      }
    },
    [toast, actionForError],
  );

  const refreshProxies = useCallback(() => {
    const forScope = scopeRef.current;
    if (forScope === null) return;
    if (proxyRead.current?.scope === forScope) return proxyRead.current.done;
    const done = Promise.resolve().then(() => halo.call<ProxyDelaySample[] | null>('proxies:get'))
      .then((samples) => {
        if (proxyRead.current?.done === done && samples) applySamples(forScope, samples);
      })
      .catch(() => { /* Preserve latest successful data on a transient controller error. */ })
      .finally(() => { if (proxyRead.current?.done === done) proxyRead.current = null; });
    proxyRead.current = { scope: forScope, done };
    return done;
  }, [applySamples]);

  useEffect(() => {
    let disposed = false;
    let pendingDelay: ReturnType<typeof setTimeout> | null = null;
    const queuedDelays = new Map<string, ProxyDelaySample>();
    let queuedScope: string | null = null;
    const syncScope = (next: State) => {
      const currentScope = next.connected ? scopeFor(next.activeProfileId, next.connectedAt, next.proxyRevision) : null;
      if (scopeRef.current === currentScope) return;
      scopeRef.current = currentScope;
      proxyRead.current = null;
      queuedDelays.clear();
      queuedScope = null;
    };
    const flushDelay = () => {
      pendingDelay = null;
      if (!disposed && queuedScope !== null) applySamples(queuedScope, [...queuedDelays.values()]);
      queuedDelays.clear();
      queuedScope = null;
    };
    let receivedState = false;
    let initialized = false;
    let pendingUpdate: UpdateState | undefined;
    const offs = [
      halo.onState((next) => {
        if (disposed) return;
        receivedState = true;
        initialized = true;
        pendingUpdate = undefined;
        syncScope(next);
        setState(next);
      }),
      halo.onDelay((d) => {
        const forScope = scopeFor(d.profileId, d.connectedAt, d.proxyRevision);
        if (disposed || scopeRef.current !== forScope) return;
        queuedScope = forScope;
        const at = d.checkedAt ?? Date.now();
        const previous = queuedDelays.get(d.name);
        if (!previous || (previous[2] ?? 0) <= at) queuedDelays.set(d.name, [d.name, d.delay, at]);
        if (pendingDelay === null) pendingDelay = setTimeout(flushDelay, 32);
      }),
      halo.onError((e) => toast(e.message, actionForError(e.code), 'error')),
      halo.onNotice?.((n) => toast(n.message, undefined, n.kind, n.title)) ?? (() => {}),
      // Прогресс загрузки обновления приходит отдельно, без пересылки всего состояния.
      halo.onUpdate?.((update: UpdateState) => {
        if (disposed) return;
        if (!initialized) pendingUpdate = update;
        else setState((s) => (s ? { ...s, update } : s));
      }) ?? (() => {}),
    ];
    // A startup snapshot can resolve after a newer push. Never overwrite it.
    halo.call<State>('state:get').then((snapshot) => {
      if (!disposed && !receivedState) {
        initialized = true;
        syncScope(snapshot);
        setState(pendingUpdate ? { ...snapshot, update: pendingUpdate } : snapshot);
        pendingUpdate = undefined;
      }
    }).catch((error: unknown) => {
      if (!disposed && !receivedState) toast(error instanceof Error ? error.message : 'Не удалось загрузить состояние Halo', undefined, 'error');
    });
    return () => {
      disposed = true;
      scopeRef.current = null;
      proxyRead.current = null;
      if (pendingDelay !== null) clearTimeout(pendingDelay);
      queuedDelays.clear();
      offs.forEach((f) => f());
    };
  }, [toast, actionForError, applySamples]);

  useEffect(() => {
    if (!state?.connected) return;
    refreshProxies();
    const t = setInterval(refreshProxies, 5000);
    return () => clearInterval(t);
  }, [state?.connected, state?.activeProfileId, state?.connectedAt, state?.proxyRevision, refreshProxies]);

  const value: Ctx = { state, selectedProfileId, screen, go: setScreen, toasts, toast, closeToast, run, delays, recordDelays, currentNode, refreshProxies };
  return (
    <HaloCtx.Provider value={value}>
      <TrafficProvider scope={state?.connected ? state.connectedAt : null}>{children}</TrafficProvider>
    </HaloCtx.Provider>
  );
}

export function useHalo() {
  const c = useContext(HaloCtx);
  if (!c) throw new Error('useHalo вне HaloProvider');
  return c;
}

const emptyTraffic = {
  traffic: { up: 0, down: 0 } as Traffic,
  history: { down: [] as number[], up: [] as number[] },
};
const TrafficCtx = createContext(emptyTraffic);

// Keep the app subtree stable when only the speed counters change.
function TrafficProvider({ scope, children }: { scope: number | null; children: ReactNode }) {
  const [sample, setSample] = useState<(typeof emptyTraffic & { scope: number }) | null>(null);
  useEffect(() => {
    setSample(null);
    if (scope === null) return;
    return halo.onTraffic((traffic) => {
      setSample((previous) => {
        const { history } = previous?.scope === scope ? previous : emptyTraffic;
        return { scope, traffic, history: {
          down: [...history.down.slice(1 - HISTORY), traffic.down],
          up: [...history.up.slice(1 - HISTORY), traffic.up],
        } };
      });
    });
  }, [scope]);
  return <TrafficCtx.Provider value={sample?.scope === scope ? sample : emptyTraffic}>{children}</TrafficCtx.Provider>;
}

export function useTraffic() {
  return useContext(TrafficCtx);
}

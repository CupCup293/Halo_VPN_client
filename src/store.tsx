// Общее состояние приложения: состояние главного процесса, трафик, уведомления.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { halo, type State, type Traffic, type UpdateState } from './api';

const SCREENS = ['home', 'servers', 'rules', 'apps', 'profiles', 'connections', 'settings'] as const;
export type Screen = (typeof SCREENS)[number];

interface Toast {
  id: number;
  message: string;
  action?: { label: string; run: () => void };
}

interface Ctx {
  state: State | null;
  traffic: Traffic;
  history: { down: number[]; up: number[] };
  screen: Screen;
  go: (s: Screen) => void;
  toasts: Toast[];
  toast: (message: string, action?: Toast['action']) => void;
  closeToast: (id: number) => void;
  run: <T>(channel: string, ...args: unknown[]) => Promise<T | undefined>;
  delays: Record<string, number>;
  setDelays: React.Dispatch<React.SetStateAction<Record<string, number>>>;
  currentNode: string | null;
  refreshProxies: () => void;
}

const HaloCtx = createContext<Ctx | null>(null);
const HISTORY = 60;
const EMPTY_DELAYS: Record<string, number> = {};
const scopeFor = (profileId: string | null | undefined, connectedAt: number | undefined, revision?: number) => `${profileId ?? ''}:${connectedAt ?? 0}:${revision ?? 0}`;

export function HaloProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<State | null>(null);
  const [traffic, setTraffic] = useState<Traffic>({ up: 0, down: 0 });
  const [history, setHistory] = useState<{ down: number[]; up: number[] }>({ down: [], up: [] });
  const [screen, setScreen] = useState<Screen>(() => SCREENS.find((candidate) => location.hash === `#${candidate}`) ?? 'home');
  const [toasts, setToasts] = useState<Toast[]>([]);
  const scope = scopeFor(state?.activeProfileId, state?.connectedAt, state?.proxyRevision);
  const scopeRef = useRef(scope);
  const requestId = useRef(0);
  scopeRef.current = scope;
  const [delayCache, setDelayCache] = useState({ scope, values: EMPTY_DELAYS });
  const delays = delayCache.scope === scope ? delayCache.values : EMPTY_DELAYS;
  const setScopedDelays = useCallback((forScope: string, update: React.SetStateAction<Record<string, number>>) => {
    if (scopeRef.current !== forScope) return;
    setDelayCache((previous) => {
      const values = previous.scope === forScope ? previous.values : EMPTY_DELAYS;
      return { scope: forScope, values: typeof update === 'function' ? update(values) : update };
    });
  }, []);
  const setDelays = useCallback((update: React.SetStateAction<Record<string, number>>) => {
    setScopedDelays(scope, update);
  }, [scope, setScopedDelays]);
  const [currentNode, setCurrentNode] = useState<string | null>(null);
  const toastId = useRef(0);

  const closeToast = useCallback((id: number) => setToasts((t) => t.filter((x) => x.id !== id)), []);
  const toast = useCallback(
    (message: string, action?: Toast['action']) => {
      const id = ++toastId.current;
      setToasts((t) => [...t.slice(-2), { id, message, action }]);
      setTimeout(() => closeToast(id), action ? 12000 : 5000);
    },
    [closeToast],
  );

  const adminAction = useMemo(
    () => ({
      label: 'Установить службу',
      run: () =>
        halo
          .call('service:install')
          .then(() => toast('Служба Halo установлена — TUN работает без прав администратора'))
          .catch((e: Error) => toast(e.message)),
    }),
    [toast],
  );

  const serviceUpdateAction = useMemo(
    () => ({
      label: 'Обновить службу',
      run: () => halo.call('service:install')
        .then(() => toast('Служба Halo обновлена. Можно подключить TUN'))
        .catch((e: Error) => toast(e.message)),
    }),
    [toast],
  );
  const actionForError = useCallback((code?: string) =>
    code === 'NEED_SERVICE_UPDATE' ? serviceUpdateAction : code === 'NEED_ADMIN' ? adminAction : undefined,
  [adminAction, serviceUpdateAction]);

  const run = useCallback(
    async <T,>(channel: string, ...args: unknown[]) => {
      try {
        return await halo.call<T>(channel, ...args);
      } catch (e) {
        const err = e as Error & { code?: string };
        toast(err.message, actionForError(err.code));
        return undefined;
      }
    },
    [toast, actionForError],
  );

  const refreshProxies = useCallback(async () => {
    const forScope = scopeRef.current;
    const id = ++requestId.current;
    try {
      const p = await halo.call<{ now: string; auto: string; all: Record<string, { history: { delay: number }[] }> } | null>('proxies:get');
      if (scopeRef.current !== forScope || requestId.current !== id) return;
      if (!p) return setCurrentNode(null);
      setCurrentNode(p.now === 'Авто · лучший' ? p.auto : p.now);
      const d: Record<string, number> = {};
      for (const [name, info] of Object.entries(p.all)) {
        // В истории ядра 0 — узел не ответил при последней проверке (таймаут).
        const last = info.history?.at(-1);
        if (last) d[name] = last.delay || 0;
      }
      setScopedDelays(forScope, (prev) => ({ ...prev, ...d }));
    } catch {
      /* ядро не запущено */
    }
  }, [setScopedDelays]);

  useEffect(() => {
    let disposed = false;
    let receivedState = false;
    let initialized = false;
    let pendingUpdate: UpdateState | undefined;
    const offs = [
      halo.onState((next) => {
        if (disposed) return;
        receivedState = true;
        initialized = true;
        pendingUpdate = undefined;
        setState(next);
      }),
      halo.onDelay((d) => setScopedDelays(scopeFor(d.profileId, d.connectedAt, d.proxyRevision), (prev) => ({ ...prev, [d.name]: d.delay }))),
      halo.onTraffic((t) => {
        setTraffic(t);
        setHistory((h) => ({ down: [...h.down, t.down].slice(-HISTORY), up: [...h.up, t.up].slice(-HISTORY) }));
      }),
      halo.onError((e) => toast(e.message, actionForError(e.code))),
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
        setState(pendingUpdate ? { ...snapshot, update: pendingUpdate } : snapshot);
        pendingUpdate = undefined;
      }
    }).catch((error: unknown) => {
      if (!disposed && !receivedState) toast(error instanceof Error ? error.message : 'Не удалось загрузить состояние Halo');
    });
    return () => {
      disposed = true;
      offs.forEach((f) => f());
    };
  }, [toast, actionForError, setScopedDelays]);

  useEffect(() => {
    if (!state?.connected) {
      setTraffic({ up: 0, down: 0 });
      setHistory({ down: [], up: [] });
      // До подключения показываем сервер, выбранный заранее («Авто · лучший» — как отсутствие выбора).
      setCurrentNode(state?.selectedNode && state.selectedNode !== 'Авто · лучший' ? state.selectedNode : null);
      return;
    }
    refreshProxies();
    const t = setInterval(refreshProxies, 5000);
    return () => clearInterval(t);
  }, [state?.connected, state?.selectedNode, state?.activeProfileId, state?.connectedAt, state?.proxyRevision, refreshProxies]);

  const value: Ctx = { state, traffic, history, screen, go: setScreen, toasts, toast, closeToast, run, delays, setDelays, currentNode, refreshProxies };
  return <HaloCtx.Provider value={value}>{children}</HaloCtx.Provider>;
}

export function useHalo() {
  const c = useContext(HaloCtx);
  if (!c) throw new Error('useHalo вне HaloProvider');
  return c;
}

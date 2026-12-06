const { isIP } = require('node:net');
const { setTimeout: sleep } = require('node:timers/promises');

const IP_BODY_LIMIT = 32 * 1024;
const ROUTE_POLL_LIMIT = 6;
const ROUTE_POLL_TIMEOUT = 450;
const ROUTE_PAUSES = [120, 200, 300, 500, 900];

function parseProbeTarget(input) {
  const value = typeof input === 'string' ? input.trim() : '';
  try {
    const url = new URL(/^[a-z][a-z\d+.-]*:\/\//i.test(value) ? value : `https://${value}`);
    if (url.protocol !== 'https:' || url.username || url.password || !url.hostname.includes('.') || url.hostname.includes('*')) {
      throw new Error('not a website');
    }
    url.hash = '';
    return { url: url.href, host: normalizeHost(url.hostname) };
  } catch {
    throw new Error('Введите HTTPS-адрес сайта, например https://rutracker.org/');
  }
}

function normalizeHost(value) {
  return typeof value === 'string' ? value.trim().replace(/\.$/, '').toLowerCase() : '';
}

function cancel(reply) {
  void reply?.body?.cancel().catch(() => {});
}

async function probeHttp(fetcher, url, timeout = 6000) {
  const signal = AbortSignal.timeout(timeout);
  const started = performance.now();
  const options = { signal, cache: 'no-store', credentials: 'omit' };
  let reply;
  try {
    reply = await fetcher(url, { ...options, method: 'HEAD' });
    if (reply.status === 405 || reply.status === 501) {
      cancel(reply);
      reply = null;
      reply = await fetcher(url, { ...options, method: 'GET' });
    }
    signal.throwIfAborted();
    return { ok: reply.ok, status: reply.status, ms: Math.round(performance.now() - started) };
  } catch {
    return { ok: false, ms: null };
  } finally {
    cancel(reply);
  }
}

async function readSmallJson(reply, signal) {
  const length = Number(reply.headers.get('content-length'));
  if (!reply.ok || length > IP_BODY_LIMIT || !reply.body) {
    cancel(reply);
    return null;
  }
  const reader = reply.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let size = 0;
  let content = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      signal.throwIfAborted();
      if (done) return JSON.parse(content + decoder.decode());
      size += value.byteLength;
      if (size > IP_BODY_LIMIT) return null;
      content += decoder.decode(value, { stream: true });
    }
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

async function probeIp(fetcher, url, map) {
  const signal = AbortSignal.timeout(8000);
  try {
    const reply = await fetcher(url, { cache: 'no-store', credentials: 'omit', signal });
    const data = await readSmallJson(reply, signal);
    const info = data && map(data);
    return typeof info?.ip === 'string' && isIP(info.ip) ? info : null;
  } catch {
    return null;
  }
}

function routeEvidence(observation) {
  if (!observation) return null;
  const route = observation.kind === 'adapter' ? 'direct' : observation.kind;
  if (!['direct', 'vpn', 'block'].includes(route)) return null;
  return {
    route,
    rule: observation.rule ? [observation.rule, observation.rulePayload].filter(Boolean).join(' ') : null,
    node: route === 'vpn' ? observation.outbound || null : null,
  };
}

/**
 * Measure HTTP and observe the controller concurrently. A previous matching
 * host is not evidence for the current request, and competing observations
 * that disagree are reported as unknown rather than choosing an arbitrary one.
 */
async function diagnoseHosts(targets, { fetcher, readConnections, observe, isCurrent, timeout }) {
  const started = Date.now();
  const watched = new Map(targets.map(({ host }) => [host, new Map()]));
  const abortWait = new AbortController();
  const collect = async () => {
    if (!isCurrent()) return;
    try {
      const result = await readConnections(AbortSignal.timeout(ROUTE_POLL_TIMEOUT));
      if (!isCurrent()) return;
      for (const connection of Array.isArray(result?.connections) ? result.connections : []) {
        const byRoute = watched.get(normalizeHost(connection?.metadata?.host));
        const when = Date.parse(connection?.start);
        if (!byRoute || !Number.isFinite(when) || when < started) continue;
        const evidence = routeEvidence(observe(connection));
        if (evidence && byRoute.size < 2) byRoute.set(JSON.stringify(evidence), evidence);
      }
    } catch { /* HTTP still gives a useful answer if the controller is absent. */ }
  };
  const watcher = (async () => {
    for (let i = 0; i < ROUTE_POLL_LIMIT - 1 && isCurrent(); i++) {
      await sleep(ROUTE_PAUSES[i], undefined, { signal: abortWait.signal });
      await collect();
    }
  })().catch((error) => { if (error.name !== 'AbortError') throw error; });
  let results;
  try {
    results = await Promise.all(targets.map(async ({ url }) => probeHttp(fetcher, url, timeout)));
  } finally {
    abortWait.abort();
    await watcher;
  }
  await collect();
  if (!isCurrent()) throw new Error('Маршрут изменился во время проверки. Повторите её');
  return results.map((http, index) => {
    const entries = watched.get(targets[index].host);
    const evidence = entries.size === 1 ? entries.values().next().value : null;
    return { ...http, route: evidence?.route || null, node: evidence?.node || null, rule: evidence?.rule || null };
  });
}

/**
 * Diagnostics have a separate in-memory Electron session. Serialize port
 * changes and close pooled sockets when the VPN reconnects, otherwise a
 * successful result may have come through the previous local proxy.
 */
function createDiagnosticSession(getSession) {
  let configured = null;
  let pending = null;
  let tasks = Promise.resolve();
  return function prepare({ key, port, isCurrent }) {
    const assertCurrent = () => {
      if (!isCurrent()) throw new Error('Подключение изменилось во время проверки');
    };
    if (pending?.key === key) return pending.promise.then((ses) => { assertCurrent(); return ses; });
    const load = { key };
    pending = load;
    load.promise = tasks.then(async () => {
      assertCurrent();
      const ses = getSession();
      if (configured !== key) {
        configured = null;
        await ses.closeAllConnections();
        assertCurrent();
        await ses.setProxy({ mode: 'fixed_servers', proxyRules: `127.0.0.1:${port}` });
        assertCurrent();
        configured = key;
      }
      return ses;
    }).finally(() => { if (pending === load) pending = null; });
    tasks = load.promise.catch(() => {});
    return load.promise;
  };
}

module.exports = { createDiagnosticSession, diagnoseHosts, parseProbeTarget, probeHttp, probeIp };

// Keep update transport on the selected network path. Electron may re-use
// pooled sockets from before setProxy unless the session's pool is cleared.

// Electron 45 session.fetch returns a Response without its final URL after
// redirects. The native request API exposes the actual redirect BEFORE following it.
function readReleaseRedirect(requestFactory, session, url, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(signal.reason); return; }
    const req = requestFactory({ session, url, method: 'HEAD', redirect: 'manual' });
    let finished = false;
    const finish = (result, error) => {
      if (finished) return;
      finished = true;
      signal?.removeEventListener('abort', abort);
      // We only need status/Location. Never follow arbitrary redirect targets.
      req.abort();
      if (error) reject(error); else resolve(result);
    };
    const abort = () => finish(null, signal?.reason || new Error('Update check aborted'));
    req.on('error', error => finish(null, error));
    req.on('redirect', (status, _method, location) => finish({ status, location, headers: new Headers() }));
    req.on('response', response => {
      const headers = new Headers();
      for (const [name, values] of Object.entries(response.headers || {})) {
        for (const value of Array.isArray(values) ? values : [values]) headers.append(name, String(value));
      }
      finish({ status: response.statusCode, location: null, headers });
    });
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) { abort(); return; }
    try { req.setHeader('Cache-Control', 'no-store'); req.end(); }
    catch (error) { finish(null, error); }
  });
}

function createUpdateFetch(fromPartition, getHaloPort, requestFactory) {
  let preparation = Promise.resolve();
  let preparedRoute;
  return async function prepareUpdateFetch() {
    const port = getHaloPort() ?? null;
    const partition = port === null ? 'halo-app-update-system' : 'halo-app-update-vpn';
    const ready = preparation.catch(() => {}).then(async () => {
      const ses = fromPartition(partition);
      if (preparedRoute !== port) {
        // Invalidate previously issued fetch functions before changing a proxy.
        preparedRoute = undefined;
        await ses.setProxy(port === null ? { mode: 'system' } : { mode: 'fixed_servers', proxyRules: `127.0.0.1:${port}` });
        await ses.closeAllConnections();
        preparedRoute = port;
      }
      return ses;
    });
    preparation = ready;
    const ses = await ready;
    const assertRoute = () => {
      if ((getHaloPort() ?? null) !== port || preparedRoute !== port) {
        throw Object.assign(new Error('Маршрут для обновления Halo изменился. Повторите проверку.'), { code: 'ERR_HALO_UPDATE_ROUTE_CHANGED' });
      }
    };
    const fetch = async (url, options) => {
      assertRoute();
      return ses.fetch(url, options);
    };
    if (requestFactory) fetch.releaseRedirect = async (url, { signal } = {}) => {
      assertRoute();
      const result = await readReleaseRedirect(requestFactory, ses, url, signal);
      assertRoute();
      return result;
    };
    return fetch;
  };
}

module.exports = { createUpdateFetch };

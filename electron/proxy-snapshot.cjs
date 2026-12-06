const { mainSelection } = require('./exit-routing.cjs');

/**
 * Keep the desktop response proportional to the active subscription. The
 * controller includes full histories and internal groups; the UI only needs
 * the last valid measurement for each real node.
 */
function compactProxySnapshot(proxies, nodes) {
  if (!proxies || typeof proxies !== 'object' || Array.isArray(proxies)) {
    throw new Error('Ядро не вернуло список серверов');
  }
  const delays = [];
  for (const { name } of nodes) {
    if (!Object.hasOwn(proxies, name)) continue;
    const history = proxies[name]?.history;
    if (!Array.isArray(history)) continue;
    const last = history.at(-1);
    if (!last || !Number.isFinite(last.delay) || last.delay < 0) continue;
    const at = Date.parse(last.time);
    delays.push([name, last.delay, Number.isFinite(at) ? at : null]);
  }
  return { currentNode: mainSelection(proxies), delays };
}

/**
 * Share a read within one route context. When that context changes, detach
 * the old reader so it can't update the exit label or block the next read.
 */
function createProxyReader(context, read, accept) {
  let pending;
  return function poll() {
    const scope = context();
    if (!scope) return Promise.resolve(null);
    if (pending?.key === scope.key) return pending.promise;
    const request = { key: scope.key };
    pending = request;
    request.promise = Promise.resolve().then(read).then((response) => {
      if (pending !== request || context()?.key !== scope.key) return null;
      const snapshot = compactProxySnapshot(response?.proxies, scope.nodes);
      accept(snapshot.currentNode);
      return snapshot.delays;
    }).finally(() => {
      if (pending === request) pending = null;
    });
    return request.promise;
  };
}

module.exports = { compactProxySnapshot, createProxyReader };

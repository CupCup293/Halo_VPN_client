// Keep update transport on the selected network path. Electron may re-use
// pooled sockets from before setProxy unless the session's pool is cleared.
function createUpdateFetch(fromPartition, getHaloPort) {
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
    return async (url, options) => {
      if ((getHaloPort() ?? null) !== port || preparedRoute !== port) {
        throw Object.assign(new Error('Маршрут для обновления Halo изменился. Повторите проверку.'), { code: 'ERR_HALO_UPDATE_ROUTE_CHANGED' });
      }
      return ses.fetch(url, options);
    };
  };
}

module.exports = { createUpdateFetch };

// Geo databases are needed before the online installer can start mihomo.
const PROXY_CONNECT_ERROR = /(?:^|[^A-Z0-9_])ERR_PROXY_CONNECTION_FAILED(?:$|[^A-Z0-9_])/;

function proxyConnectionFailed(error) {
  // Electron can report Chromium's code as an error message or a nested cause.
  for (let i = 0; error && i < 4; i++, error = error.cause) {
    if (PROXY_CONNECT_ERROR.test(error.code || '') || PROXY_CONNECT_ERROR.test(error.message || '')) return true;
  }
  return false;
}

async function geoFetch(fromPartition, getHaloPort) {
  const port = getHaloPort();
  if (port != null) {
    const viaHalo = fromPartition('halo-geo-vpn');
    await viaHalo.setProxy({ mode: 'fixed_servers', proxyRules: '127.0.0.1:' + port });
    return (url, options) => viaHalo.fetch(url, options);
  }

  const viaSystem = fromPartition('halo-geo-system');
  await viaSystem.setProxy({ mode: 'system' });
  let directReady;
  return async (url, options) => {
    try {
      return await viaSystem.fetch(url, options);
    } catch (error) {
      // No direct retry for HTTP/auth/TLS errors, cancellation, or an active VPN.
      if (!proxyConnectionFailed(error) || options?.signal?.aborted || getHaloPort() != null) throw error;
      // Do not mutate the proxy mode of a session used by another download.
      directReady ??= (async () => {
        const direct = fromPartition('halo-geo-direct');
        await direct.setProxy({ mode: 'direct' });
        return direct;
      })();
      const direct = await directReady;
      if (options?.signal?.aborted || getHaloPort() != null) throw error;
      try {
        return await direct.fetch(url, options);
      } catch (directError) {
        throw new Error('Системный прокси недоступен (' + error.message +
          '); прямое подключение не удалось (' + directError.message + ')', { cause: directError });
      }
    }
  };
}

module.exports = { geoFetch };

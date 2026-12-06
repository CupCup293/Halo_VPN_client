const path = require('node:path');
const net = require('node:net');
const { isIP } = require('node:net');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');

const exec = promisify(execFile);
const CHANNELS = { wifi: 'HALO-DIRECT-WIFI', ethernet: 'HALO-DIRECT-ETHERNET', vpn: 'VPN' };

function connectionProcess({ metadata, rule, rulePayload }) {
  // Some controllers send a display name plus a separate executable path.
  // An unrecognized display name must not hide a usable process path.
  for (const candidate of [metadata?.process, metadata?.processPath, rule === 'ProcessName' ? rulePayload : '']) {
    if (typeof candidate !== 'string') continue;
    const process = path.win32.basename(candidate.trim()).toLowerCase();
    if (/^[^,()\\/\r\n]+\.exe$/.test(process)) return process;
  }
  return null;
}

function observedRoute(connection, config, observedAt = Date.now()) {
  const chains = connection.chains || [];
  const outbound = chains[0];
  const proxy = config?.proxies.find(({ name }) => name === outbound);
  const kind = outbound?.startsWith('REJECT') ? 'block' : proxy?.type === 'direct' ? 'adapter'
    : chains.includes('VPN') || proxy ? 'vpn' : outbound === 'DIRECT' ? 'direct' : 'unknown';
  return {
    id: connection.id, kind, outbound, adapter: proxy?.['interface-name'],
    rule: connection.rule, rulePayload: connection.rulePayload, start: connection.start, observedAt,
  };
}

function freePort(port = 0, host = '127.0.0.1') {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(port, host, () => {
      const address = server.address();
      server.close((error) => error ? reject(error) : resolve(address.port));
    });
  });
}

async function probeExit(listener) {
  if (!listener) throw new Error('По этому каналу нет активного маршрута');
  const [{ username, password }] = listener.users;
  const { stdout } = await exec(process.platform === 'win32' ? 'curl.exe' : 'curl', [
    '--disable', '--silent', '--show-error', '--fail', '--max-time', '8', '--noproxy', '',
    '--proxy', `http://127.0.0.1:${listener.port}`, '--proxy-user', `${username}:${password}`,
    'https://ipinfo.io/json',
  ], { windowsHide: true, timeout: 9000, maxBuffer: 32768 });
  const data = JSON.parse(stdout);
  if (!isIP(data.ip)) throw new Error('Сервис не вернул публичный IP');
  return { ip: data.ip, country: /^[A-Z]{2}$/.test(data.country) ? data.country : null, checkedAt: Date.now() };
}

/**
 * Measure only the expected bytes, never buffer the test download, and don't
 * publish a rate for a short response, an error document, or another session.
 */
async function measureDownload(fetchSample, expected, isCurrent, timeout = 60000) {
  const started = performance.now();
  const signal = AbortSignal.timeout(timeout);
  const ensureCurrent = () => {
    signal.throwIfAborted();
    if (!isCurrent()) throw new Error('Подключение изменилось во время замера');
  };
  ensureCurrent();
  const response = await fetchSample({ cache: 'no-store', signal });
  let reader;
  try {
    ensureCurrent();
    if (!response.ok) throw new Error(`сервер ответил ${response.status}`);
    const contentType = response.headers.get('content-type')?.toLowerCase();
    if (contentType?.includes('html') || contentType?.includes('json')) {
      throw new Error('Сервер вернул страницу вместо данных замера');
    }
    const length = response.headers.get('content-length');
    const encoding = response.headers.get('content-encoding');
    if ((!encoding || encoding === 'identity') && length !== null && Number(length) !== expected) {
      throw new Error('Сервер вернул неожиданный размер данных');
    }
    if (!response.body) throw new Error('Сервер вернул пустой ответ');
    reader = response.body.getReader();
    let received = 0;
    for (;;) {
      const { done, value } = await reader.read();
      ensureCurrent();
      if (done) break;
      received += value.byteLength;
      if (received > expected) throw new Error('Сервер вернул больше данных, чем ожидалось');
    }
    if (received !== expected) throw new Error('Загрузка завершилась до получения всех данных');
    const elapsed = Math.max(1, performance.now() - started);
    return { mbps: Math.round(received * 8 / elapsed / 100) / 10 };
  } finally {
    if (reader) {
      void reader.cancel().catch(() => {});
      reader.releaseLock();
    } else {
      void response.body?.cancel().catch(() => {});
    }
  }
}

module.exports = { CHANNELS, connectionProcess, observedRoute, freePort, probeExit, measureDownload };

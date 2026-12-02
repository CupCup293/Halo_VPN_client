const path = require('node:path');
const net = require('node:net');
const { isIP } = require('node:net');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');

const exec = promisify(execFile);
const CHANNELS = { wifi: 'HALO-DIRECT-WIFI', ethernet: 'HALO-DIRECT-ETHERNET', vpn: 'VPN' };

function connectionProcess({ metadata, rule, rulePayload }) {
  const name = metadata?.process || metadata?.processPath || (rule === 'ProcessName' ? rulePayload : '');
  const process = path.win32.basename(name || '').toLowerCase();
  return /^[^,()\\/\r\n]+\.exe$/.test(process) ? process : null;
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

module.exports = { CHANNELS, connectionProcess, observedRoute, freePort, probeExit };

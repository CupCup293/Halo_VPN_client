const test = require('node:test');
const assert = require('node:assert/strict');
const { buildConfig, buildRules } = require('../electron/config.cjs');

const controller = { port: 9097, secret: 'test' };
const ethernet = { kind: 'ethernet', adapterId: 'dock', interfaceName: 'Dock Ethernet', ready: true };

test('an adapter selected by an effective routing profile is emitted and has its probe', () => {
  const cfg = buildConfig({
    controller,
    appRules: [{ process: 'browser.exe', action: 'rules' }],
    routingRules: [{ process: 'browser.exe', action: 'ethernet', adapterId: 'dock' }],
    adapters: [ethernet],
    probePorts: { 'ethernet:dock': 45001 },
  });
  assert.ok(cfg.rules.includes('PROCESS-NAME,browser.exe,HALO-ADAPTER-dock'));
  assert.equal(cfg.proxies.find((p) => p.name === 'HALO-ADAPTER-dock')?.['interface-name'], ethernet.interfaceName);
  assert.equal(cfg.listeners.find((l) => l.port === 45001)?.proxy, 'HALO-ADAPTER-dock');
});

test('an unavailable effective adapter rejects the application instead of using a different adapter', () => {
  const cfg = buildConfig({
    controller,
    routingRules: [{ process: 'browser.exe', action: 'ethernet', adapterId: 'dock' }],
    adapters: [{ ...ethernet, ready: false }],
    uplinks: { ethernet: { kind: 'ethernet', adapterId: 'onboard', interfaceName: 'Onboard Ethernet' } },
  });
  assert.ok(cfg.rules.includes('PROCESS-NAME,browser.exe,REJECT'));
  assert.ok(!cfg.proxies.some((p) => p.name === 'HALO-ADAPTER-dock'));
});

test('an explicitly blocked application cannot reach LAN or external IP diagnostic endpoints', () => {
  const rules = buildRules({ appRules: [{ process: 'blocked.exe', action: 'block' }] });
  const blockRule = 'PROCESS-NAME,blocked.exe,REJECT';
  assert.equal(rules.filter((rule) => rule === blockRule).length, 1);
  for (const direct of ['GEOIP,private,DIRECT,no-resolve', 'DOMAIN-SUFFIX,local,DIRECT', 'DOMAIN,ipwho.is,DIRECT', 'DOMAIN,ipinfo.io,VPN']) {
    assert.ok(rules.indexOf(blockRule) < rules.indexOf(direct), direct);
  }
});

test('a named primary adapter remains probeable while the app uses its reserve route', () => {
  const cfg = buildConfig({
    controller,
    appRules: [{ process: 'browser.exe', action: 'ethernet', adapterId: 'dock', fallback: 'vpn' }],
    routingRules: [{ process: 'browser.exe', action: 'vpn' }],
    adapters: [ethernet],
    probePorts: { 'ethernet:dock': 45001 },
  });
  assert.ok(cfg.rules.includes('PROCESS-NAME,browser.exe,VPN'));
  assert.equal(cfg.listeners.find((l) => l.port === 45001)?.proxy, 'HALO-ADAPTER-dock');
});

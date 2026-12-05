const { test } = require('node:test');
const assert = require('node:assert/strict');
const { buildBasicConfig } = require('../electron/geo-basic.cjs');
const { buildConfig, DEFAULT_SETTINGS, VPN, KILL_SWITCH_PORT } = require('../electron/config.cjs');
const { ruleCategories } = require('../electron/geodata.cjs');

function options(settings = {}) {
  const appRules = [
    { process: 'deny.exe', action: 'block' },
    { process: 'browser.exe', action: 'vpn', country: 'FI' },
  ];
  return {
    proxies: [{ name: 'Example', type: 'http', server: '127.0.0.1', port: 12345 }],
    settings: { ...DEFAULT_SETTINGS, ...settings },
    controller: { port: 9097, secret: 'test-only' },
    userSites: [{ domain: 'blocked.example', action: 'block' }, { domain: 'local.example', action: 'direct' }],
    appRules,
    killSwitch: true,
  };
}

test('basic VPN changes the active mode only, sending unmatched traffic through VPN without GEO files', () => {
  for (const mode of ['blocked', 'except-ru', 'global']) {
    const input = options({ mode });
    const config = buildBasicConfig(input);
    assert.equal(input.settings.mode, mode);
    assert.equal(config.rules.at(-1), `MATCH,${VPN}`);
    assert.ok(config.rules.every((rule) => !ruleCategories(rule).length));
    assert.deepEqual(config.dns['nameserver-policy'], {});
    assert.equal(config['geo-auto-update'], false);
    assert.ok(config.rules.includes('IP-CIDR,192.168.0.0/16,DIRECT,no-resolve'));
  }
});

test('basic mode keeps explicit site/app blocks, allowed exceptions and the protected listener', () => {
  const config = buildBasicConfig(options());
  assert.ok(config.rules.includes('PROCESS-NAME,deny.exe,REJECT'));
  assert.ok(config.rules.includes(`PROCESS-NAME,browser.exe,${VPN}`));
  assert.ok(config.rules.includes('DOMAIN-SUFFIX,blocked.example,REJECT'));
  assert.ok(config.rules.includes('DOMAIN-SUFFIX,local.example,DIRECT'));
  assert.deepEqual(config.listeners.find(({ name }) => name === 'halo-kill-switch'), {
    name: 'halo-kill-switch', type: 'mixed', listen: '127.0.0.1', port: KILL_SWITCH_PORT, proxy: VPN,
  });
  const blockedCountry = options();
  blockedCountry.routingRules = [{ process: 'strict-country.exe', action: 'block', policyBlocked: true }];
  assert.ok(buildBasicConfig(blockedCountry).rules.includes('PROCESS-NAME,strict-country.exe,REJECT'));
});

test('a GEO-dependent blocking or explicit split policy fails with an actionable error', () => {
  assert.throws(() => buildBasicConfig(options({ adblock: true })), /блокировки рекламы нужны геобазы/);
  assert.throws(() => buildBasicConfig(options({ mode: 'except-ru', otherApps: 'direct' })), /раздельного маршрута нужны геобазы/);
  assert.throws(() => buildBasicConfig(options({ mode: 'direct' })), /выберите режим/);
  assert.throws(() => buildBasicConfig({ ...options(), proxies: [] }), /нет доступного узла/);
});

test('the full config still applies the saved mode after geodata is restored', () => {
  const input = options({ mode: 'blocked', adblock: true });
  const config = buildConfig(input);
  assert.equal(config.rules.at(-1), 'MATCH,DIRECT');
  assert.ok(config.rules.includes('GEOSITE,category-ads-all,REJECT'));
});

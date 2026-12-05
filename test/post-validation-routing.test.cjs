const { test } = require('node:test');
const assert = require('node:assert/strict');
const { buildRules, VPN } = require('../electron/config.cjs');
const { previewChanges, snapshot } = require('../electron/routing-profiles.cjs');
const { filterRules } = require('../electron/geodata.cjs');

const suffix = 'DOMAIN-SUFFIX,example.test';
const controllerRule = 'NETWORK,UDP';

test('site and category VPN rules reject only matching UDP if the VPN target cannot carry it', () => {
  const apps = [{ process: 'test.exe', action: 'rules' }];
  const sites = [{ domain: 'example.test', action: 'vpn' }, { domain: 'direct.test', action: 'direct' }];
  const rules = buildRules({ userSites: sites, appRules: apps, settings: { mode: 'blocked' } });
  const check = (primary, guard) => {
    const index = rules.indexOf(primary);
    assert.notEqual(index, -1);
    assert.equal(rules[index + 1], guard);
    assert.ok(index < rules.indexOf('MATCH,DIRECT'));
  };
  check(suffix + ',' + VPN, 'AND,((NETWORK,UDP),(' + suffix + ')),REJECT');
  check('GEOSITE,youtube,' + VPN, 'AND,((NETWORK,UDP),(GEOSITE,youtube)),REJECT');
  check('GEOIP,ru-blocked,' + VPN + ',no-resolve', 'AND,((NETWORK,UDP),(GEOIP,ru-blocked,no-resolve)),REJECT');
  const direct = rules.indexOf('DOMAIN-SUFFIX,direct.test,DIRECT');
  assert.ok(direct >= 0);
  assert.ok(!rules.some((rule) => rule.includes('(DOMAIN-SUFFIX,direct.test)')));
  const scoped = buildRules({ appRules: apps, settings: { mode: 'blocked', otherApps: 'direct' } });
  const primary = 'AND,((PROCESS-NAME,test.exe),(GEOSITE,youtube)),' + VPN;
  assert.ok(scoped.includes(primary));
  assert.equal(scoped[scoped.indexOf(primary) + 1], 'AND,((NETWORK,UDP),(PROCESS-NAME,test.exe),(GEOSITE,youtube)),REJECT');
});

test('whole VPN tries its UDP target before rejecting, and unrelated split traffic remains direct', () => {
  for (const mode of ['global', 'except-ru']) {
    assert.deepEqual(buildRules({ settings: { mode } }).slice(-3), [controllerRule + ',' + VPN, controllerRule + ',REJECT', 'MATCH,' + VPN]);
  }
  const split = buildRules({ settings: { mode: 'blocked' } });
  assert.ok(!split.includes(controllerRule + ',REJECT'));
  assert.equal(split.at(-1), 'MATCH,DIRECT');
});

test('reapplying an equivalent saved profile does not interrupt active applications', () => {
  const before = {
    appRules: [{ process: 'browser.exe', action: 'vpn', name: 'Browser', icon: 'ui-icon', routeUpdatedAt: 100,
      trustedWifi: { id: 'home', name: 'Home' }, vpnExit: { mode: 'country', country: 'FI' } }],
    routingGroups: [], temporaryRoutes: {},
  };
  const saved = snapshot(before);
  const equivalent = {
    ...before, appRules: saved.rules.map((rule) => ({ ...rule, name: 'Browser renamed', trustedWifi: { name: 'New label', id: 'home' } })),
  };
  assert.deepEqual(previewChanges(before, equivalent), []);
  assert.deepEqual(previewChanges(before, {
    ...equivalent, appRules: equivalent.appRules.map((rule) => ({ ...rule, vpnExit: { mode: 'country', country: 'SE' } })),
  }), [{ process: 'browser.exe', from: 'vpn', to: 'vpn' }]);
  assert.deepEqual(previewChanges(before, { ...equivalent, appRules: [] }), [{ process: 'browser.exe', from: 'vpn', to: null }]);
});

test('a GeoIP list with no private category keeps the local exception at its original priority', () => {
  const rules = ['PROCESS-NAME,blocked.exe,REJECT', 'GEOIP,private,DIRECT,no-resolve', 'GEOIP,ru-blocked,VPN,no-resolve', 'MATCH,VPN'];
  const withoutPrivate = filterRules(rules, { geoip: new Set(['ru-blocked']) });
  assert.equal(withoutPrivate.rules[0], rules[0]);
  assert.ok(withoutPrivate.rules.includes('IP-CIDR,192.168.0.0/16,DIRECT,no-resolve'));
  assert.ok(withoutPrivate.rules.includes('IP-CIDR6,fc00::/7,DIRECT,no-resolve'));
  assert.ok(withoutPrivate.rules.indexOf('IP-CIDR,192.168.0.0/16,DIRECT,no-resolve') < withoutPrivate.rules.indexOf(rules[2]));
  assert.deepEqual(withoutPrivate.dropped, []);
  assert.deepEqual(filterRules(rules, { geoip: new Set(['private', 'ru-blocked']) }).rules, rules);
  assert.deepEqual(filterRules(rules, { geoip: null }).rules, rules);
});

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { buildConfig, toYaml } = require('../electron/config.cjs');
const resources = path.resolve(__dirname, '..', 'resources');
const binary = path.join(resources, process.platform === 'win32' ? 'core/mihomo.exe' : 'core-linux/mihomo');
const geoip = path.join(resources, 'geo/GeoIP.dat');

test('bundled mihomo accepts a nested GeoIP UDP guard with no-resolve intact', {
  skip: (!fs.existsSync(binary) || !fs.existsSync(geoip)) && 'bundled core and GeoIP unavailable',
  timeout: 10000,
}, (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'halo-site-udp-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.copyFileSync(geoip, path.join(dir, 'GeoIP.dat'));
  const cfg = buildConfig({ settings: { mixedPort: 0, mode: 'blocked' }, controller: { port: 9097, secret: 'test' } });
  cfg.rules = cfg.rules.filter((rule) => rule.includes('GEOIP,ru-blocked') || rule.startsWith('MATCH,'));
  cfg.dns = { enable: false };
  const file = path.join(dir, 'config.yaml');
  fs.writeFileSync(file, toYaml(cfg));
  execFileSync(binary, ['-t', '-d', dir, '-f', file], { timeout: 8000, stdio: 'pipe' });
});

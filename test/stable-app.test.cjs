const test = require('node:test');
const assert = require('node:assert/strict');
const yaml = require('js-yaml');
const { buildConfig, STABLE, AUTO, VPN, toYaml } = require('../electron/config.cjs');
const { settingsPatch } = require('../electron/validate.cjs');
const { readExport, previewChanges } = require('../electron/routing-profiles.cjs');
const { evaluateRule } = require('../electron/network-policy.cjs');

const app = (process, tolerance) => ({ process, name: process, action: 'vpn', vpnExit: { mode: 'stable', tolerance } });
const build = (selectedNode, autoTolerance, appRules) => buildConfig({
  selectedNode, settings: { autoTolerance }, appRules, controller: { port: 9099, secret: 'test' },
  proxies: ['A', 'B', 'Москва'].map((name) => ({ name })),
});

test('app and automatic tolerances are independent of main selection and shared only by matching app settings', () => {
  for (const main of ['A', 'B', AUTO]) {
    const cfg = build(main, 70, [app('a.exe', 200), app('b.exe', 90), app('c.exe', 200)]);
    const groups = cfg['proxy-groups'];
    assert.equal(groups.filter((g) => g.name.startsWith(STABLE)).length, 2);
    assert.equal(groups.find((g) => g.name === AUTO).tolerance, 70);
    for (const [process, ms] of [['a.exe', 200], ['b.exe', 90], ['c.exe', 200]]) {
      const group = groups.find((g) => g.name === STABLE + ms);
      assert.deepEqual(group.proxies, ['A', 'B']);
      assert.equal(group.tolerance, ms);
      assert.equal(group.type, 'url-test');
      assert.ok(cfg.rules.includes('PROCESS-NAME,' + process + ',' + group.name));
      assert.ok(!cfg.rules.includes('PROCESS-NAME,' + process + ',' + VPN));
      assert.ok(cfg.rules.includes('AND,((PROCESS-NAME,' + process + '),(NETWORK,UDP)),REJECT'));
    }
    const emitted = yaml.load(toYaml(cfg))['proxy-groups'];
    for (const g of emitted.filter((g) => g.type === 'url-test')) {
      assert.deepEqual(g.proxies, ['A', 'B', 'A']);
    }
  }
});

test('zero tolerance, validation, routing import and policy restrictions', () => {
  assert.deepEqual(settingsPatch({ autoTolerance: 0 }, []), { autoTolerance: 0 });
  for (const ms of [501, -10, 5, '200', 1.5]) assert.throws(() => settingsPatch({ autoTolerance: ms }, []));
  const data = (ms) => ({ routingGroups: [], temporaryRoutes: {}, appRules: [app('a.exe', ms)] });
  assert.equal(previewChanges(data(120), data(130)).length, 1);
  const raw = { format: 'halo-routing', version: 1, rules: data(120).appRules, groups: [], profiles: [] };
  assert.equal(readExport(raw).rules[0].vpnExit.tolerance, 120);
  assert.throws(() => readExport({ ...raw, rules: data(-10).appRules }));
  assert.equal(evaluateRule(raw.rules[0], { vpnNodes: new Set() }).action, 'block');
  assert.equal(evaluateRule({ ...raw.rules[0], trustedWifi: { id: 'home' } }, { vpnNodes: new Set(['A']) }).action, 'block');
  assert.equal(build('B', 0, [])['proxy-groups'].some((g) => g.name.startsWith(STABLE)), false);
});

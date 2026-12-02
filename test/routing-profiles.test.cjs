const test = require('node:test');
const assert = require('node:assert/strict');
const { effectiveRules, automaticProfile, readExport } = require('../electron/routing-profiles.cjs');
const { sampleTraffic, trafficTotals, localDay } = require('../electron/traffic-usage.cjs');
const { mergedSubscription, shortlist, rankSubscriptions } = require('../electron/subscription-pool.cjs');
const { buildConfig, AUTO } = require('../electron/config.cjs');

test('архив объединяет одинаковые узлы и выбирает подписку с большим числом рабочих серверов', () => {
  const profiles = [
    { id: 'a', name: 'Один', proxies: [{ name: 'Алматы' }, { name: 'Париж' }, { name: 'Цюрих' }] },
    { id: 'b', name: 'Два', proxies: [{ name: 'Алматы' }, { name: 'Токио' }] },
    { id: 'c', name: 'Три', proxies: [{ name: 'Рига' }] },
    { id: 'd', name: 'Четыре', proxies: [{ name: 'Рига' }] },
  ];
  const pool = mergedSubscription(profiles);
  assert.equal(new Set(pool.proxies.map(({ name }) => name)).size, 7);
  const candidates = shortlist(profiles, {});
  assert.equal(candidates.length, 3);
  const scores = rankSubscriptions(candidates, pool.proxies, { 'Алматы · Один': 20, 'Алматы · Два': 31, 'Токио · Два': 80 });
  assert.equal(scores[0].id, 'b');
  const config = buildConfig({ proxies: pool.proxies, preferredSubscription: 'b', controller: { port: 9097, secret: 'test' } });
  assert.deepEqual(config['proxy-groups'].find(({ name }) => name === AUTO).proxies, [
    'Алматы · Два', 'Токио · Два', 'Алматы · Один', 'Париж · Один', 'Цюрих · Один', 'Рига · Три', 'Рига · Четыре',
  ]);
});

test('каждый невыбранный кандидат периодически получает замеры', () => {
  const profiles = ['a', 'b', 'c', 'd', 'e'].map((id) => ({ id, proxies: [{}] }));
  const past = { a: { working: 3, checkedAt: 10 }, b: { working: 2, checkedAt: 10 }, c: { working: 1, checkedAt: 10 } };
  assert.deepEqual(shortlist(profiles, past).map(({ id }) => id), ['a', 'b', 'd']);
  past.d = { working: 0, checkedAt: 20 };
  assert.deepEqual(shortlist(profiles, past).map(({ id }) => id), ['a', 'b', 'e']);
});

test('временный маршрут сохраняет ограничения группы и после срока возвращает актуальный маршрут', () => {
  const data = {
    appRules: [{ name: 'Firefox', process: 'Firefox.exe', action: 'direct', groupId: 'b', inheritRoute: true }],
    routingGroups: [{ id: 'b', name: 'Браузеры', action: 'ethernet', trustedWifi: { id: 'home', name: 'Дом' } }],
    temporaryRoutes: { 'firefox.exe': { action: 'vpn', until: 300 } },
  };
  assert.equal(effectiveRules(data, 150)[0].action, 'vpn');
  assert.equal(effectiveRules(data, 150)[0].trustedWifi.id, 'home');
  assert.equal(effectiveRules(data, 350)[0].action, 'ethernet');
});

test('одновременные сети сравниваются по приоритету; импорт требует заново подтвердить доверие', () => {
  const data = { routingBindings: [{ networkId: 'wifi', priority: 10 }, { networkId: 'wired', priority: 20 }] };
  assert.equal(automaticProfile(data, { wifi: { id: 'wifi' }, ethernet: { id: 'wired' } }).networkId, 'wired');
  assert.equal(automaticProfile({ ...data, routingManual: true }, { wifi: { id: 'wifi' } }), null);
  const raw = { format: 'halo-routing', version: 1, groups: [], profiles: [], rules: [
    { name: 'Firefox', process: 'firefox.exe', action: 'wifi', trustedWifi: { id: 'old', name: 'Дом' }, url: 'secret' },
  ] };
  assert.notEqual(readExport(raw).rules[0].trustedWifi.id, 'old');
  assert.equal(readExport(raw).rules[0].url, undefined);
  assert.throws(() => readExport({ ...raw, version: 2 }));
});

test('локальная статистика считает разницу и корректно начинает новое соединение', () => {
  const now = Date.now();
  const first = sampleTraffic({}, new Map(), [{ id: 'a', process: 'firefox.exe', observation: { kind: 'adapter', adapter: 'Wi-Fi' }, upload: 5, download: 20 }], now);
  const second = sampleTraffic(first.days, first.baseline, [
    { id: 'a', process: 'firefox.exe', observation: { kind: 'adapter', adapter: 'Wi-Fi' }, upload: 7, download: 30 },
    { id: 'b', process: 'firefox.exe', observation: { kind: 'vpn' }, upload: 2, download: 11 },
  ], now);
  assert.deepEqual(trafficTotals(second.days, localDay(now), localDay(now)).map(({ route, up, down }) => [route, up, down]), [['Wi-Fi', 7, 30], ['VPN', 2, 11]]);
});

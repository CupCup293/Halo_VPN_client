const test = require('node:test');
const assert = require('node:assert');
const { buildRules, buildConfig, uniqueNames, VPN, KILL_SWITCH_PORT } = require('../electron/config.cjs');
const { connectionProcess, observedRoute } = require('../electron/network-diagnostics.cjs');

const base = { mode: 'blocked', categories: { rkn: true, youtube: true, meta: false, twitter: false, ai: false, discord: false, telegram: false } };

test('режим «Обход блокировок»: списки в VPN, остальное напрямую', () => {
  const rules = buildRules({ settings: base });
  assert.ok(rules.includes(`GEOSITE,ru-blocked,${VPN}`));
  assert.ok(rules.includes(`GEOIP,ru-blocked,${VPN},no-resolve`));
  assert.ok(rules.includes(`GEOSITE,youtube,${VPN}`));
  assert.ok(!rules.some((r) => r.startsWith('GEOSITE,instagram')));
  assert.equal(rules.at(-1), 'MATCH,DIRECT');
  assert.ok(rules.indexOf('GEOSITE,ru-available-only-inside,DIRECT') < rules.indexOf(`GEOSITE,ru-blocked,${VPN}`));
});

test('правила приложений идут раньше списков', () => {
  const rules = buildRules({
    settings: base,
    appRules: [
      { process: 'Discord.exe', action: 'vpn' },
      { process: 'steam.exe', action: 'direct' },
      { process: 'chrome.exe', action: 'rules' },
    ],
  });
  const iDiscord = rules.indexOf(`PROCESS-NAME,Discord.exe,${VPN}`);
  assert.ok(iDiscord > 0 && iDiscord < rules.indexOf(`GEOSITE,ru-blocked,${VPN}`));
  assert.ok(rules.includes('PROCESS-NAME,steam.exe,DIRECT'));
  assert.ok(!rules.some((r) => r.includes('chrome.exe')));
});

test('Wi-Fi и Ethernet привязываются к разным адаптерам и не входят в группу VPN', () => {
  const cfg = buildConfig({
    proxies: [],
    controller: { port: 9097, secret: 'x' },
    appRules: [{ process: 'firefox.exe', action: 'wifi' }, { process: 'steam.exe', action: 'ethernet' }],
    uplinks: { wifi: { id: 'home', interfaceName: 'Беспроводная сеть' }, ethernet: { id: 'wired', interfaceName: 'Ethernet' } },
  });
  assert.deepEqual(cfg.proxies.map((proxy) => proxy['interface-name']), ['Беспроводная сеть', 'Ethernet']);
  assert.deepEqual(cfg.rules.slice(0, 2), ['PROCESS-NAME,firefox.exe,HALO-DIRECT-WIFI', 'PROCESS-NAME,steam.exe,HALO-DIRECT-ETHERNET']);
  assert.deepEqual(cfg['proxy-groups'][1].proxies, ['REJECT']);
});

test('Kill Switch блокирует приложение в другой сети и при пропаже доверенной сети', () => {
  const appRules = [{ process: 'firefox.exe', action: 'vpn', trustedWifi: { id: 'home', name: 'Home' } }];
  assert.equal(buildRules({ appRules })[0], 'PROCESS-NAME,firefox.exe,REJECT');
  assert.equal(buildRules({ appRules, uplinks: { wifi: { id: 'other', name: 'Home' } } })[0], 'PROCESS-NAME,firefox.exe,REJECT');
  assert.ok(buildRules({ appRules, uplinks: { wifi: { id: 'home' } } }).includes('PROCESS-NAME,firefox.exe,VPN'));
  assert.equal(buildRules({ appRules: [{ process: 'firefox.exe', action: 'ethernet' }] })[0], 'PROCESS-NAME,firefox.exe,REJECT');
});

test('выбранный адаптер сохраняет маршрут при переименовании и блокирует его при отключении', () => {
  const appRules = [{ process: 'firefox.exe', action: 'wifi', adapterId: 'chosen' }];
  const args = { appRules, uplinks: { wifi: { adapterId: 'other', interfaceName: 'Wi-Fi' } } };
  const adapter = { adapterId: 'chosen', interfaceName: 'Казахстан', kind: 'wifi', ready: true };
  assert.equal(buildRules(args)[0], 'PROCESS-NAME,firefox.exe,REJECT');
  const cfg = buildConfig({ ...args, adapters: [adapter], controller: { port: 1, secret: 'test' } });
  const connection = { id: 'one', metadata: { processPath: 'C:\\Programs\\Firefox.EXE' }, chains: ['HALO-ADAPTER-chosen'], rule: 'ProcessName' };
  assert.equal(connectionProcess(connection), 'firefox.exe');
  assert.equal(observedRoute(connection, cfg, 42).adapter, 'Казахстан');
  assert.equal(observedRoute({ chains: ['DIRECT'] }, cfg).kind, 'direct');
});

test('«Остальные приложения: напрямую» — списки только для выбранных', () => {
  const rules = buildRules({ settings: { ...base, otherApps: 'direct' }, appRules: [{ process: 'chrome.exe', action: 'rules' }] });
  assert.ok(rules.includes(`AND,((PROCESS-NAME,chrome.exe),(GEOSITE,ru-blocked)),${VPN}`));
  assert.ok(rules.includes(`AND,((PROCESS-NAME,chrome.exe),(GEOIP,ru-blocked)),${VPN}`));
  assert.ok(!rules.includes(`GEOSITE,ru-blocked,${VPN}`));
});

test('режимы «Кроме РФ» и «Весь трафик»', () => {
  const ex = buildRules({ settings: { ...base, mode: 'except-ru' } });
  assert.ok(ex.includes('GEOIP,RU,DIRECT'));
  assert.equal(ex.at(-1), `MATCH,${VPN}`);
  assert.equal(buildRules({ settings: { ...base, mode: 'global' } }).at(-1), `MATCH,${VPN}`);
});

test('конфиг: группы, одинаковые имена, TUN', () => {
  const cfg = buildConfig({
    proxies: [
      { name: 'A', type: 'ss', server: 's', port: 1, cipher: 'aes-128-gcm', password: 'p' },
      { name: 'A', type: 'ss', server: 's2', port: 1, cipher: 'aes-128-gcm', password: 'p' },
    ],
    settings: { ...base, tun: true },
    controller: { port: 9097, secret: 'x' },
  });
  assert.deepEqual(cfg.proxies.map((p) => p.name), ['A', 'A (2)']);
  assert.equal(cfg['proxy-groups'][0].name, VPN);
  assert.equal(cfg.tun.enable, true);
  assert.ok(Object.keys(cfg.dns['nameserver-policy'])[0].includes('geosite:ru-blocked'));
});

test('геоблок по умолчанию и проверочные домены IP', () => {
  const rules = buildRules({ settings: { mode: 'blocked' } });
  assert.ok(rules.includes(`GEOSITE,netflix,${VPN}`));
  assert.ok(rules.includes(`GEOSITE,spotify,${VPN}`));
  assert.ok(rules.includes('DOMAIN,ipwho.is,DIRECT'));
  assert.ok(rules.includes(`DOMAIN,ipinfo.io,${VPN}`));
  assert.ok(rules.includes('DOMAIN-SUFFIX,2ip.io,DIRECT'));
});

test('«Всё, кроме РФ»: заблокированное на русских доменах всё равно в VPN', () => {
  const rules = buildRules({ settings: { mode: 'except-ru' } });
  assert.ok(rules.indexOf(`GEOSITE,ru-blocked,${VPN}`) < rules.indexOf('DOMAIN-SUFFIX,ru,DIRECT'));
  assert.equal(rules.at(-1), `MATCH,${VPN}`);
});

test('привязка к сетевой карте, когда рядом чужой TUN', () => {
  const cfg = buildConfig({ proxies: [], settings: {}, controller: { port: 1, secret: 'x' }, bindInterface: 'Wi-Fi' });
  assert.equal(cfg['interface-name'], 'Wi-Fi');
  assert.equal(buildConfig({ proxies: [], settings: {}, controller: { port: 1, secret: 'x' } })['interface-name'], undefined);
});

test('«Авто · лучший» перепроверяет задержку чаще с умным резервом', () => {
  const cfg = buildConfig({ proxies: [{ name: 'A', type: 'ss', server: 's', port: 1, cipher: 'aes-128-gcm', password: 'p' }], settings: {}, controller: { port: 1, secret: 'x' } });
  assert.equal(cfg['proxy-groups'][1].interval, 15);
  assert.equal(cfg['proxy-groups'][1]['max-failed-times'], 2);
});

test('резервный listen для Kill Switch доступен только на loopback и закреплён за VPN даже в прямом режиме', () => {
  const options = { proxies: [], settings: { mode: 'direct', allowLan: true }, controller: { port: 1, secret: 'x' } };
  const cfg = buildConfig({ ...options, killSwitch: true });
  assert.deepEqual(cfg.listeners, [{
    name: 'halo-kill-switch', type: 'mixed', listen: '127.0.0.1', port: KILL_SWITCH_PORT, proxy: VPN,
  }]);
  assert.deepEqual(cfg['proxy-groups'][1].proxies, ['REJECT']);
  assert.equal(buildConfig(options).listeners, undefined);
});

test('имена зарезервированных и одноимённых узлов совпадают в приложении и ядре', () => {
  const proxies = ['VPN', 'VPN', 'PASS', 'HALO-ADAPTER-123'].map((name) => ({ name }));
  const nodes = uniqueNames(proxies);
  assert.deepEqual(nodes.map(({ name }) => name), ['VPN (2)', 'VPN (3)', 'PASS (2)', 'Подписка HALO-ADAPTER-123']);
  const cfg = buildConfig({ proxies: nodes, controller: { port: 1, secret: 'x' } });
  assert.deepEqual(cfg.proxies, nodes);
});

test('предпочтительная российская подписка не вытесняет зарубежный резерв авторежима', () => {
  const cfg = buildConfig({
    proxies: [{ name: 'Москва', sourceProfile: 'ru' }, { name: 'Алматы', sourceProfile: 'kz' }],
    preferredSubscription: 'ru',
    controller: { port: 1, secret: 'x' },
  });
  assert.deepEqual(cfg['proxy-groups'][1].proxies, ['Алматы']);
  assert.ok(cfg['proxy-groups'][0].proxies.includes('Москва'));
});

test('адреса серверов резолвятся только через DoH', () => {
  const cfg = buildConfig({ proxies: [], settings: {}, controller: { port: 1, secret: 'x' } });
  assert.ok(cfg.dns['proxy-server-nameserver'].every((s) => s.startsWith('https://')));
});

test('ручной основной узел имеет VPN-резерв, а конкретные выходы приложений изолированы', () => {
  const proxies = ['Первый', 'Второй', '🇷🇺 Москва'].map((name) => ({ name }));
  const config = buildConfig({
    proxies, selectedNode: 'Первый', controller: { port: 1, secret: 'x' }, exitPorts: [13001, 13002],
    routingRules: [
      { process: 'a.exe', action: 'vpn', vpnNode: 'Первый' },
      { process: 'b.exe', action: 'vpn', vpnNode: 'Второй' },
      { process: 'c.exe', action: 'vpn', vpnNode: 'Удалённый' },
    ],
  });
  const groups = config['proxy-groups'];
  const fallback = groups.find((group) => group.type === 'fallback');
  assert.deepEqual(fallback.proxies, ['Первый', 'Второй']);
  assert.equal(groups[0].proxies[0], fallback.name);
  for (const process of ['a.exe', 'b.exe']) {
    const target = config.rules.find((rule) => rule.startsWith(`PROCESS-NAME,${process},`)).split(',')[2];
    assert.deepEqual(groups.find(({ name }) => name === target).proxies, [process === 'a.exe' ? 'Первый' : 'Второй']);
  }
  assert.ok(config.rules.includes('PROCESS-NAME,c.exe,REJECT'));
  assert.equal(config.listeners.length, 2);
  assert.ok(config.listeners.every((listener) => listener.listen === '127.0.0.1' && listener.users[0].password === 'x'));
  assert.ok(!buildConfig({ proxies, selectedNode: 'Первый', settings: { smartReserve: false }, controller: { port: 1, secret: 'x' } })['proxy-groups'].some((group) => group.type === 'fallback'));
});

test('автовыбор не берёт узлы с выходом в России', () => {
  const mk = (name) => ({ name, type: 'ss', server: 's', port: 1, cipher: 'aes-128-gcm', password: 'p' });
  const cfg = buildConfig({
    proxies: [mk('🇷🇺 Москва, Россия'), mk('Дарвин ВПН | Через РФ'), mk('🇩🇪 Берлин'), mk('FastCom VPN | Казахстан')],
    settings: {},
    controller: { port: 1, secret: 'x' },
  });
  assert.deepEqual(cfg['proxy-groups'][1].proxies, ['🇩🇪 Берлин', 'FastCom VPN | Казахстан']);
  assert.equal(cfg['proxy-groups'][0].proxies.length, 5); // в ручном выборе — все узлы + «Авто»
});

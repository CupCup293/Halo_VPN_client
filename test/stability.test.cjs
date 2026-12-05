// «Все подписки», обновление гео-баз и стабильность ядра: многократный запуск, перезагрузка конфига и остановка.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const { once } = require('node:events');
const { setTimeout: wait } = require('node:timers/promises');
const os = require('node:os');
const path = require('node:path');
const { mergedSubscription, MERGED } = require('../electron/subscription-pool.cjs');
const { updateGeo, filterNameserverPolicy, GEO_MIRRORS, installBundledGeo, selectGeo, TARGET } = require('../electron/geo-update.cjs');
const geodata = require('../electron/geodata.cjs');
const { buildConfig, toYaml, VPN } = require('../electron/config.cjs');
const { buildBasicConfig } = require('../electron/geo-basic.cjs');
const { Core } = require('../electron/core.cjs');
const { waitForLocalListeners } = require('../electron/connection-start.cjs');
const { freePort } = require('../electron/network-diagnostics.cjs');
const { mainSelection } = require('../electron/exit-routing.cjs');

test('«Все подписки» появляются только при двух подписках и складывают остаток', () => {
  const a = { id: 'a', name: 'A', proxies: [{ name: 'x' }], usage: { upload: 1, download: 2, total: 10, expire: 1000 } };
  const b = { id: 'b', name: 'B', proxies: [{ name: 'x' }], usage: { upload: 0, download: 3, total: 20, expire: 5000 } };
  assert.equal(mergedSubscription([a]), null);
  const merged = mergedSubscription([a, b]);
  assert.equal(merged.id, MERGED);
  assert.equal(merged.merged, true);
  assert.deepEqual(merged.proxies.map((p) => p.name), ['x · A', 'x · B']);
  assert.deepEqual(merged.usage, { upload: 1, download: 5, total: 30, expire: 5000 });
  const unlimited = mergedSubscription([a, { ...b, usage: null }]);
  assert.equal(unlimited.usage.total, 0);
  assert.equal(unlimited.usage.expire, 0);
});

test('категории без базы убираются из nameserver-policy', () => {
  const policy = { 'geosite:ru-blocked,youtube,missing': ['https://1.1.1.1/dns-query#VPN'], 'geosite:missing': ['x'], '+.lan': ['y'] };
  assert.deepEqual(filterNameserverPolicy(policy, new Set(['ru-blocked', 'youtube'])), {
    'geosite:ru-blocked,youtube': ['https://1.1.1.1/dns-query#VPN'],
    '+.lan': ['y'],
  });
  assert.equal(filterNameserverPolicy(policy, null), policy);
});

const root = path.join(__dirname, '..');
const bin = process.platform === 'win32' ? path.join(root, 'resources', 'core', 'mihomo.exe') : path.join(root, 'resources', 'core-linux', 'mihomo');
const geoDir = path.join(root, 'resources', 'geo');
const runnable = fs.existsSync(bin) && fs.existsSync(path.join(geoDir, 'GeoSite.dat')) && (process.platform === 'win32' || process.platform === 'linux');

test('mihomo starts ordinary VPN in an empty directory without geodata', {
  skip: !fs.existsSync(bin) && 'нет ядра', timeout: 15000,
}, async (t) => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'halo-basic-vpn-'));
  const core = new Core({ binPath: bin, workDir: work });
  t.after(async () => { await core.stop(); fs.rmSync(work, { recursive: true, force: true }); });
  core.controller.port = await freePort();
  const mixedPort = await freePort();
  const cfg = buildBasicConfig({
    proxies: [{ name: 'Stub upstream', type: 'http', server: '127.0.0.1', port: 9 }],
    settings: { mode: 'blocked', mixedPort }, controller: core.controller,
    userSites: [{ domain: 'blocked.example', action: 'block' }],
  });
  core.writeConfig(toYaml(cfg));
  await core.start();
  await waitForLocalListeners(core, [mixedPort]);
  const { rules } = await core.api('GET', '/rules');
  assert.equal(rules.at(-1).proxy, VPN);
  assert.ok(rules.some((rule) => rule.payload === 'blocked.example' && rule.proxy === 'REJECT'));
  for (const name of Object.values(TARGET)) assert.ok(!fs.existsSync(path.join(work, name)));
});

test('геобазы: резервное зеркало, отказ второй загрузки и откат всей пары', {
  skip: !runnable && 'нет ядра или встроенного комплекта', timeout: 60000,
}, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'halo-geo-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const binPath = bin;
  const first = await installBundledGeo(dir, geoDir, { binPath });
  const reply = (kind) => new Response(require('node:stream').Readable.toWeb(fs.createReadStream(path.join(geoDir, TARGET[kind]))));
  const options = { binPath };
  await assert.rejects(updateGeo(dir, async (url) => {
    if (url.endsWith('geoip.dat')) return reply('geoip');
    return new Response('truncated');
  }, options), /GeoSite.dat.*SHA-256/);
  assert.equal((await selectGeo(dir)).dir, first.dir);
  assert.equal(fs.readdirSync(dir).filter((entry) => entry.startsWith('.')).length, 0);
  const second = await updateGeo(dir, async (url) => {
    const kind = url.endsWith('geoip.dat') ? 'geoip' : 'geosite';
    return url === GEO_MIRRORS[kind][0] ? new Response('blocked', { status: 403 }) : reply(kind);
  }, options);
  assert.match(second.reason, /ghfast/);
  assert.equal((await selectGeo(dir)).dir, second.dir);

  // The paths used by a core session are pinned to one generation.
  const core = new Core({ binPath, workDir: dir });
  core.geoDir = second.dir;
  core.controller.port = await freePort();
  core.writeConfig(toYaml({ 'external-controller': `127.0.0.1:${core.controller.port}`,
    secret: core.controller.secret, 'geodata-mode': true, rules: ['GEOIP,ru-blocked,REJECT,no-resolve', 'GEOSITE,ru-blocked,REJECT', 'MATCH,DIRECT'] }));
  try {
    await core.start();
    await core.reload();
  } finally {
    await core.stop();
  }

  fs.truncateSync(path.join(second.dir, TARGET.geosite), 20);
  const fallback = await selectGeo(dir);
  assert.equal(fallback.dir, first.dir);
  assert.match(fallback.reason, /повреждён/);
});

test('mihomo переключает основной узел и независимо тестирует два выхода', {
  skip: !runnable && 'нет ядра или гео-баз',
  timeout: 25000,
}, async () => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'halo-exit-reserve-'));
  for (const name of ['GeoIP.dat', 'GeoSite.dat']) fs.copyFileSync(path.join(geoDir, name), path.join(work, name));
  const endpoints = [];
  async function provider(name, sample) {
    const sockets = new Set();
    const server = http.createServer();
    server.on('connect', (_req, socket) => {
      sockets.add(socket);
      socket.once('close', () => sockets.delete(socket));
      socket.on('error', () => {});
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      socket.once('data', (bytes) => {
        if (bytes.toString().split(' ')[1] === '/health') {
          socket.end('HTTP/1.1 204 No Content\r\nConnection: close\r\n\r\n');
        } else socket.end(`HTTP/1.1 200 OK\r\nContent-Length: ${Buffer.byteLength(sample)}\r\nConnection: close\r\n\r\n${sample}`);
      });
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const close = async () => {
      for (const socket of sockets) socket.destroy();
      if (server.listening) await new Promise((resolve) => server.close(resolve));
    };
    endpoints.push(close);
    return { close, proxy: { name, type: 'http', server: '127.0.0.1', port: server.address().port } };
  }
  const core = new Core({ binPath: bin, workDir: work });
  try {
    const first = await provider('Primary', '{"ip":"203.0.113.1","country":"FI"}');
    const second = await provider('Reserve', '{"ip":"203.0.113.2","country":"DE"}');
    core.controller.port = await freePort();
    const port = await freePort();
    const exitPorts = [await freePort(), await freePort()];
    const cfg = buildConfig({ proxies: [first.proxy, second.proxy], selectedNode: 'Primary',
      settings: { mixedPort: port, mode: 'global' }, controller: core.controller, exitPorts });
    for (const group of cfg['proxy-groups'].filter(({ url }) => url)) {
      group.url = 'http://127.0.0.1:9/health';
      group.interval = 1;
      group.timeout = 1000;
    }
    cfg.rules = ['MATCH,VPN'];
    cfg.dns.enable = false;
    core.writeConfig(toYaml(cfg));
    await core.start();
    function request(localPort, auth) {
      return new Promise((resolve, reject) => {
        const req = http.get({
          host: '127.0.0.1', port: localPort, path: 'http://127.0.0.1:9/ip', agent: false,
          headers: { Host: '127.0.0.1:9', ...(auth ? { 'Proxy-Authorization': `Basic ${Buffer.from(auth).toString('base64')}` } : {}) },
        }, (response) => {
          let body = '';
          response.setEncoding('utf8');
          response.on('data', (chunk) => { body += chunk; });
          response.on('end', () => { try { resolve(JSON.parse(body)); } catch (error) { reject(error); } });
          response.on('error', reject);
        });
        req.on('error', reject);
        req.setTimeout(2500, () => req.destroy(new Error('прокси не ответил')));
      });
    }
    const auth = `halo-check:${core.controller.secret}`;
    const result = await Promise.all(cfg.listeners.map(async (listener, index) => {
      await core.api('PUT', `/proxies/${encodeURIComponent(listener.proxy)}`, { name: index === 0 ? 'Primary' : 'Reserve' });
      return request(listener.port, auth);
    }));
    assert.deepEqual(result.map(({ country }) => country), ['FI', 'DE']);
    assert.equal((await request(port)).country, 'FI');
    await first.close();
    let active;
    for (let i = 0; i < 35; i++) {
      active = mainSelection((await core.api('GET', '/proxies')).proxies);
      if (active === 'Reserve') break;
      await wait(200);
    }
    assert.equal(active, 'Reserve');
    assert.equal((await request(port)).country, 'DE');
  } finally {
    await core.stop();
    await Promise.all(endpoints.map((close) => close()));
    fs.rmSync(work, { recursive: true, force: true });
  }
});

test('локальный прокси Kill Switch идёт через узел и прекращает доступ при остановке и сбое ядра', {
  skip: !runnable && 'нет ядра или гео-баз',
  timeout: 30000,
}, async () => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'halo-protected-proxy-'));
  for (const name of ['GeoIP.dat', 'GeoSite.dat']) fs.copyFileSync(path.join(geoDir, name), path.join(work, name));
  const upstream = http.createServer();
  const sockets = new Set();
  upstream.on('connect', (_request, socket) => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
    socket.on('error', () => {});
    socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
    socket.once('data', (bytes) => {
      if (bytes.toString().startsWith('GET /stream ')) {
        socket.write('HTTP/1.1 200 OK\r\nContent-Length: 200\r\n\r\nopen');
      } else {
        socket.end('HTTP/1.1 200 OK\r\nContent-Length: 9\r\nConnection: close\r\n\r\nvia-halo\n');
      }
    });
  });
  await new Promise((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  const core = new Core({ binPath: bin, workDir: work });
  try {
    core.controller.port = await freePort();
    const port = await freePort();
    const cfg = buildConfig({
      proxies: [{ name: 'Local upstream', type: 'http', server: '127.0.0.1', port: upstream.address().port }],
      settings: { mode: 'direct', mixedPort: 0 },
      controller: core.controller,
      killSwitch: true,
    });
    cfg.listeners[0].port = port;
    cfg['proxy-groups'][0].proxies = ['Local upstream'];
    cfg['proxy-groups'].pop();
    cfg.dns.enable = false;
    core.writeConfig(toYaml(cfg));
    function request(target = '/', keepOpen = false, timeout = 3500) {
      return new Promise((resolve, reject) => {
        const req = http.get({
          host: '127.0.0.1', port, path: `http://127.0.0.1:9${target}`,
          headers: { Host: '127.0.0.1:9' }, agent: false,
        }, (res) => {
          if (keepOpen) {
            res.resume();
            res.on('error', () => {});
            resolve({ status: res.statusCode, close: new Promise((done) => res.once('close', done)) });
            return;
          }
          let body = '';
          res.setEncoding('utf8');
          res.on('data', (chunk) => { body += chunk; });
          res.on('end', () => resolve({ status: res.statusCode, body }));
          res.on('error', reject);
        });
        req.on('error', reject);
        req.setTimeout(timeout, () => req.destroy(new Error('таймаут прокси')));
      });
    }
    // The listener can accept TCP while mihomo is still loading providers with
    // external tunnel traffic suspended. Verify the actual fixture route before
    // opening each stream; never retry the failure assertions below.
    async function assertProtectedRouteReady() {
      const deadline = Date.now() + 3000;
      const expected = { status: 200, body: 'via-halo\n' };
      let result;
      do {
        result = await request('/', false, Math.max(1, deadline - Date.now()));
        if (result.status !== 502 || !core.running || Date.now() >= deadline) break;
        await wait(50);
      } while (Date.now() < deadline);
      assert.deepEqual(result, expected);
    }
    await core.start();
    await waitForLocalListeners(core, [port]);
    await assertProtectedRouteReady();
    const live = await request('/stream', true);
    assert.equal(live.status, 200);
    await core.stop();
    await live.close;
    await assert.rejects(request(), { code: 'ECONNREFUSED' });
    await core.start();
    await waitForLocalListeners(core, [port]);
    await assertProtectedRouteReady();
    const liveBeforeCrash = await request('/stream', true);
    assert.equal(liveBeforeCrash.status, 200);
    const exited = once(core, 'exit');
    core.proc.kill();
    await exited;
    await liveBeforeCrash.close;
    await assert.rejects(request(), { code: 'ECONNREFUSED' });
  } finally {
    await core.stop();
    for (const socket of sockets) socket.destroy();
    await new Promise((resolve) => upstream.close(resolve));
    fs.rmSync(work, { recursive: true, force: true });
  }
});

test('стабильность ядра: 5 запусков, 30 перезагрузок конфига, без зависаний', { skip: !runnable && 'нет ядра или гео-баз (npm run fetch:resources, --core-linux)', timeout: 180000 }, async () => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'halo-core-'));
  for (const name of ['GeoIP.dat', 'GeoSite.dat']) fs.copyFileSync(path.join(geoDir, name), path.join(work, name));
  const core = new Core({ binPath: bin, workDir: work });
  core.controller.port = 19097 + Math.floor(Math.random() * 500);
  const proxies = [
    { name: 'Тест-1', type: 'ss', server: '127.0.0.1', port: 9, cipher: 'aes-128-gcm', password: 'x' },
    { name: 'Тест-2', type: 'trojan', server: '127.0.0.1', port: 9, password: 'x', sni: 'example.com' },
  ];
  const modes = ['blocked', 'except-ru', 'global'];
  const config = (i) => {
    const cfg = buildConfig({
      proxies, controller: core.controller,
      settings: { mode: modes[i % 3], mixedPort: 17890 + (core.controller.port % 1000), adblock: i % 2 === 0, tun: false, autoUpdateLists: false },
      userSites: [{ domain: `site${i}.example`, action: 'vpn' }],
    });
    // Ядро не должно ходить в сеть за базами во время теста.
    cfg['geo-auto-update'] = false;
    return toYaml(cfg);
  };
  try {
    for (let run = 0; run < 5; run++) {
      core.writeConfig(config(run));
      await core.start();
      assert.ok(core.running, 'ядро запустилось');
      const version = await core.api('GET', '/version');
      assert.ok(version.version, 'API отвечает');
      for (let i = 0; i < 6; i++) {
        core.writeConfig(config(run * 6 + i));
        await core.reload();
        const { rules } = await core.api('GET', '/rules');
        assert.ok(rules.length > 3, 'правила загружены');
      }
      const { proxies: groups } = await core.api('GET', '/proxies');
      assert.ok(groups['VPN'] && groups['Авто · лучший'], 'группы на месте');
      await core.api('PUT', `/proxies/${encodeURIComponent('VPN')}`, { name: 'Тест-2' });
      await core.stop();
      // Порт API освобождается — следующий запуск не должен упасть.
      await new Promise((r) => setTimeout(r, 300));
      assert.equal(core.running, false);
    }
  } finally {
    await core.stop();
    fs.rmSync(work, { recursive: true, force: true });
  }
});

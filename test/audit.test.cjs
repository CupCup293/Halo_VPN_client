// Проверки входных данных, найденные при аудите: настройки, подписки, служба.
const test = require('node:test');
const assert = require('node:assert/strict');
const validate = require('../electron/validate.cjs');
const { parseSubscription, fetchSubscription } = require('../electron/subscription.cjs');
const { CATEGORIES } = require('../electron/config.cjs');

const categories = Object.keys(CATEGORIES);

test('настройки: принимаются только известные ключи и допустимые значения', () => {
  assert.deepEqual(validate.settingsPatch({ mode: 'global', tun: true, mixedPort: 7891 }, categories), { mode: 'global', tun: true, mixedPort: 7891 });
  assert.deepEqual(validate.settingsPatch({ doh: 'https://dns.example/dns-query' }, categories), { doh: 'https://dns.example/dns-query' });
  assert.deepEqual(validate.settingsPatch({ categories: { rkn: false, unknown: true, youtube: 'yes' } }, categories), { categories: { rkn: false } });
  assert.throws(() => validate.settingsPatch({ mixedPort: 80 }, categories), /Порт/);
  assert.throws(() => validate.settingsPatch({ mixedPort: '7890' }, categories), /Порт/);
  assert.throws(() => validate.settingsPatch({ doh: 'http://1.1.1.1/dns-query' }, categories), /DoH/);
  assert.throws(() => validate.settingsPatch({ doh: 'https://x/dns#VPN' }, categories), /DoH/);
  assert.throws(() => validate.settingsPatch({ mode: 'everything' }, categories), /mode/);
  assert.throws(() => validate.settingsPatch({ tun: 1 }, categories), /tun/);
  assert.throws(() => validate.settingsPatch({ 'external-ui': '/tmp' }, categories), /Неизвестная настройка/);
  assert.throws(() => validate.settingsPatch(null, categories), /Некорректные/);
});

test('подписка: служебные типы и ssh отбрасываются, имена очищаются', () => {
  const { proxies } = parseSubscription([
    'proxies:',
    '  - {name: "ключ", type: ssh, server: x, port: 22, private-key: "C:/Users/me/.ssh/id_rsa"}',
    '  - {name: "прямо", type: direct}',
    '  - {name: "без сервера", type: vless, port: 443}',
    '  - {name: "неверный порт", type: ss, server: example.org, port: 65536}',
    '  - {name: "нет порта", type: ss, server: example.org}',
    '  - {name: "ok\\nстрока", type: SS, server: 1.1.1.1, port: "443", cipher: aes-128-gcm, password: p}',
  ].join('\n'));
  assert.equal(proxies.length, 1);
  assert.equal(proxies[0].type, 'ss');
  assert.equal(proxies[0].name, 'ok строка');
  assert.equal(proxies[0].port, 443);
});

test('подписка: слишком большой ответ не читается целиком', async () => {
  const huge = 'a'.repeat(21 * 1024 * 1024);
  await assert.rejects(fetchSubscription('https://sub.example/x', async () => new Response(huge)), /слишком большая/);
  await assert.rejects(
    fetchSubscription('https://sub.example/x', async () => new Response('x', { headers: { 'content-length': String(50 * 1024 * 1024) } })),
    /слишком большая/,
  );
});

test('«Разрешить LAN» пускает только локальные сети', () => {
  const { buildConfig } = require('../electron/config.cjs');
  const cfg = buildConfig({ proxies: [], settings: { allowLan: true }, controller: { port: 1, secret: 'x' } });
  assert.equal(cfg['bind-address'], '*');
  assert.ok(cfg['lan-allowed-ips'].includes('192.168.0.0/16'));
  assert.ok(!cfg['lan-allowed-ips'].some((net) => net.startsWith('0.0.0.0')));
  const local = buildConfig({ proxies: [], settings: { allowLan: false }, controller: { port: 1, secret: 'x' } });
  assert.equal(local['bind-address'], '127.0.0.1');
  assert.equal(local['lan-allowed-ips'], undefined);
});

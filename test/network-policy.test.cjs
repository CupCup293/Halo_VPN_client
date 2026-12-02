const test = require('node:test');
const assert = require('node:assert/strict');
const { evaluateRule, previewRule } = require('../electron/network-policy.cjs');
const { probeQueue, mainSelection } = require('../electron/exit-routing.cjs');

const now = 60000;
const context = {
  trustedWifiId: 'home',
  available: new Set(['wifi', 'vpn']),
  health: {
    wifi: { ok: true, checkedAt: now, healthySince: 1, country: 'KZ' },
    vpn: { ok: true, checkedAt: now, healthySince: 1, country: 'KZ', vpnNode: 'Node KZ' },
  },
};

test('резервный VPN работает без Wi-Fi, но доверенная сеть имеет приоритет', () => {
  const lost = { ...context, trustedWifiId: null, available: new Set(['vpn']) };
  const rule = { action: 'wifi', fallback: 'vpn', country: 'KZ' };
  assert.equal(evaluateRule(rule, lost, null, now).vpnNode, 'Node KZ');
  assert.equal(evaluateRule({ ...rule, trustedWifi: { id: 'home' } }, lost, null, now).action, 'block');
  assert.equal(previewRule({ ...rule, trustedWifi: { id: 'home' } }).find(({ title }) => title === 'Wi-Fi пропал').action, 'block');
});

test('автоматический возврат требует устойчивого интернета; ручной сохраняет резерв', () => {
  const rule = { action: 'wifi', fallback: 'vpn' };
  const reserve = { action: 'vpn', reserve: true };
  const unstable = { ...context, health: { ...context.health, wifi: { ...context.health.wifi, healthySince: now - 1000 } } };
  assert.equal(evaluateRule(rule, unstable, reserve, now).action, 'vpn');
  assert.equal(evaluateRule(rule, context, reserve, now).action, 'wifi');
  assert.equal(evaluateRule({ ...rule, returnMode: 'manual' }, context, reserve, now).action, 'vpn');
});

test('устаревшая проверка страны блокирует, пока нет свежего подтверждения', () => {
  assert.equal(evaluateRule({ action: 'wifi', country: 'KZ' }, context, null, now + 31000).action, 'block');
  assert.equal(evaluateRule({ action: 'wifi', country: 'RU' }, context, null, now).action, 'block');
});

test('два приложения выбирают разные подтверждённые страны, даже если название узла неверно', () => {
  const exits = new Map([
    ['🇫🇮 Финляндия', { country: 'US', ip: '203.0.113.1', checkedAt: now, delay: 10 }],
    ['Другой узел', { country: 'FI', ip: '203.0.113.2', checkedAt: now, delay: 25 }],
    ['Берлин', { country: 'DE', ip: '203.0.113.3', checkedAt: now, delay: 15 }],
  ]);
  const ctx = { exits, vpnNodes: new Set(exits.keys()), profileId: 'active' };
  const rule = { action: 'vpn', vpnExit: { mode: 'country', country: 'FI' } };
  assert.deepEqual(evaluateRule(rule, ctx, null, now), {
    action: 'vpn', vpnNode: 'Другой узел', country: 'FI', ip: '203.0.113.2', checkedAt: now,
  });
  assert.equal(evaluateRule({ ...rule, vpnExit: { mode: 'country', country: 'DE' } }, ctx, null, now).vpnNode, 'Берлин');
  assert.equal(evaluateRule(rule, ctx, null, now + 60000).action, 'block');
  assert.equal(evaluateRule({ action: 'vpn', vpnExit: { mode: 'node', name: 'Берлин', profileId: 'other' } }, ctx, null, now).action, 'block');
  assert.equal(evaluateRule({ action: 'vpn', vpnExit: { mode: 'node', name: 'Берлин', profileId: 'active' } }, ctx, null, now).vpnNode, 'Берлин');
});

test('маркировка страны задаёт порядок проверки, и узлы без метки тоже проверяются', () => {
  const nodes = [{ name: 'A' }, { name: '🇫🇮 Вход' }, { name: 'B' }];
  assert.deepEqual(probeQueue(nodes, new Set(['FI']), new Map(), new Set(), now), ['🇫🇮 Вход', 'A', 'B']);
  const evidence = new Map([['B', { checkedAt: now - 30000, country: 'FI' }]]);
  assert.deepEqual(probeQueue(nodes, new Set(['FI']), evidence, new Set(['B']), now), ['B', '🇫🇮 Вход', 'A']);
});

test('текущее подключение раскрывает узел из резервной группы', () => {
  assert.equal(mainSelection({ VPN: { now: 'reserve' }, reserve: { now: 'node' }, node: {} }), 'node');
  assert.equal(mainSelection({ VPN: { now: 'reserve' }, reserve: { now: 'REJECT' } }), null);
  assert.equal(mainSelection({ VPN: { now: 'cyclic' }, cyclic: { now: 'VPN' } }), null);
});

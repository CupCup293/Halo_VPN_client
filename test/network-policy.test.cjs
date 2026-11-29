const test = require('node:test');
const assert = require('node:assert/strict');
const { evaluateRule, previewRule } = require('../electron/network-policy.cjs');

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

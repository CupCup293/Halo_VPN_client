const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const source = readFileSync(require.resolve('../electron/main.cjs'), 'utf8');

const selection = source.slice(source.indexOf('async function selectProfile('), source.indexOf('const profileUpdates ='));
const alerting = source.slice(source.indexOf('function checkSubscriptionAlerts('), source.indexOf('// halo://install-config'));
function fixture({ fail } = {}) {
  const effects = [];
  const data = { activeProfileId: 'old', profiles: [{ id: 'old', name: 'Plan' }, { id: 'new', name: 'Plan' }] };
  const notify = (title, body) => effects.push({ title, body });
  const apply = async (step) => {
    effects.push([step, data.activeProfileId]);
    if (fail === step && data.activeProfileId === 'new') throw new Error('core rejected this profile');
  };
  const store = { data, save() { effects.push(['save', data.activeProfileId]); } };
  const { select, checkAlerts } = new Function('store', 'apply', 'notify', 'effects', `
    let currentNode = 'original', connected = true;
    const MERGED = 'merged', scanSubscriptions = async () => {};
    const applyConfig = () => apply('config');
    const applySelectedNode = () => apply('node');
    const broadcast = () => effects.push(['announce', store.data.activeProfileId]);
    const notified = new Map();
    ${selection}
    ${alerting}
    return { select: selectProfile, checkAlerts: checkSubscriptionAlerts };
  `)(store, apply, notify, effects);
  return { data, effects, select, checkAlerts };
}
for (const step of ['config', 'node']) {
  test(`the previous profile remains active if the core rejects the new ${step}`, async () => {
    const { data, effects, select } = fixture({ fail: step });
    await assert.rejects(select('new'), /core rejected this profile/);
    assert.equal(data.activeProfileId, 'old');
    assert.ok(effects.some(([verb, id]) => verb === 'config' && id === 'old'));
    assert.equal(effects.some(([verb, id]) => (verb === 'save' || verb === 'announce') && id === 'new'), false);
  });
}
test('a successful switch persists the new profile after applying it', async () => {
  const { data, effects, select } = fixture();
  await select('new');
  assert.equal(data.activeProfileId, 'new');
  assert.deepEqual(effects, [['config', 'new'], ['node', 'new'], ['save', 'new'], ['announce', 'new']]);
});
test('low-quota alerts are distinct for same-named subscriptions and do not repeat on rename', () => {
  const { data, effects, checkAlerts } = fixture();
  for (const p of data.profiles) p.usage = { total: 100, upload: 50, download: 45 };
  checkAlerts();
  assert.equal(effects.length, 2);
  data.profiles[0].name = 'Renamed';
  checkAlerts();
  assert.equal(effects.length, 2);
});

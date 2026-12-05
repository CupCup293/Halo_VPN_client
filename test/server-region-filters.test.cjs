const test = require('node:test');
const assert = require('node:assert/strict');
const { serverRegionFilters } = require('../src/util.ts');

test('changing subscription to a new set of countries removes an unavailable filter', () => {
  const { active, visible } = serverRegionFilters([{ name: '🇯🇵 Tokyo' }, { name: '🇩🇪 Berlin' }], 'FI');
  assert.equal(active, 'all');
  assert.deepEqual(visible, [['JP', 1], ['DE', 1]]);
});

test('selected country stays visible even outside the six largest regions', () => {
  const names = ['DE', 'JP', 'US', 'FI', 'PL', 'RU'];
  const nodes = [...names.flatMap(name => [{ name }, { name }]), { name: 'KZ' }];
  const { active, visible } = serverRegionFilters(nodes, 'KZ');
  assert.equal(active, 'KZ');
  assert.equal(visible.length, 6);
  assert.deepEqual(visible.at(-1), ['KZ', 1]);
});

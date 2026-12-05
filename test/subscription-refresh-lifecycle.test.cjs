const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');

const source = readFileSync(path.join(__dirname, '../electron/main.cjs'), 'utf8');
const refresh = source.slice(source.indexOf('async function updateProfile('), source.indexOf('async function autoUpdateProfiles('));

function fixture() {
  const data = { profiles: [{ id: 'a', url: 'https://example.test/sub', proxies: ['old'] }], activeProfileId: 'a' };
  const requests = [];
  const effects = [];
  const subFetch = () => new Promise((resolve, reject) => requests.push({ resolve, reject }));
  const update = new Function('store', 'subFetch', 'uniqueNames', 'applyConfig', 'broadcast', 'MERGED',
    'const profileUpdates = new Map();\n' + refresh + '\nreturn updateProfile;')(
    { data, save: () => effects.push('save') }, subFetch, (x) => x,
    async () => effects.push('apply'), () => effects.push('broadcast'), 'merged');
  return { data, requests, effects, update };
}

test('simultaneous refreshes of the same URL share one fetch and one configuration apply', async () => {
  const { requests, effects, update } = fixture();
  const first = update('a');
  const second = update('a');
  assert.equal(requests.length, 1);
  requests[0].resolve({ proxies: ['new'] });
  await Promise.all([first, second]);
  assert.deepEqual(effects, ['save', 'apply', 'broadcast']);
});

test('a refresh updates the live copy after a concurrent settings transaction replaces the profile objects', async () => {
  const { data, requests, update } = fixture();
  const pending = update('a');
  data.profiles = structuredClone(data.profiles);
  data.profiles[0].name = 'Renamed during refresh';
  requests[0].resolve({ proxies: ['new'] });
  await pending;
  assert.deepEqual(data.profiles[0].proxies, ['new']);
  assert.equal(data.profiles[0].name, 'Renamed during refresh');
});

test('a removed profile is not written or announced when its pending request completes', async () => {
  const { data, requests, effects, update } = fixture();
  const pending = update('a');
  data.profiles = [];
  data.activeProfileId = null;
  requests[0].resolve({ proxies: ['new'] });
  await pending;
  assert.deepEqual(effects, []);
});

test('a failed shared refresh can be retried', async () => {
  const { requests, update } = fixture();
  const first = update('a');
  requests[0].reject(new Error('retry later'));
  await assert.rejects(first, /retry later/);
  const retry = update('a');
  requests[1].resolve({ proxies: ['new'] });
  await retry;
});

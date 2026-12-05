const { test } = require('node:test');
const assert = require('node:assert/strict');
const { geoFetch } = require('../electron/geo-fetch.cjs');

const raw = 'https://raw.githubusercontent.com/repo/sets/revision/geosite.dat';
const mirror = 'https://ghfast.top/' + raw;
const refuses = () => { throw new Error('net::ERR_PROXY_CONNECTION_FAILED'); };
function stubSessions({ system = refuses, direct = async () => new Response('verified later'), vpn = refuses } = {}) {
  const behavior = { system, direct, vpn };
  const calls = [];
  const session = (name) => {
    const kind = name.split('-').at(-1);
    return {
      async setProxy(config) { calls.push(['configure', kind, config]); },
      async fetch(url, options) { calls.push(['fetch', kind, url, options]); return behavior[kind](url, options); },
    };
  };
  return { session, calls };
}

test('disconnected bootstrap retries parallel database downloads without the broken proxy', async () => {
  const { session, calls } = stubSessions();
  const options = { cache: 'no-store', signal: new AbortController().signal };
  const fetch = await geoFetch(session, () => null);
  const result = await Promise.all([fetch(raw, options), fetch(mirror, options)]);
  assert.equal(await result[0].text(), 'verified later');
  assert.equal(await result[1].text(), 'verified later');
  assert.deepEqual(calls.filter((call) => call[1] === 'direct'), [
    ['configure', 'direct', { mode: 'direct' }],
    ['fetch', 'direct', raw, options],
    ['fetch', 'direct', mirror, options],
  ]);
});

test('healthy system proxy stays in use', async () => {
  const { session, calls } = stubSessions({ system: async () => new Response('via system') });
  const fetch = await geoFetch(session, () => null);
  assert.equal(await (await fetch(raw)).text(), 'via system');
  assert.deepEqual(calls.map((call) => call[1]), ['system', 'system']);
});

test('HTTP and proxy authentication failures do not bypass configured policy', async () => {
  const first = stubSessions({ system: async () => new Response(null, { status: 403 }) });
  assert.equal((await (await geoFetch(first.session, () => null))(raw)).status, 403);
  assert.ok(first.calls.every((call) => call[1] === 'system'));
  const second = stubSessions({ system: () => { throw new Error('net::ERR_PROXY_AUTH_REQUESTED'); } });
  await assert.rejects((await geoFetch(second.session, () => null))(raw), /ERR_PROXY_AUTH_REQUESTED/);
  assert.ok(second.calls.every((call) => call[1] === 'system'));
});

test('active Halo proxy never falls back to direct, even for the same error', async () => {
  const { session, calls } = stubSessions();
  const fetch = await geoFetch(session, () => 7890);
  await assert.rejects(fetch(raw), /ERR_PROXY_CONNECTION_FAILED/);
  assert.deepEqual(calls[0], ['configure', 'vpn', { mode: 'fixed_servers', proxyRules: '127.0.0.1:7890' }]);
  assert.ok(calls.every((call) => call[1] === 'vpn'));
});

test('neither abort nor a newly connected VPN allows a direct retry', async () => {
  for (const scenario of ['abort', 'connected']) {
    const controller = new AbortController();
    let port = null;
    const invalidate = scenario === 'abort' ? () => controller.abort() : () => { port = 7890; };
    const { session, calls } = stubSessions({ system: async () => { invalidate(); refuses(); } });
    const fetch = await geoFetch(session, () => port);
    await assert.rejects(fetch(raw, { signal: controller.signal }), /ERR_PROXY_CONNECTION_FAILED/);
    assert.ok(calls.every((call) => call[1] === 'system'));
  }
});

test('if direct also fails the user sees errors for both routes', async () => {
  const { session } = stubSessions({ direct: async () => { throw new Error('net::ERR_NAME_NOT_RESOLVED'); } });
  const fetch = await geoFetch(session, () => null);
  await assert.rejects(fetch(raw), /ERR_PROXY_CONNECTION_FAILED.*ERR_NAME_NOT_RESOLVED/);
});

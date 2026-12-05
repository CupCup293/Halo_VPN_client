const test = require('node:test');
const assert = require('node:assert/strict');
const { createUpdateFetch } = require('../electron/update-fetch.cjs');

function fixture() {
  let port = null;
  const events = [];
  const prepare = createUpdateFetch((part) => ({
    async setProxy(config) { events.push([part, 'set', config]); },
    async closeAllConnections() { events.push([part, 'close']); },
    async fetch(url) { events.push([part, 'fetch', url]); return part; },
  }), () => port);
  return { prepare, events, setPort(value) { port = value; } };
}

test('update lookups use separate OS and VPN sessions, flushing stale pools on route switches', async () => {
  const { prepare, events, setPort } = fixture();
  const os = await prepare();
  assert.equal(await os('release'), 'halo-app-update-system');
  setPort(7890);
  await assert.rejects(os('old request'), { code: 'ERR_HALO_UPDATE_ROUTE_CHANGED' });
  const vpn = await prepare();
  assert.equal(await vpn('release'), 'halo-app-update-vpn');
  setPort(null);
  const restored = await prepare();
  assert.equal(await restored('release'), 'halo-app-update-system');
  assert.deepEqual(events.filter(([, action]) => action === 'close').map(([part]) => part),
    ['halo-app-update-system', 'halo-app-update-vpn', 'halo-app-update-system']);
});

test('Port changes flush the VPN session and invalidate a cached fetch function', async () => {
  const { prepare, events, setPort } = fixture();
  setPort(7890);
  const old = await prepare();
  setPort(7891);
  const current = await prepare();
  await assert.rejects(old('release'), { code: 'ERR_HALO_UPDATE_ROUTE_CHANGED' });
  assert.equal(await current('release'), 'halo-app-update-vpn');
  assert.deepEqual(events.filter(([, action]) => action === 'set').map(([, , cfg]) => cfg.proxyRules),
    ['127.0.0.1:7890', '127.0.0.1:7891']);
});

test('An update never retries direct after a denied fetch on VPN', async () => {
  const seen = [];
  const prepare = createUpdateFetch((part) => {
    seen.push(part);
    return { async setProxy() {}, async closeAllConnections() {},
      async fetch() { return new Response('', { status: 403 }); } };
  }, () => 7890);
  const send = await prepare();
  assert.equal((await send('release')).status, 403);
  assert.deepEqual(seen, ['halo-app-update-vpn']);
});

test('updater copy report includes stage and status but not URLs or local paths', () => {
  const { updateDiagnosticReport } = require('../src/geo-diagnostics.ts');
  const report = updateDiagnosticReport({ phase: 'download', code: 'HTTP_403', httpStatus: 403,
    url: 'https://example.test/private', file: 'C:\\Users\\private' }, '2.0.1');
  assert.match(report, /Скачивание установщика/);
  assert.match(report, /HTTP_403/);
  assert.match(report, /HTTP: 403/);
  assert.doesNotMatch(report, /private|example\.test/);
});

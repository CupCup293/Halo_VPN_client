const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const { latestManifest, manifestRequestError, manifestRetryMessage, MANIFEST } = require('../electron/geo-update.cjs');

test('ordinary 403 is identified as denied, not assumed to be rate limiting', async () => {
  const fetch = async () => new Response('', { status: 403 });
  await assert.rejects(latestManifest(fetch), (error) => /HTTP 403/.test(error.message) && error.retryAt === undefined);
});

test('manifest rate limits honor both GitHub reset and Retry-After', () => {
  const now = 1_700_000_000_000;
  const reset = manifestRequestError(new Response('', { status: 403, headers: {
    'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String((now + 300_000) / 1000), 'Retry-After': '120',
  } }), now);
  assert.equal(reset.retryAt, now + 300_000);
  const retry = manifestRequestError(new Response('', { status: 429, headers: {
    'Retry-After': new Date(now + 90_000).toUTCString(),
  } }), now);
  assert.equal(retry.retryAt, now + 90_000);
});

test('cooldown preserves the verified existing pair and suppresses repeated manifest requests', async () => {
  const source = fs.readFileSync(path.join(__dirname, '../electron/main.cjs'), 'utf8');
  const [, refresh] = /\n(function refreshGeo\([\s\S]*?)\nlet geoAttemptAt/.exec(source);
  const current = { dir: 'existing', version: MANIFEST.version, manifest: MANIFEST };
  let attempts = 0;
  const context = {
    Date, Number, Error, geoRun: null, geoRetryAt: 0, geoState: {}, geoCheckedAt: 0, installedGeo: current,
    broadcast() {}, geoRoot: () => 'root', selectGeo: async () => current, core: { geoDir: current.dir },
    geoNetworkFetch: async () => async () => {
      attempts++;
      return new Response('', { status: 429, headers: { 'Retry-After': '120' } });
    }, latestManifest, manifestRetryMessage, MANIFEST,
    updateGeo: async () => assert.fail('must not replace verified files'),
  };
  const run = vm.runInNewContext(`${refresh}\nrefreshGeo`, context);
  await assert.rejects(run(), /Установленные геобазы сохранены/);
  await assert.rejects(run(), /Повторите после/);
  assert.equal(attempts, 1);
  assert.equal(context.installedGeo, current);
  assert.equal(context.core.geoDir, current.dir);
});

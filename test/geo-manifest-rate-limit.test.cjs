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

test('an error at checksum stage carries only safe manifest diagnostic fields', async () => {
  const fetch = async (url) => {
    if (new URL(url).hostname === 'api.github.com') return Response.json({ sha: 'b'.repeat(40) });
    return new Response('body must not be copied: secret=private', { status: 403 });
  };
  await assert.rejects(latestManifest(fetch), (error) => {
    const d = error.geoDiagnostic;
    return d.host === 'raw.githubusercontent.com' && /^(geoip|geosite)$/.test(d.stage) &&
      d.status === 403 && d.reason === 'denied' && !JSON.stringify(d).includes('secret=');
  });
});

test('diagnostic formatter renders stage, host and HTTP without echoing arbitrary fields', () => {
  const { geoDiagnosticReport } = require('../src/geo-diagnostics.ts');
  const report = geoDiagnosticReport({
    stage: 'revision', host: 'api.github.com', checkedAt: 1_700_000_000_000, reason: 'rate-limit',
    status: 403, remaining: 0, retryAt: 1_700_000_120_000,
    code: 'secret: should never be copied', unknown: 'https://private.example/subscription?id=secret',
  }, '2.0.1', 'a'.repeat(40));
  assert.match(report, /Получение версии геобаз/);
  assert.match(report, /api.github.com/);
  assert.match(report, /HTTP: 403/);
  assert.match(report, /Остаток запросов GitHub: 0/);
  assert.match(report, /Следующая попытка после:/);
  assert.doesNotMatch(report, /secret|private\.example/);
});

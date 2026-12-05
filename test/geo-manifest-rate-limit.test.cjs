const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const { latestManifest, manifestRequestError, manifestRetryMessage, MANIFEST } = require('../electron/geo-update.cjs');

const repo = 'runetfreedom/russia-v2ray-rules-dat';
const refUrl = `https://github.com/${repo}.git/info/refs?service=git-upload-pack`;
const pkt = (line) => (Buffer.byteLength(line) + 4).toString(16).padStart(4, '0') + line;
const advertisement = (...lines) => new Response(pkt('# service=git-upload-pack\n') + '0000' +
  lines.map(pkt).join('') + '0000', { headers: { 'content-type': 'application/x-git-upload-pack-advertisement' } });

test('geo checks use Git discovery, not REST, and pin both checksum files to the same revision', async () => {
  const version = 'a'.repeat(40);
  const hash = '1'.repeat(64);
  const calls = [];
  const result = await latestManifest(async (url, options) => {
    calls.push(url);
    assert.equal(options.redirect, 'error');
    if (url === refUrl) return advertisement(`${'b'.repeat(40)} refs/heads/release-extra\n`,
      `${version} refs/heads/release\n`);
    if (new URL(url).hostname === 'api.github.com') return new Response(null, { status: 403, headers: { 'x-ratelimit-remaining': '0' } });
    return new Response(hash + '  file.dat\n');
  });
  assert.deepEqual(result, { version, sha256: { geoip: hash, geosite: hash } });
  assert.deepEqual(calls, [refUrl, ...['geoip', 'geosite'].map((name) =>
    `https://raw.githubusercontent.com/${repo}/${version}/${name}.dat.sha256sum`)]);
});

test('an unchanged Git release ref does not fetch checksum files again', async () => {
  let calls = 0;
  const current = { version: 'a'.repeat(40), sha256: { geoip: 'b'.repeat(64), geosite: 'c'.repeat(64) } };
  const manifest = await latestManifest(async (url) => {
    calls++;
    assert.equal(url, refUrl);
    return advertisement(`${current.version} refs/heads/release\n`);
  }, current);
  assert.equal(manifest, current);
  assert.equal(calls, 1);
});

test('missing or duplicate exact refs are rejected before fetching files', async () => {
  const line = `${'b'.repeat(40)} refs/heads/release\n`;
  for (const lines of [[], [line, line]]) {
    await assert.rejects(latestManifest(async (url) => {
      assert.equal(url, refUrl);
      return advertisement(...lines);
    }), (error) => error.geoDiagnostic.stage === 'revision' && error.geoDiagnostic.reason === 'invalid');
  }
});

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
    if (url === refUrl) return advertisement(`${'b'.repeat(40)} refs/heads/release\n`);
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

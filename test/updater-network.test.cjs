const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { Updater } = require('../electron/updater.cjs');

const api = 'https://api.github.com/repos/example/halo/releases/latest';
const releasePage = 'https://github.com/example/halo/releases/tag/v2.0.1';
const assetPath = 'https://github.com/example/halo/releases/download/v2.0.1/';
const releases = {
  tag_name: 'v2.0.1',
  html_url: releasePage,
  assets: ['', '-Offline'].flatMap((suffix) => {
    const name = 'Halo-Setup-2.0.1' + suffix + '.exe';
    return [name, name + '.sha256'].map((file) => ({ name: file, browser_download_url: assetPath + file }));
  }),
};
const updaterFor = ({ currentVersion = '2.0.0', downloadDir = os.tmpdir(), canInstall = true, offline = false, fetch }) =>
  new Updater({ currentVersion, repo: 'example/halo', downloadDir, canInstall, offline, getFetch: async () => fetch });

test('stable 2.0.1 matches both Windows editions; only older builds may update; Linux uses the page', async () => {
  for (const currentVersion of ['1.7.0', '2.0.0', '2.0.1']) {
    for (const offline of [false, true]) {
      const u = updaterFor({ currentVersion, offline, fetch: async (url) => {
        assert.equal(url, api);
        return Response.json(releases);
      } });
      const state = await u.check();
      assert.equal(state.status, currentVersion === '2.0.1' ? 'latest' : 'available');
      if (state.status === 'available') {
        assert.equal(state.canInstall, true);
        assert.equal(u.release.installer.name, 'Halo-Setup-2.0.1' + (offline ? '-Offline' : '') + '.exe');
      } else {
        await assert.rejects(u.download(), /Нет доступного обновления/);
      }
    }
  }
  const linux = updaterFor({ canInstall: false, fetch: async () => Response.json(releases) });
  const state = await linux.check();
  assert.equal(state.page, releasePage);
  assert.equal(state.canInstall, false);
});

test('404 is a failed check; HTTP denials and rate limits are distinct with no route retry', async () => {
  const cases = [
    [404, {}, 'HTTP_404'],
    [403, {}, 'HTTP_403'],
    [403, { 'x-ratelimit-remaining': '0' }, 'HTTP_RATE_LIMIT'],
    [429, {}, 'HTTP_RATE_LIMIT'],
    [407, {}, 'HTTP_407'],
    [451, {}, 'HTTP_451'],
  ];
  for (const [status, headers, code] of cases) {
    const urls = [];
    const u = updaterFor({ fetch: async (url) => {
      urls.push(url);
      return new Response('credentials=should-not-leak', { status, headers });
    } });
    await assert.rejects(u.check(), new RegExp('HTTP ' + status));
    assert.equal(u.state.status, 'error');
    assert.deepEqual(u.state.diagnostic, { phase: 'check', code, httpStatus: status });
    assert.equal(u.state.error.includes('should-not-leak'), false);
    assert.deepEqual(urls, [api]);
  }
});

test('a failed recheck invalidates old release actions and never exposes raw network URLs', async () => {
  let failed = false;
  const u = updaterFor({ fetch: async () => {
    if (failed) throw new Error('net::ERR_PROXY_CONNECTION_FAILED https://host.example/asset?token=SHOULD_NOT_LEAK');
    return Response.json(releases);
  } });
  assert.equal((await u.check()).status, 'available');
  failed = true;
  await assert.rejects(u.check(), /ERR_PROXY_CONNECTION_FAILED/);
  assert.equal(u.state.latest, undefined);
  assert.equal(u.state.canInstall, false);
  assert.deepEqual(u.state.diagnostic, { phase: 'check', code: 'ERR_PROXY_CONNECTION_FAILED' });
  assert.equal(u.state.error.includes('SHOULD_NOT_LEAK'), false);
  await assert.rejects(u.download(), /Нет доступного обновления/);
  const malformed = updaterFor({ fetch: async () => Response.json({ tag_name: 'v2.0.1-not-a-stable-release' }) });
  await assert.rejects(malformed.check(), /стабильном релизе/);
  assert.deepEqual(malformed.state.diagnostic, { phase: 'check', code: 'INVALID_RELEASE' });
});

test('download reports the checksum stage for a denied sidecar without attempting the installer', async () => {
  const urls = [];
  const u = updaterFor({ fetch: async (url) => {
    urls.push(url);
    return url === api ? Response.json(releases) : new Response(null, { status: 403 });
  } });
  await u.check();
  await assert.rejects(u.download(), /контрольная сумма.*HTTP 403/);
  assert.deepEqual(u.state.diagnostic, { phase: 'checksum', code: 'HTTP_403', httpStatus: 403 });
  assert.deepEqual(urls, [api, assetPath + 'Halo-Setup-2.0.1.exe.sha256']);
});

test('installer timeout aborts a stalled body and discards the partial file', { timeout: 5000 }, async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'halo-update-timeout-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const deadline = new AbortController();
  const original = AbortSignal.timeout;
  t.mock.method(AbortSignal, 'timeout', (ms) => ms > 15000 ? deadline.signal : original(ms));
  const sha = crypto.createHash('sha256').update('entire body').digest('hex');
  let bodyCancelled = false;
  let streamController;
  const body = new ReadableStream({
    start(controller) {
      streamController = controller;
      controller.enqueue(Buffer.from('partial body'));
    },
    cancel() { bodyCancelled = true; },
  });
  t.after(() => {
    try { streamController.close(); } catch { /* stream is already closed */ }
  });
  const u = updaterFor({ downloadDir: dir, fetch: async (url, opts) => {
    if (url === api) return Response.json(releases);
    if (url.endsWith('.sha256')) return new Response(sha);
    assert.equal(opts.signal, deadline.signal);
    // Return a stream that does not automatically abort when the request signal changes.
    setTimeout(() => deadline.abort(new DOMException('expired', 'TimeoutError')), 25);
    return new Response(body);
  } });
  await u.check();
  let guard;
  try {
    await assert.rejects(Promise.race([u.download(), new Promise((_, reject) => {
      guard = setTimeout(() => reject(new Error('installer was not cancelled')), 400);
    })]), /Время ожидания истекло/);
  } finally {
    clearTimeout(guard);
  }
  assert.deepEqual(u.state.diagnostic, { phase: 'download', code: 'TIMEOUT' });
  assert.equal(bodyCancelled, true);
  assert.deepEqual(await fs.readdir(dir), []);
});

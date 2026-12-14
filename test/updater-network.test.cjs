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
    [403, { 'x-ratelimit-remaining': '0', 'retry-after': '120' }, 'HTTP_RATE_LIMIT'],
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

const latestPage = 'https://github.com/example/halo/releases/latest';
const quota = () => new Response(null, { status: 403, headers: {
  'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(Math.ceil(Date.now() / 1000) + 100),
} });
const webResponse = (url, options) => {
  const response = new Response(null, options);
  Object.defineProperty(response, 'url', { value: url });
  return response;
};

test('an exhausted REST quota resolves the stable public release on the same configured fetch for both editions', async () => {
  for (const offline of [false, true]) {
    const requests = [];
    const name = 'Halo-Setup-2.0.1' + (offline ? '-Offline' : '') + '.exe';
    const u = updaterFor({ offline, fetch: async (url, options) => {
      requests.push([url, options.method, options.signal]);
      if (url === api) return quota();
      if (url === latestPage) return webResponse(releasePage);
      assert.ok([assetPath + name, assetPath + name + '.sha256'].includes(url));
      return webResponse('https://release-assets.githubusercontent.com/file');
    } });
    assert.equal((await u.check()).canInstall, true);
    assert.equal(u.release.installer.name, name);
    assert.equal(u.release.checksumUrl, assetPath + name + '.sha256');
    assert.ok(requests.slice(1).every(([, method, signal]) => method === 'HEAD' && signal === requests[0][2]));
    await u.check();
    assert.equal(requests.filter(([url]) => url === api).length, 1);
  }
});

test('public discovery does not accept a foreign repo or prerelease URL', async () => {
  for (const page of [releasePage.replace('/example/', '/other/'), releasePage + '-beta.1', releasePage + '?query=x']) {
    const u = updaterFor({ fetch: async (url) => {
      if (url === api) return quota();
      assert.equal(url, latestPage);
      return webResponse(page);
    } });
    await assert.rejects(u.check(), /стабильного релиза/);
    assert.equal(u.state.diagnostic.code, 'INVALID_RELEASE');
  }
});

test('a missing checksum leaves only the public release page, never auto-install', async () => {
  const u = updaterFor({ fetch: async (url) => url === api ? quota()
    : url === latestPage ? webResponse(releasePage) : webResponse(url, { status: url.endsWith('.sha256') ? 404 : 200 }) });
  const status = await u.check();
  assert.equal(status.status, 'available');
  assert.equal(status.page, releasePage);
  assert.equal(status.canInstall, false);
  await assert.rejects(u.download(), /контрольной суммы/);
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

test('public release fallback still verifies installer content before reporting it ready', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'halo-public-release-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const bytes = Buffer.from('mock installer bytes only');
  const checksum = crypto.createHash('sha256').update(bytes).digest('hex');
  let mismatched = true;
  const u = updaterFor({ downloadDir: dir, fetch: async (url, { method } = {}) => {
    if (url === api) return quota();
    if (url === latestPage) return webResponse(releasePage);
    if (method === 'HEAD') return webResponse(url);
    return new Response(url.endsWith('.sha256') ? checksum : mismatched ? 'different bytes' : bytes);
  } });
  assert.equal((await u.check()).canInstall, true);
  await assert.rejects(u.download(), /контрольная сумма не совпала/);
  assert.deepEqual(await fs.readdir(dir), []);
  mismatched = false;
  assert.equal((await u.download()).status, 'ready');
  assert.deepEqual(await fs.readFile(path.join(dir, 'Halo-Setup-2.0.1.exe')), bytes);
});

test('scheduled metadata checks reuse an unchanged verified download and discover a newer release', async () => {
  let payload = releases;
  let checks = 0;
  const u = updaterFor({ fetch: async () => { checks++; return Response.json(payload); } });
  await u.check();
  u.set({ status: 'ready' });
  await u.check();
  assert.equal(checks, 1);
  await u.check({ refreshReady: true });
  assert.equal(checks, 2);
  assert.equal(u.state.status, 'ready');
  payload = JSON.parse(JSON.stringify(releases).replaceAll('2.0.1', '2.0.2'));
  await u.check({ refreshReady: true });
  assert.equal(u.state.status, 'available');
  assert.equal(u.state.latest, '2.0.2');
});

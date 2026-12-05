const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { updateGeo, selectGeo } = require('../electron/geo-update.cjs');
const { REQUIRED } = require('../electron/geodata.cjs');

function database(codes) {
  return Buffer.concat(codes.map((code) => {
    const bytes = Buffer.from(code);
    return Buffer.concat([Buffer.from([10, bytes.length + 2, 10, bytes.length]), bytes]);
  }));
}

test('geodata fetch reserves time for the built-in fallback when two earlier sources time out', { timeout: 6000 }, async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'halo-geo-budget-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const previousMirror = process.env.HALO_GEO_MIRROR_URL;
  process.env.HALO_GEO_MIRROR_URL = 'https://mirror.example/data';
  t.after(() => {
    if (previousMirror === undefined) delete process.env.HALO_GEO_MIRROR_URL;
    else process.env.HALO_GEO_MIRROR_URL = previousMirror;
  });

  // Scale down the clock; keep the global timer referenced for fetches that only wait for abort.
  const originalTimeout = AbortSignal.timeout;
  const timers = [];
  AbortSignal.timeout = (ms) => {
    const controller = new AbortController();
    timers.push(setTimeout(() => controller.abort(new DOMException('timed out', 'TimeoutError')), ms / 75));
    return controller.signal;
  };
  t.after(() => {
    AbortSignal.timeout = originalTimeout;
    timers.forEach(clearTimeout);
  });

  const files = Object.fromEntries(Object.entries(REQUIRED).map(([kind, codes]) => [kind, database(codes)]));
  const manifest = {
    version: '1'.repeat(40),
    sha256: Object.fromEntries(Object.entries(files).map(([kind, buf]) => [kind, createHash('sha256').update(buf).digest('hex')])),
  };
  const hosts = { geoip: [], geosite: [] };
  const fetch = async (url, { signal }) => {
    const kind = url.endsWith('/geoip.dat') ? 'geoip' : 'geosite';
    const host = new URL(url).hostname;
    hosts[kind].push(host);
    if (host === 'ghfast.top') return new Response(files[kind]);
    signal.throwIfAborted();
    return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
  };

  const result = await updateGeo(dir, fetch, { manifest });
  const expected = ['raw.githubusercontent.com', 'mirror.example', 'ghfast.top'];
  assert.deepEqual(hosts, { geoip: expected, geosite: expected });
  assert.equal(result.version, manifest.version);
  assert.equal((await selectGeo(dir)).version, manifest.version);
});

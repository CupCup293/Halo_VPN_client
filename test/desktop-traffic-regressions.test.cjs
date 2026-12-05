const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { sampleTraffic, trafficTotals, localDay } = require('../electron/traffic-usage.cjs');
const { Store } = require('../electron/store.cjs');
const now = Date.now();
const day = localDay(now);
const row = (upload, process = 'test.exe') => ({ id: 'a', upload, download: 0, process });

test('damaged statistics do not crash the history or discard valid days', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'halo-statistics-test-'));
  try {
    const store = new Store(dir);
    const valid = { process: 'test.exe', route: 'VPN', up: 5, down: 10 };
    store.data.trafficUsage = { [day]: [null, valid, { ...valid, up: 'seven' }], '2020-01-01': null };
    store.save();
    const loaded = new Store(dir);
    assert.deepEqual(trafficTotals(loaded.data.trafficUsage, '1900-01-01', day), [valid]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a brief invalid counter does not cause all prior traffic to be counted twice', () => {
  const first = sampleTraffic({}, new Map(), [row(100)], now);
  const bad = sampleTraffic(first.days, first.baseline, [row(null)], now);
  const last = sampleTraffic(bad.days, bad.baseline, [row(120)], now);
  assert.equal(trafficTotals(last.days, day, day)[0].up, 120);
});

test('traffic before late process identification is counted once it can be attributed', () => {
  const first = sampleTraffic({}, new Map(), [row(100, null)], now);
  const last = sampleTraffic(first.days, first.baseline, [row(120)], now);
  assert.equal(trafficTotals(last.days, day, day)[0].up, 120);
});

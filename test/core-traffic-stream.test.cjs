const test = require('node:test');
const assert = require('node:assert/strict');
const { Core } = require('../electron/core.cjs');

async function samples(t, response) {
  t.mock.method(globalThis, 'fetch', async () => response);
  const core = new Core({ workDir: '.' });
  const seen = [];
  core.on('traffic', (sample) => seen.push(sample));
  await core.startTraffic();
  return seen;
}

test('a failed traffic response is not displayed even if its body resembles a sample', async (t) => {
  assert.deepEqual(await samples(t, new Response('{"up":123,"down":456}\n', { status: 503 })), []);
});

test('control messages and invalid counters do not contaminate the traffic graph', async (t) => {
  const stream = new ReadableStream({
    start(controller) {
      const bytes = new TextEncoder();
      controller.enqueue(bytes.encode('{"message":"starting"}\nnull\n{"up":-3,"down":1}\n{"up":0,'));
      controller.enqueue(bytes.encode('"down":12}\n{"up":1e400,"down":0}\n{"up":"12","down":3}\n{"up":6,"down":0}\n'));
      controller.close();
    },
  });
  assert.deepEqual(await samples(t, new Response(stream)), [{ up: 0, down: 12 }, { up: 6, down: 0 }]);
});

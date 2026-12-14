const test = require('node:test');
const assert = require('node:assert/strict');
const { createAppUpdates, takeUpdateReconnect } = require('../electron/app-updates.cjs');

function setup() {
  const events = [];
  const ctx = { session: null, enabled: true, accept: true };
  const updater = {
    canInstall: true,
    state: { status: 'idle', latest: '2.1.5', canInstall: true },
    async check() {
      events.push('check');
      if (this.state.status !== 'ready') this.state.status = 'available';
    },
    async download() {
      events.push('download');
      this.state.status = 'ready';
      ctx.afterDownload?.();
    },
  };
  const auto = createAppUpdates({
    updater,
    enabled: () => ctx.enabled,
    session: () => ctx.session,
    confirm: async () => { events.push('confirm'); return ctx.accept; },
    prepare: async () => { events.push('prepare'); ctx.afterPrepare?.(); },
    commit: async (allowed) => {
      ctx.beforeCommit?.();
      if (!allowed()) return 'retry';
      events.push('install');
    },
  });
  return { ctx, updater, events, auto };
}

test('disconnected automatic update coalesces checks and prepares recovery first', async () => {
  const { auto, events } = setup();
  await Promise.all([auto.check(), auto.check()]);
  assert.deepEqual(events, ['check', 'download', 'prepare', 'install']);
});

test('defer until user disconnects without repeating the dialog', async () => {
  const { auto, ctx, events } = setup();
  ctx.session = 4;
  ctx.accept = false;
  await auto.check();
  await auto.check();
  assert.deepEqual(events, ['check', 'download', 'confirm', 'check']);
  ctx.session = null;
  await auto.onDisconnect();
  assert.deepEqual(events.slice(-2), ['prepare', 'install']);
});

test('a session starting during recovery or queueing must be approved', async () => {
  for (const stage of ['afterPrepare', 'beforeCommit']) {
    const { ctx, auto, events } = setup();
    ctx[stage] = () => { ctx.session = 3; };
    await auto.check();
    assert.deepEqual(events, ['check', 'download', 'prepare', 'confirm', 'install']);
  }
});

test('turning automation off stops a pending installation', async () => {
  for (const stage of ['afterDownload', 'afterPrepare', 'beforeCommit']) {
    const { ctx, auto, events } = setup();
    ctx[stage] = () => { ctx.enabled = false; };
    await auto.check();
    await auto.onDisconnect();
    assert.ok(!events.includes('install'));
  }
});

test('unsupported platforms only check and failed checksums never start recovery', async () => {
  const { updater, auto, events } = setup();
  updater.canInstall = false;
  await auto.check();
  assert.deepEqual(events, ['check']);
  updater.canInstall = true;
  updater.download = async () => { throw new Error('checksum'); };
  await assert.rejects(auto.check(), /checksum/);
  assert.deepEqual(events, ['check', 'check']);
});

test('reconnect marker is single-use, version-bound and time-limited', () => {
  for (const [version, at, ok] of [['2.1.5', 100, true], ['2.1.4', 100, false], ['2.1.5', -1900000, false]]) {
    const store = { data: { updateReconnect: { version, at } }, save() {} };
    assert.equal(takeUpdateReconnect(store, '2.1.5', 200), ok);
    assert.equal(takeUpdateReconnect(store, '2.1.5', 200), false);
  }
});

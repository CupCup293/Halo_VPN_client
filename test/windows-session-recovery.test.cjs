const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Core } = require('../electron/core.cjs');
const { createWindowsProxy } = require('../electron/windows-proxy.cjs');
const { windowsTokenIsElevated } = require('../electron/windows-admin.cjs');

const corporate = {
  ProxyServer: ['REG_SZ', 'corporate.invalid:8080'],
  ProxyOverride: ['REG_SZ', '<local>'],
  ProxyEnable: ['REG_DWORD', '1'],
};

function systemRegistry(initial) {
  const data = structuredClone(initial);
  const run = async (_program, args) => {
    const [operation, , , name, , type, , value] = args;
    if (operation === 'query') return Object.entries(data).map(([key, [kind, entry]]) =>
      '    ' + key + '    ' + kind + '    ' + (kind === 'REG_DWORD' ? '0x' + Number(entry).toString(16) : entry)
    ).join('\r\n');
    if (operation === 'add') data[name] = [type, value];
    else if (operation === 'delete') delete data[name];
    else assert.fail('unexpected registry command');
  };
  return { data, run };
}

function journal() {
  let data = null;
  return {
    async save(lease) { data = lease ? JSON.stringify(lease) : null; },
    async load() { return JSON.parse(data || 'null'); },
  };
}

test('fresh Halo process restores an abandoned Windows proxy lease', async () => {
  const registry = systemRegistry(corporate);
  const storage = journal();
  await createWindowsProxy(registry.run, 'test', 'localhost', storage)(true, 7890);
  assert.deepEqual(registry.data.ProxyServer, ['REG_SZ', '127.0.0.1:7890']);
  await createWindowsProxy(registry.run, 'test', 'localhost', storage)(false);
  assert.deepEqual(registry.data, corporate);
  assert.equal(await storage.load(), null);
});

test('a proxy changed by another program is not overwritten during startup recovery', async () => {
  const registry = systemRegistry(corporate);
  const storage = journal();
  await createWindowsProxy(registry.run, 'test', 'localhost', storage)(true, 7890);
  registry.data.ProxyServer = ['REG_SZ', 'other.invalid:8081'];
  const external = structuredClone(registry.data);
  await createWindowsProxy(registry.run, 'test', 'localhost', storage)(false);
  assert.deepEqual(registry.data, external);
  assert.equal(await storage.load(), null);
});

test('recovery handles a forced exit on either side of a pending registry write', async () => {
  for (const writeSucceeded of [false, true]) {
    const registry = systemRegistry(corporate);
    const storage = journal();
    let reached;
    const atWrite = new Promise((resolve) => { reached = resolve; });
    const crashDuringWrite = async (program, args) => {
      if (args[0] !== 'add') return registry.run(program, args);
      if (writeSucceeded) await registry.run(program, args);
      reached();
      await new Promise(() => {});
    };
    void createWindowsProxy(crashDuringWrite, 'test', 'localhost', storage)(true, 7890);
    await atWrite;
    assert.equal((await storage.load()).pending.name, 'ProxyServer');
    await createWindowsProxy(registry.run, 'test', 'localhost', storage)(false);
    assert.deepEqual(registry.data, corporate);
    assert.equal(await storage.load(), null);
  }
});

test('TUN checks the effective Windows token, not the unrelated SMB Server service', async () => {
  const run = async (command, args, timeout) => {
    assert.equal(command, 'powershell.exe');
    assert.ok(args.includes('-NonInteractive'));
    assert.match(args.at(-1), /WindowsIdentity.*WindowsPrincipal.*IsInRole.*Administrator/);
    assert.equal(timeout, 5000);
    return '1\r\n';
  };
  assert.equal(await windowsTokenIsElevated(run), true);
  assert.equal(await windowsTokenIsElevated(async () => '0'), false);
  assert.equal(await windowsTokenIsElevated(async () => { throw new Error('blocked'); }), false);
});

function fakeRemote(service) {
  const core = new Core({ binPath: 'unused', workDir: 'unused', service });
  const remote = { since: 0, pollEpoch: 0, stopPromise: null, failure: '' };
  core.remote = remote;
  core.api = async () => { throw new Error('local API unavailable'); };
  core.scheduleRemotePoll = (_remote, delay) => { core.scheduled = delay; };
  return { core, remote };
}

test('a failed service stop keeps the kernel tracked and can be retried', async () => {
  let stopCount = 0;
  const { core, remote } = fakeRemote({ async request(command, _params, timeout) {
    assert.equal(command, 'stop');
    assert.equal(timeout, 6500);
    if (++stopCount === 1) throw new Error('pipe timeout');
    return { running: false };
  } });
  await assert.rejects(core.stop(), /pipe timeout/);
  assert.equal(core.remote, remote);
  assert.equal(core.running, true);
  assert.equal(core.scheduled, 250);
  await core.stop();
  assert.equal(core.running, false);
  assert.equal(stopCount, 2);
});

test('a rejected or malformed stop acknowledgement does not report the kernel as stopped', async () => {
  for (const answer of [{ running: true }, {}]) {
    const { core } = fakeRemote({ async request() { return answer; } });
    await assert.rejects(core.stop(), /не подтвердила остановку/);
    assert.equal(core.running, true);
  }
});

test('a temporary service pipe failure does not clear a working local core', async () => {
  const { core, remote } = fakeRemote({ async request() { throw new Error('temporarily unavailable'); } });
  core.api = async () => ({ version: 'mihomo' });
  let exited = 0;
  core.on('exit', () => { exited++; });
  await core.pollRemote(remote, 0);
  assert.equal(core.running, true);
  assert.equal(core.scheduled, 1000);
  assert.equal(exited, 0);
  core.api = async () => { throw new Error('local API gone'); };
  await core.pollRemote(remote, 0);
  assert.equal(core.running, false);
  assert.equal(exited, 1);
});

test('a stop reply does not discard a kernel whose local controller still answers', async () => {
  const { core } = fakeRemote({ async request() { return { running: false }; } });
  core.api = async () => ({ version: 'mihomo' });
  await assert.rejects(core.stop(), /не подтвердила остановку/);
  assert.equal(core.running, true);
  await core.pollRemote(core.remote, core.remote.pollEpoch);
  assert.equal(core.running, true);
});

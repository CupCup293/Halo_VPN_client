const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createWindowsProxy } = require('../electron/windows-proxy.cjs');
const { startConnection } = require('../electron/connection-start.cjs');

const key = 'HKCU\\Test\\Internet Settings';
const original = {
  ProxyServer: ['REG_SZ', 'office:3128'],
  ProxyOverride: ['REG_SZ', '<local>; *.corp.test'],
  ProxyEnable: ['REG_DWORD', '1'],
};

function fakeRegistry(values = {}, shouldFail = () => false) {
  const current = { ...values };
  const proxy = createWindowsProxy(async (program, args) => {
    assert.equal(program, 'reg');
    assert.equal(args[1], key);
    if (shouldFail(args)) throw new Error('registry write failed');
    const [operation, , , name, , type, , data] = args;
    if (operation === 'query') {
      return Object.entries(current).map(([name, [type, value]]) =>
        '    ' + name + '    ' + type + '    ' + (type === 'REG_DWORD' ? '0x' + Number(value).toString(16) : value)
      ).join('\r\n');
    }
    if (operation === 'add') current[name] = [type, data];
    else if (operation === 'delete') delete current[name];
    else assert.fail('unexpected operation: ' + operation);
  }, key, 'localhost;<local>');
  return { proxy, current };
}

test('Windows restores the user proxy, including bypass rules, after repeated Halo setup', async () => {
  const { proxy, current } = fakeRegistry(original);
  await proxy(true, 7890);
  assert.deepEqual(current.ProxyServer, ['REG_SZ', '127.0.0.1:7890']);
  await proxy(true, 7891);
  assert.deepEqual(current.ProxyServer, ['REG_SZ', '127.0.0.1:7891']);
  await proxy(false);
  assert.deepEqual(current, original);
});

test('Windows restores disabled and absent settings, not a new disabled proxy entry', async () => {
  for (const original of [{}, { ProxyEnable: ['REG_DWORD', '0'] }]) {
    const { proxy, current } = fakeRegistry(original);
    await proxy(true, 7890);
    await proxy(false);
    assert.deepEqual(current, original);
  }
});

test('Windows does not overwrite another app after it takes over the proxy', async () => {
  const { proxy, current } = fakeRegistry(original);
  await proxy(true, 7890);
  current.ProxyServer = ['REG_SZ', 'new-office:3128'];
  const replaced = { ...current };
  await proxy(false);
  assert.deepEqual(current, replaced);
});

test('Windows restores earlier values if configuring the proxy fails partway through', async () => {
  const { proxy, current } = fakeRegistry(original,
    (args) => args[0] === 'add' && args[3] === 'ProxyOverride');
  await assert.rejects(proxy(true, 7890), /registry write failed/);
  assert.deepEqual(current, original);
});

test('core exit while setting up the proxy rolls back rather than publishing connected', async () => {
  const { proxy, current } = fakeRegistry(original);
  const core = { running: false, async start() { this.running = true; } };
  let stopped = false;
  await assert.rejects(startConnection(core, async () => {
    await proxy(true, 7890);
    core.running = false;
  }, async () => {}, () => assert.fail('reported a dead core as connected'), async () => {
    await proxy(false);
    stopped = true;
  }), /Ядро остановилось/);
  assert.equal(stopped, true);
  assert.deepEqual(current, original);
});

test('core exit before proxy setup never changes the system proxy', async () => {
  const core = { running: false, async start() {} };
  await assert.rejects(startConnection(core, () => assert.fail('enabled proxy for dead core'),
    () => assert.fail('selected node for dead core'), () => assert.fail('published a dead connection'),
    async () => {}), /Ядро остановилось/);
});

test('healthy core completes startup and publishes the connection', async () => {
  const events = [];
  const core = { async start() { events.push('core'); this.running = true; } };
  await startConnection(core, async () => events.push('proxy'), async () => events.push('node'),
    () => events.push('ready'), () => assert.fail('rolled back a healthy connection'));
  assert.deepEqual(events, ['core', 'proxy', 'node', 'ready']);
});

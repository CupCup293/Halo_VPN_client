const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createWindowsProxy } = require('../electron/windows-proxy.cjs');
const { startConnection, waitForLocalListeners } = require('../electron/connection-start.cjs');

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

const refused = () => Object.assign(new Error('listener not bound yet'), { code: 'ECONNREFUSED' });

test('startup waits for every configured listener before enabling the system proxy', async () => {
  const core = { running: false, async start() { this.running = true; } };
  const attempts = new Map();
  const events = [];
  await startConnection(core, async () => {
    await waitForLocalListeners(core, [17890, 17893], { probe: async (port) => {
      const count = (attempts.get(port) || 0) + 1;
      attempts.set(port, count);
      if (port === 17893 && count === 1) throw refused();
      events.push(port);
    } });
    events.push('proxy');
  }, async () => {}, () => events.push('ready'), () => assert.fail('unexpected cleanup'));
  assert.deepEqual(events, [17890, 17893, 'proxy', 'ready']);
});

test('a listener that never opens fails startup without enabling the system proxy', async () => {
  const core = { running: false, async start() { this.running = true; } };
  let cleaned = false;
  await assert.rejects(startConnection(core, async () => {
    await waitForLocalListeners(core, [17890], { timeout: 100, probe: async () => { throw refused(); } });
    assert.fail('configured the proxy without a listener');
  }, () => assert.fail('selected a node without a listener'), () => assert.fail('published dead connection'),
  async () => { cleaned = true; }), /не готов на порту 17890/);
  assert.ok(cleaned);
});

test('listener readiness exits on core death and does not probe an empty config', async () => {
  const core = { running: true };
  await waitForLocalListeners(core, [], { probe: () => assert.fail('unexpected network probe') });
  await assert.rejects(waitForLocalListeners(core, [17893], { probe: async () => {
    core.running = false;
    throw refused();
  } }), /Ядро остановилось/);
});

test('TCP readiness checks the actual loopback listener', async () => {
  const server = require('node:net').createServer((socket) => socket.destroy());
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    await waitForLocalListeners({ running: true }, [server.address().port]);
  } finally {
    if (server.listening) await new Promise((resolve) => server.close(resolve));
  }
});

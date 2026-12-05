const { test } = require('node:test');
const assert = require('node:assert/strict');
const { windowsProxyBypass, linuxProxySettings } = require('../electron/system-proxy-settings.cjs');
const { stopLocalChild } = require('../electron/core-stop.cjs');
const { shutdownConnection, startConnection } = require('../electron/connection-start.cjs');

test('Windows proxy bypass covers only private 172.16/12 addresses, not public 172.* routes', () => {
  const patterns = windowsProxyBypass.split(';').filter((pattern) => pattern.startsWith('172.'));
  const matches = (host) => patterns.some((pattern) =>
    new RegExp('^' + pattern.replace(/\./g, '\\.').replace(/\*/g, '.*') + '$').test(host));
  assert.equal(patterns.length, 16);
  for (let octet = 0; octet < 256; octet++) {
    assert.equal(matches('172.' + octet + '.1.2'), octet >= 16 && octet <= 31, 'second octet ' + octet);
  }
});

test('Plasma uses its configured desktop tool, never silently falling back to GNOME settings', async () => {
  const commands = [];
  const run = async (cmd, args) => commands.push([cmd, args.at(-2), args.at(-1)]);
  await linuxProxySettings(run, true, 7890, { XDG_CURRENT_DESKTOP: 'KDE', KDE_SESSION_VERSION: '5' });
  assert.deepEqual(commands, [
    ['kwriteconfig5', 'httpProxy', 'http://127.0.0.1 7890'],
    ['kwriteconfig5', 'httpsProxy', 'http://127.0.0.1 7890'],
    ['kwriteconfig5', 'socksProxy', 'socks://127.0.0.1 7890'],
    ['kwriteconfig5', 'ProxyType', '1'],
  ]);
});

test('KDE failures fail truthfully even if GNOME tools are installed', async () => {
  const calls = [];
  const run = async (cmd) => {
    calls.push(cmd);
    if (cmd.startsWith('kwriteconfig')) throw Object.assign(new Error('missing KDE tool'), { code: 'ENOENT' });
  };
  await assert.rejects(linuxProxySettings(run, true, 7890, { XDG_CURRENT_DESKTOP: 'KDE' }), /KDE Plasma/);
  assert.deepEqual(calls, ['kwriteconfig6', 'kwriteconfig5']);
});

test('Plasma tries the other available writer and GNOME still writes its own proxy mode', async () => {
  const commands = [];
  const run = async (cmd, args) => {
    commands.push([cmd, args.at(-2), args.at(-1)]);
    if (cmd === 'kwriteconfig6') throw Object.assign(new Error('not installed'), { code: 'ENOENT' });
  };
  await linuxProxySettings(run, false, 7890, { XDG_CURRENT_DESKTOP: 'Plasma' });
  await linuxProxySettings(run, false, 7890, { XDG_CURRENT_DESKTOP: 'GNOME' });
  assert.deepEqual(commands, [
    ['kwriteconfig6', 'ProxyType', '0'], ['kwriteconfig5', 'ProxyType', '0'], ['gsettings', 'mode', 'none'],
  ]);
});

function fakeChild(exitsOn) {
  let exit;
  const closed = new Promise((resolve) => { exit = resolve; });
  const signals = [];
  const proc = { kill(signal) {
    signals.push(signal);
    if (signal === exitsOn) queueMicrotask(exit);
  } };
  return { proc, closed, signals };
}

test('local core shutdown is graceful when possible and escalates only when needed', async () => {
  for (const [expected, exitsOn] of [[['SIGTERM'], 'SIGTERM'], [['SIGTERM', 'SIGKILL'], 'SIGKILL']]) {
    const { proc, closed, signals } = fakeChild(exitsOn);
    await stopLocalChild(proc, closed, { grace: 25, forceWait: 25 });
    assert.deepEqual(signals, expected);
  }
});

test('a core that never closes rejects rather than hanging the lifecycle queue', async () => {
  const { proc, closed, signals } = fakeChild(null);
  await assert.rejects(stopLocalChild(proc, closed, { grace: 10, forceWait: 10 }), /Не удалось остановить процесс/);
  assert.deepEqual(signals, ['SIGTERM', 'SIGKILL']);
});

test('proxy restore failure cannot skip core stop or reset, and is reported to the caller', async () => {
  const events = [];
  await assert.rejects(shutdownConnection(async () => { events.push('proxy'); throw new Error('registry locked'); },
    async () => { events.push('core'); }, () => events.push('reset')), /registry locked/);
  assert.deepEqual(events, ['proxy', 'core', 'reset']);
});

test('shutdown reports independent proxy and core failures together', async () => {
  let reset = false;
  await assert.rejects(shutdownConnection(async () => { throw new Error('registry locked'); },
    async () => { throw new Error('core refused to stop'); }, () => { reset = true; }),
  /registry locked.*core refused to stop/);
  assert.equal(reset, true);
});

test('startup reports both its original error and a rollback error', async () => {
  const core = { running: true, async start() {} };
  await assert.rejects(startConnection(core, async () => { throw new Error('proxy setup failed'); },
    async () => assert.fail('must not select'), () => assert.fail('must not publish'),
    async () => { throw new Error('restore failed'); }), /proxy setup failed.*restore failed/);
});

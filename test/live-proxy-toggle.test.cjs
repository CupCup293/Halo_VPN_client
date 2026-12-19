const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

function fixture({ portError, setError, restoreError } = {}) {
  const source = fs.readFileSync(path.join(__dirname, '../electron/main.cjs'), 'utf8');
  const [, body] = /\n(async function setSettingsNow\([\s\S]*?)\n\/\*\* Автозапуск/.exec(source);
  const calls = [];
  const env = {
    validate: { settingsPatch: (value) => value }, CATEGORIES: {}, process: { platform: 'win32' }, KILL_SWITCH_PORT: 17893,
    connected: true, proxySetByUs: false, core: { running: true, viaService: false },
    store: { data: { appRules: [], settings: { systemProxy: false, mixedPort: 7890, tun: false } }, save: () => calls.push('save') },
    validateExitRules() {}, applyConfig: async () => calls.push('config'),
    waitForLocalListeners: async (_core, [port]) => { calls.push(`wait:${port}`); if (portError) throw portError; },
    setSystemProxy: async (value, port) => {
      calls.push(`set:${value}:${port}`);
      if (value && setError) throw setError;
      if (!value && restoreError) throw restoreError;
    },
    restoreOwnedSystemProxy: async () => {
      calls.push('restore');
      if (restoreError) throw restoreError;
      env.proxySetByUs = false;
    },
    broadcast() {}, publicState: () => env.store.data.settings,
  };
  return { env, calls, run: vm.runInNewContext(`${body}\nsetSettingsNow`, env) };
}

test('turning on system proxy waits for the local listener before touching system settings', async () => {
  const { env, calls, run } = fixture();
  await run({ systemProxy: true });
  assert.deepEqual(calls, ['config', 'wait:7890', 'set:true:7890', 'save']);
  assert.equal(env.proxySetByUs, true);
});

test('an unavailable local listener never changes the system proxy', async () => {
  const { env, calls, run } = fixture({ portError: new Error('listener unavailable') });
  await assert.rejects(run({ systemProxy: true }), /listener unavailable/);
  assert.deepEqual(calls, ['config', 'wait:7890', 'config']);
  assert.equal(env.store.data.settings.systemProxy, false);
  assert.equal(env.proxySetByUs, false);
});

test('failed enabling and failed rollback retain ownership and still restore the VPN config', async () => {
  const { env, calls, run } = fixture({ setError: new Error('registry write failed'), restoreError: new Error('could not restore') });
  await assert.rejects(run({ systemProxy: true }), /registry write failed.*could not restore/);
  assert.deepEqual(calls, ['config', 'wait:7890', 'set:true:7890', 'restore', 'config']);
  assert.equal(env.store.data.settings.systemProxy, false);
  assert.equal(env.proxySetByUs, true);
});

test('Discord settings save without touching the live network', async () => {
  const { env, calls, run } = fixture();
  env.discord = { sync: settings => calls.push(settings.discordPresence) };
  await run({ discordPresence: true });
  await run({ discordPresence: false });
  assert.deepEqual(calls, ['save', true, 'save', false]);
});

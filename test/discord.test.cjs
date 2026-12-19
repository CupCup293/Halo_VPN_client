const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { packet, createPresence } = require('../electron/discord.cjs');
const { settingsPatch } = require('../electron/validate.cjs');
const id = '1583894895100305420';
const settings = { discordPresence: true };

test('Discord is opt-in and uses a fixed application ID', () => {
  assert.throws(() => settingsPatch({ discordAppId: 'invalid' }, []));
  assert.deepEqual(settingsPatch(settings, []), settings);
  let connections = 0;
  const rpc = createPresence(() => { connections++; throw new Error('offline'); });
  rpc.sync({ ...settings, discordPresence: false });
  assert.equal(connections, 0);
  rpc.sync(settings);
  assert.equal(connections, 10);
  rpc.stop();
});

test('RPC handles split frames, ping, restart and disable without disclosing VPN data', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const sockets = [], frames = [];
  const rpc = createPresence(() => {
    const client = Object.assign(new EventEmitter(), {
      write(b) { frames.push([b.readUInt32LE(), JSON.parse(b.subarray(8))]); },
      destroy() { this.emit('close'); }, setTimeout() {},
    });
    sockets.push(client);
    return client;
  });
  rpc.sync({ ...settings, server: 'secret' });
  rpc.sync(settings);
  const c = sockets[0];
  c.emit('connect');
  assert.deepEqual(frames[0], [0, { v: 1, client_id: id }]);
  const ready = packet(1, { evt: 'READY' });
  c.emit('data', ready.subarray(0, 6));
  c.emit('data', Buffer.concat([ready.subarray(6), packet(3, { ping: 1 })]));
  assert.equal(frames[1][1].cmd, 'SET_ACTIVITY');
  assert.equal(frames[1][1].args.activity.details, 'Halo VPN');
  assert.doesNotMatch(JSON.stringify(frames), /secret/);
  assert.deepEqual(frames[2], [4, { ping: 1 }]);
  c.destroy();
  t.mock.timers.tick(30001);
  assert.equal(sockets.length, 2);
  rpc.sync({ discordPresence: false });
  t.mock.timers.tick(60000);
  assert.equal(sockets.length, 2);
});

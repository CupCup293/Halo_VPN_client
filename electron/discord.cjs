const net = require('node:net');
const path = require('node:path');
const os = require('node:os');

const APP_ID = '1583894895100305420';
const ICON = 'https://cdn.discordapp.com/app-icons/1583894895100305420/8da0c5e3c4143f01f87a906b043d9588.png?size=512';
function endpoint(index) {
  const name = 'discord-ipc-' + index;
  if (process.platform === 'win32') return '\\\\?\\pipe\\' + name;
  return path.join(process.env.XDG_RUNTIME_DIR || os.tmpdir(), name);
}

function packet(op, payload) {
  const body = Buffer.from(JSON.stringify(payload));
  const header = Buffer.alloc(8);
  header.writeUInt32LE(op);
  header.writeUInt32LE(body.length, 4);
  return Buffer.concat([header, body]);
}

// Local RPC only. Never include a profile, route, host or connection state.
function createPresence(connect = net.createConnection) {
  let socket, retry, id = '', started;
  function stop() {
    clearTimeout(retry);
    id = '';
    const old = socket;
    socket = null;
    old?.destroy();
  }
  function attempt(index) {
    if (!id) return;
    if (index >= 10) {
      retry = setTimeout(() => attempt(0), 30000);
      retry.unref();
      return;
    }
    let client;
    try { client = connect(endpoint(index)); }
    catch { attempt(index + 1); return; }
    socket = client;
    let input = Buffer.alloc(0);
    let ready = false;
    client.once('close', () => {
      if (socket !== client) return;
      socket = null;
      attempt(ready ? 10 : index + 1);
    });
    client.on('error', () => client.destroy());
    client.setTimeout(5000, () => client.destroy());
    client.once('connect', () => client.write(packet(0, { v: 1, client_id: id })));
    client.on('data', chunk => {
      if (socket !== client) return;
      input = Buffer.concat([input, chunk]);
      while (input.length >= 8) {
        const op = input.readUInt32LE();
        const size = input.readUInt32LE(4);
        if (size > 1024 * 1024 || op === 2) return client.destroy();
        if (input.length < size + 8) return;
        let msg;
        try { msg = JSON.parse(input.subarray(8, 8 + size).toString()); }
        catch { return client.destroy(); }
        input = input.subarray(8 + size);
        if (op === 3) client.write(packet(4, msg));
        if (op !== 1) continue;
        if (msg?.evt === 'ERROR') return client.destroy();
        if (msg?.evt !== 'READY' || ready) continue;
        ready = true;
        client.setTimeout(0);
        const activity = {
          type: 0, details: 'Halo VPN',
          timestamps: { start: started },
          assets: { large_image: ICON, large_text: 'Halo VPN' },
        };
        client.write(packet(1, { cmd: 'SET_ACTIVITY', args: { pid: process.pid, activity }, nonce: String(Date.now()) }));
      }
    });
  }
  function sync(settings) {
    const next = settings.discordPresence ? APP_ID : '';
    if (next === id) return;
    stop();
    if (!next) return;
    id = next;
    started = Math.floor(Date.now() / 1000);
    attempt(0);
  }
  return { sync, stop };
}
module.exports = { createPresence, packet };

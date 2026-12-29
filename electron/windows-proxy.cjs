// Preserve the Windows user's proxy settings for the lifetime of Halo's ownership.
const path = require('node:path');
const net = require('node:net');
const names = ['ProxyServer', 'ProxyOverride', 'ProxyEnable'];
const value = (type, data) => ({ type, data });
const same = (a, b) => a?.type === b?.type && a?.data === b?.data;

function parseValues(output) {
  const values = {};
  for (const line of output.split(/\r?\n/)) {
    const match = line.match(/^\s+(ProxyServer|ProxyOverride|ProxyEnable)\s+(REG_[A-Z0-9_]+) {4}(.*)$/i);
    if (!match) continue;
    const [, name, type, raw] = match;
    const data = type === 'REG_DWORD' && /^0x[\da-f]+$/i.test(raw.trim()) ? String(Number(raw.trim())) : raw;
    values[names.find((key) => key.toLowerCase() === name.toLowerCase())] = value(type, data);
  }
  return values;
}

const matches = (current, saved) => names.every((name) => same(current[name], saved[name]));

function validLease(lease) {
  const validEntry = (entry) => entry == null || typeof entry.type === 'string' &&
    /^REG_[A-Z0-9_]+$/.test(entry.type) && typeof entry.data === 'string';
  const validValues = (values) => values && typeof values === 'object' && !Array.isArray(values) &&
    Object.keys(values).every((name) => names.includes(name) && validEntry(values[name]));
  return lease && validValues(lease.prior) && validValues(lease.last) &&
    (!lease.pending || (names.includes(lease.pending.name) && validEntry(lease.pending.next)));
}

function createProxyLeaseStorage(fs, file) {
  return {
    async load() {
      try {
        const state = JSON.parse(await fs.readFile(file, 'utf8'));
        if (!validLease(state)) throw new Error('Неверная запись восстановления системного прокси');
        return state;
      } catch (error) {
        if (error.code === 'ENOENT') return null;
        throw error;
      }
    },
    async save(state) {
      if (!state) return fs.rm(file, { force: true });
      await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
      const next = file + '.next';
      try {
        await fs.writeFile(next, JSON.stringify(state), { mode: 0o600 });
        await fs.rename(next, file);
      } finally {
        await fs.rm(next, { force: true }).catch(() => {});
      }
    },
  };
}

// Only a refused loopback TCP connection proves the listener is absent.
function listenerClosed(port) {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host: '127.0.0.1', port });
    let done = false;
    const finish = (closed) => {
      if (done) return;
      done = true;
      socket.destroy();
      resolve(closed);
    };
    socket.once('connect', () => finish(false));
    socket.once('error', (error) => finish(error.code === 'ECONNREFUSED'));
    socket.setTimeout(600, () => finish(false));
  });
}

function createWindowsProxy(run, key, bypass, storage) {
  let lease;
  let loaded = !storage;
  const read = async () => parseValues(await run('reg', ['query', key]));
  const write = (name, entry) => run('reg', entry
    ? ['add', key, '/v', name, '/t', entry.type, '/d', entry.data, '/f']
    : ['delete', key, '/v', name, '/f']);
  const save = () => storage ? storage.save(lease) : Promise.resolve();

  async function load() {
    if (loaded) return;
    lease = await storage.load();
    loaded = true;
  }

  async function change(name, entry) {
    // Journal before touching the registry. On restart the pending change
    // may have succeeded or not; both states can be recovered safely.
    lease.pending = { name, next: entry ?? null };
    await save();
    await write(name, entry);
    lease.last[name] = entry ?? null;
    delete lease.pending;
    await save();
  }

  function reconcile(current) {
    if (matches(current, lease.last)) return true;
    if (!lease.pending) return false;
    const after = { ...lease.last, [lease.pending.name]: lease.pending.next };
    if (!matches(current, after)) return false;
    lease.last = after;
    return true;
  }

  async function restore() {
    if (!lease) return;
    // Never overwrite a proxy that has been replaced or turned off elsewhere.
    if (reconcile(await read())) {
      delete lease.pending;
      for (const name of names) {
        if (!same(lease.last[name], lease.prior[name])) await change(name, lease.prior[name]);
      }
    }
    await storage?.save(null);
    lease = null;
  }

  const setProxy = async (enabled, port) => {
    await load();
    if (!enabled) return restore();
    const current = await read();
    const prior = { ...current };
    const desired = {
      ProxyServer: value('REG_SZ', '127.0.0.1:' + port),
      ProxyOverride: value('REG_SZ', bypass),
      ProxyEnable: value('REG_DWORD', '1'),
    };
    if (lease) {
      // Reasserting the proxy must not replace the baseline with Halo's own values.
      reconcile(current);
      for (const name of names) if (same(current[name], lease.last[name])) prior[name] = lease.prior[name];
    }
    lease = { prior, last: { ...current } };
    try {
      await save(); // Persist ownership even when the registry already equals the desired values.
      for (const name of names) if (!same(current[name], desired[name])) await change(name, desired[name]);
    } catch (error) {
      try { await restore(); } catch { /* caller reports and retries cleanup */ }
      throw error;
    }
  };

  // A previous crash/older Halo build can leave precisely our proxy enabled
  // without a journal. Never touch an active listener or a different proxy.
  setProxy.recoverOrphaned = async (port, isClosed = listenerClosed) => {
    if (!Number.isInteger(port) || port < 1 || port > 65535) return false;
    await load();
    if (lease) return false; // Normal journal restoration is authoritative.
    const expected = {
      ProxyServer: value('REG_SZ', '127.0.0.1:' + port),
      ProxyOverride: value('REG_SZ', bypass),
      ProxyEnable: value('REG_DWORD', '1'),
    };
    const first = await read();
    if (!matches(first, expected) || !await isClosed(port)) return false;
    // Re-read after the asynchronous probe; another app/user may have changed it.
    const current = await read();
    if (!matches(current, expected)) return false;
    lease = { prior: { ...current, ProxyEnable: value('REG_DWORD', '0') }, last: { ...current } };
    await save();
    await restore();
    return true;
  };
  return setProxy;
}

module.exports = { createWindowsProxy, createProxyLeaseStorage };

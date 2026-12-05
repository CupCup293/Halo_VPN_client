// Preserve the Windows user's proxy settings for the lifetime of Halo's ownership.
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

function createWindowsProxy(run, key, bypass) {
  let lease;
  const read = async () => parseValues(await run('reg', ['query', key]));
  const write = (name, entry) => run('reg', entry
    ? ['add', key, '/v', name, '/t', entry.type, '/d', entry.data, '/f']
    : ['delete', key, '/v', name, '/f']);

  async function restore() {
    if (!lease) return;
    const current = await read();
    const { prior, last } = lease;
    // Do not overwrite a proxy that was replaced or turned off by another app.
    if (names.some((name) => !same(current[name], last[name]))) {
      lease = null;
      return;
    }
    for (const name of names) {
      if (!same(current[name], prior[name])) {
        await write(name, prior[name]);
        last[name] = prior[name];
      }
    }
    lease = null;
  }

  return async (enabled, port) => {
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
      for (const name of names) {
        if (same(current[name], lease.last[name])) prior[name] = lease.prior[name];
      }
    }
    const last = { ...current };
    lease = { prior, last };
    try {
      for (const name of names) {
        if (!same(current[name], desired[name])) {
          await write(name, desired[name]);
          last[name] = desired[name];
        }
      }
    } catch (error) {
      try { await restore(); } catch { /* caller can retry cleanup */ }
      throw error;
    }
  };
}

module.exports = { createWindowsProxy };

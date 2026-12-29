const { win32 } = require('node:path');

const TOOL_NAME = /^(?:(?:unins|uninst)(?:all|\d*)|uninstall|setup|installer|update(?:r)?|vc_redist(?:\.[a-z0-9]+)?|helper|service)\.exe$/i;
const SYSTEM_PROCESS = /^(svchost|conhost|RuntimeBroker|dllhost|sihost|ctfmon|smartscreen|smss|csrss|wininit|winlogon|services|lsass|fontdrvhost|audiodg|dwm|lsaiso|System|Registry|Idle|Memory Compression)\.exe$/i;
const socketCount = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
const addKnown = (a, b) => a === null || b === null ? null : a + b;

function decodeWindowsRows(output) {
  const text = output.replace(/^\ufeff/, '').trim();
  // ConvertTo-Json produces no output when the pipeline has no items.
  if (!text) return [];
  let value;
  try {
    value = JSON.parse(text);
  } catch (error) {
    throw new Error('Windows вернула неполный список приложений', { cause: error });
  }
  if (value === null) return [];
  if (Array.isArray(value)) return value;
  if (value && typeof value === 'object') return [value];
  throw new Error('Windows вернула неизвестный формат списка приложений');
}

function environmentForPath(env) {
  return new Map(Object.entries(env).filter(([, value]) => typeof value === 'string')
    .map(([name,value]) => [name.toLowerCase(), value]));
}

function exePath(value, env) {
  if (typeof value !== 'string') return null;
  let p = value.trim().replace(/,\s*-?\d+\s*$/u, '').trim();
  if (p.startsWith('"') && p.endsWith('"')) p = p.slice(1, -1);
  p = p.replace(/%([^%]+)%/g, (original, key) => env.get(key.toLowerCase()) ?? original);
  if (!/^[a-z]:[\\/]/i.test(p) || /[\r\n"\0]/.test(p) || !/\.exe$/i.test(p)) return null;
  return win32.normalize(p);
}

function collectApplicationRows(output, fields, env = process.env) {
  const variables = environmentForPath(env);
  const root = win32.normalize(variables.get('systemroot') || 'C:\\Windows').toLowerCase();
  const byName = new Map();
  for (const row of decodeWindowsRows(output)) {
    const file = exePath(row?.[fields.path], variables);
    const raw = row?.[fields.name];
    const label = typeof raw === 'string' ? raw.trim() : '';
    // Windows can expose a process name without granting access to its path.
    // Keep it visible, as a read-only observation, without inventing a path.
    if (!file && (fields.kind !== 'running' || !/^[^,()\\/\r\n\0]+\.exe$/i.test(label))) continue;
    const process = file ? win32.basename(file) : label;
    const key = process.toLowerCase();
    if (fields.kind === 'running') {
      if (SYSTEM_PROCESS.test(process)) continue;
      if (file) {
        const location = win32.dirname(file).toLowerCase();
        if (location === root + '\\system32' || location.startsWith(root + '\\system32\\') ||
            location === root + '\\syswow64' || location.startsWith(root + '\\syswow64\\')) continue;
      }
    } else if (TOOL_NAME.test(process)) {
      continue;
    }
    const display = fields.kind === 'running' ? label.replace(/\.exe$/i, '') : label;
    const name = display.replace(/\s+\(?(x64|64-bit|x86)\)?$/i, '').trim() || win32.basename(process, '.exe');
    const item = { name, process, ...(file ? { path: file } : { readOnly: true }) };
    if (fields.kind === 'running') {
      item.tcpEstablished = socketCount(row.TcpEstablished);
      item.udpEndpoints = socketCount(row.UdpEndpoints);
    }
    const previous = byName.get(key);
    if (!previous) byName.set(key, item);
    else if (fields.kind === 'running') {
      // Same executable name may represent several PIDs. Count all, prefer a
      // genuine resolved path, and keep unknown counts explicitly unknown.
      byName.set(key, { ...(previous.path ? previous : item),
        tcpEstablished: addKnown(previous.tcpEstablished, item.tcpEstablished),
        udpEndpoints: addKnown(previous.udpEndpoints, item.udpEndpoints) });
    }
  }
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name) || a.process.localeCompare(b.process));
}

const runningRows = (output, env) => collectApplicationRows(output, { path: 'Path', name: 'ProcessName', kind: 'running' }, env);
const installedRows = (output, env) => collectApplicationRows(output, { path: 'DisplayIcon', name: 'DisplayName', kind: 'installed' }, env);

function createApplicationCatalog({ running, installed, loadIcon, now = Date.now, lanes = 6, iconLimit = 256, iconTtl = 5 * 60 * 1000 }) {
  const reads = new Map();
  const inFlightIcons = new Map();
  const cachedIcons = new Map();
  const waiting = [];
  let workers = 0;

  function pump() {
    while (workers < lanes && waiting.length) {
      const job = waiting.shift();
      workers++;
      // A broken icon should not prevent its application from appearing.
      Promise.resolve().then(() => loadIcon(job.file)).catch(() => undefined).then(job.resolve).finally(() => {
        workers--;
        pump();
      });
    }
  }

  function iconFor(file) {
    const key = file.toLowerCase();
    const cached = cachedIcons.get(key);
    if (cached && now() - cached.at < iconTtl) {
      cachedIcons.delete(key);
      cachedIcons.set(key, cached);
      return Promise.resolve(cached.icon);
    }
    cachedIcons.delete(key);
    if (inFlightIcons.has(key)) return inFlightIcons.get(key);
    const done = new Promise((resolve) => waiting.push({ file, resolve })).then((icon) => {
      if (!icon) return undefined;
      cachedIcons.set(key, { icon, at: now() });
      while (cachedIcons.size > iconLimit) cachedIcons.delete(cachedIcons.keys().next().value);
      return icon;
    }).finally(() => inFlightIcons.delete(key));
    inFlightIcons.set(key, done);
    pump();
    return done;
  }

  return function read(kind) {
    if (reads.has(kind)) return reads.get(kind);
    const query = kind === 'running' ? running : installed;
    const done = Promise.resolve().then(query).then(async (rows) => Promise.all(rows.map(async (row) => {
      const icon = row.path ? await iconFor(row.path) : undefined;
      return icon ? { ...row, icon } : row;
    }))).finally(() => reads.delete(kind));
    reads.set(kind, done);
    return done;
  };
}

module.exports = { createApplicationCatalog, installedRows, runningRows };

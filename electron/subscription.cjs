// Загрузка и разбор подписок: Clash/Mihomo YAML, base64-список ссылок, sing-box JSON.
const yaml = require('js-yaml');
const { Readable, Writable } = require('node:stream');
const { pipeline } = require('node:stream/promises');

const SUB_USER_AGENT = 'clash.meta';
const MAX_BODY = 20 * 1024 * 1024;
const MAX_PROXIES = 5000;
// Типы серверов, которые принимаются из подписки. Служебные (direct, dns, reject) и ssh (ключ — путь к файлу
// на диске) не принимаем: подписка — внешние данные и попадает прямо в конфиг ядра.
const PROXY_TYPES = new Set(['ss', 'ssr', 'vmess', 'vless', 'trojan', 'hysteria', 'hysteria2', 'tuic', 'wireguard', 'socks5', 'http', 'snell', 'anytls', 'mieru']);

/** Оставляет только корректные серверы допустимых типов, не больше MAX_PROXIES. */
function cleanProxies(list) {
  const out = [];
  for (const p of list) {
    if (!p || typeof p !== 'object' || Array.isArray(p)) continue;
    const type = String(p.type || '').toLowerCase();
    if (!PROXY_TYPES.has(type) || typeof p.server !== 'string' || !p.server.trim()) continue;
    // A missing user ID cannot be used by either protocol. Keep the other nodes in a mixed feed.
    if ((type === 'vless' || type === 'vmess') && (typeof p.uuid !== 'string' || !p.uuid.trim())) continue;
    const port = typeof p.port === 'string' && /^\d+$/.test(p.port.trim()) ? Number(p.port) : p.port;
    if (!Number.isInteger(port) || port < 1 || port > 65535) continue;
    const name = String(p.name ?? `${p.server}:${p.port}`).replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 200);
    if (!name) continue;
    out.push({ ...p, type, name, port });
    if (out.length >= MAX_PROXIES) break;
  }
  return out;
}

/** Тело ответа, но не больше MAX_BODY — огромный ответ не должен съесть память. */
class SubscriptionIssue extends Error {}

async function readLimited(res, signal) {
  const declared = Number(res.headers.get('content-length')) || 0;
  if (declared > MAX_BODY) {
    void res.body?.cancel().catch(() => {});
    throw new SubscriptionIssue('Подписка слишком большая');
  }
  if (!res.body) return '';
  const chunks = [];
  let size = 0;
  // Bound both bytes and time for adapters that only honor AbortSignal until headers arrive.
  await pipeline(Readable.fromWeb(res.body), new Writable({
    write(chunk, _encoding, done) {
      size += chunk.length;
      if (size > MAX_BODY) return done(new SubscriptionIssue('Подписка слишком большая'));
      chunks.push(chunk);
      done();
    },
  }), { signal });
  return Buffer.concat(chunks, size).toString('utf8');
}

function b64decode(s) {
  const norm = s.trim().replace(/-/g, '+').replace(/_/g, '/').replace(/\s+/g, '');
  const pad = norm.length % 4 ? '='.repeat(4 - (norm.length % 4)) : '';
  return Buffer.from(norm + pad, 'base64').toString('utf8');
}

function looksBase64(s) {
  const t = s.trim();
  return t.length > 0 && /^[A-Za-z0-9+/=_\-\s]+$/.test(t);
}

function qs(url) {
  const out = {};
  for (const [k, v] of url.searchParams) out[k] = v;
  return out;
}

function nameOf(url, fallback) {
  const h = url.hash ? decodeURIComponent(url.hash.slice(1)) : '';
  return h || fallback;
}

function transportOpts(p, q) {
  const net = q.type || 'tcp';
  if (net === 'ws') {
    p.network = 'ws';
    p['ws-opts'] = { path: q.path || '/', headers: q.host ? { Host: q.host } : undefined };
  } else if (net === 'grpc') {
    p.network = 'grpc';
    p['grpc-opts'] = { 'grpc-service-name': q.serviceName || q.path || '' };
  } else if (net === 'xhttp' || net === 'splithttp') {
    p.network = 'xhttp';
    p['xhttp-opts'] = { path: q.path || '/', host: q.host || undefined, mode: q.mode || undefined };
  } else if (net === 'http' || net === 'h2') {
    p.network = net;
  } else {
    p.network = 'tcp';
  }
}

function parseVless(link) {
  const u = new URL(link);
  const q = qs(u);
  const p = {
    name: nameOf(u, `${u.hostname}:${u.port}`),
    type: 'vless',
    server: u.hostname,
    port: Number(u.port || 443),
    uuid: decodeURIComponent(u.username),
    udp: true,
  };
  if (q.flow) p.flow = q.flow;
  if (q.security === 'tls' || q.security === 'reality') {
    p.tls = true;
    if (q.sni) p.servername = q.sni;
    if (q.fp) p['client-fingerprint'] = q.fp;
    if (q.alpn) p.alpn = q.alpn.split(',');
    if (q.allowInsecure === '1' || q.insecure === '1') p['skip-cert-verify'] = true;
  }
  if (q.security === 'reality') {
    p['reality-opts'] = { 'public-key': q.pbk, 'short-id': q.sid || '' };
    if (!p['client-fingerprint']) p['client-fingerprint'] = 'chrome';
  }
  transportOpts(p, q);
  return p;
}

function parseVmess(link) {
  const j = JSON.parse(b64decode(link.slice('vmess://'.length)));
  const p = {
    name: j.ps || `${j.add}:${j.port}`,
    type: 'vmess',
    server: j.add,
    port: Number(j.port),
    uuid: j.id,
    alterId: Number(j.aid || 0),
    cipher: j.scy || 'auto',
    udp: true,
  };
  if (j.tls === 'tls') {
    p.tls = true;
    if (j.sni) p.servername = j.sni;
  }
  transportOpts(p, { type: j.net, path: j.path, host: j.host, serviceName: j.path });
  return p;
}

function parseTrojan(link) {
  const u = new URL(link);
  const q = qs(u);
  const p = {
    name: nameOf(u, `${u.hostname}:${u.port}`),
    type: 'trojan',
    server: u.hostname,
    port: Number(u.port || 443),
    password: decodeURIComponent(u.username),
    udp: true,
  };
  if (q.sni) p.sni = q.sni;
  if (q.allowInsecure === '1') p['skip-cert-verify'] = true;
  if (q.fp) p['client-fingerprint'] = q.fp;
  transportOpts(p, q);
  return p;
}

function parseSS(link) {
  const body = link.slice('ss://'.length);
  const hashIdx = body.indexOf('#');
  const name = hashIdx >= 0 ? decodeURIComponent(body.slice(hashIdx + 1)) : '';
  let main = hashIdx >= 0 ? body.slice(0, hashIdx) : body;
  const queryAt = main.indexOf('?');
  const query = new URLSearchParams(queryAt < 0 ? '' : main.slice(queryAt + 1));
  if (queryAt >= 0) main = main.slice(0, queryAt);
  let userinfo, hostport;
  if (main.includes('@')) {
    const at = main.lastIndexOf('@');
    userinfo = main.slice(0, at);
    hostport = main.slice(at + 1);
    userinfo = userinfo.includes(':') ? decodeURIComponent(userinfo) : b64decode(userinfo);
  } else {
    const decoded = b64decode(main);
    const at = decoded.lastIndexOf('@');
    userinfo = decoded.slice(0, at);
    hostport = decoded.slice(at + 1);
  }
  const colon = userinfo.indexOf(':');
  const endpoint = /^(\[[^\]]+\]|[^:/]+):(\d+)\/?$/.exec(hostport);
  const port = Number(endpoint?.[2]);
  if (colon <= 0 || !endpoint || port < 1 || port > 65535) return null;
  const p = {
    name: name || hostport.replace(/\/$/, ''),
    type: 'ss',
    server: endpoint[1].replace(/^\[|\]$/g, ''),
    port,
    cipher: userinfo.slice(0, colon),
    password: userinfo.slice(colon + 1),
    udp: true,
  };
  // RFC-style SIP002 plugin options need a built-in mihomo translation; never launch an external plugin.
  if (query.has('plugin') && !ssPlugin(p, query.get('plugin'))) return null;
  return p;
}

function ssPlugin(proxy, spec) {
  const parts = [''];
  let escaping = false;
  for (const char of spec) {
    if (escaping) {
      parts[parts.length - 1] += char;
      escaping = false;
    } else if (char === '\\') {
      escaping = true;
    } else if (char === ';') {
      parts.push('');
    } else {
      parts[parts.length - 1] += char;
    }
  }
  if (escaping) return false;
  const [name, ...options] = parts;
  const opts = new Map(options.filter(Boolean).map((item) => {
    const i = item.indexOf('=');
    return i === -1 ? [item, true] : [item.slice(0, i), item.slice(i + 1)];
  }));
  if (['simple-obfs', 'obfs-local', 'obfs'].includes(name) && ['http', 'tls'].includes(opts.get('obfs'))) {
    proxy.plugin = 'obfs';
    proxy['plugin-opts'] = { mode: opts.get('obfs') };
    if (typeof opts.get('obfs-host') === 'string') proxy['plugin-opts'].host = opts.get('obfs-host');
    return true;
  }
  if (name === 'v2ray-plugin' && (!opts.has('mode') || opts.get('mode') === 'websocket') && !opts.has('server')) {
    const result = { mode: 'websocket' };
    for (const key of ['host', 'path']) if (typeof opts.get(key) === 'string') result[key] = opts.get(key);
    if ([true, 'true', '1'].includes(opts.get('tls'))) result.tls = true;
    if (opts.has('mux') && /^\d+$/.test(String(opts.get('mux')))) result.mux = Number(opts.get('mux')) > 0;
    proxy.plugin = name;
    proxy['plugin-opts'] = result;
    return true;
  }
  return false;
}

function parseHy2(link) {
  const u = new URL(link.replace(/^hy2:\/\//, 'hysteria2://'));
  const q = qs(u);
  const p = {
    name: nameOf(u, `${u.hostname}:${u.port}`),
    type: 'hysteria2',
    server: u.hostname,
    port: Number(u.port || 443),
    password: decodeURIComponent(u.username + (u.password ? ':' + u.password : '')),
  };
  if (q.sni) p.sni = q.sni;
  if (q.insecure === '1') p['skip-cert-verify'] = true;
  if (q.obfs) {
    p.obfs = q.obfs;
    p['obfs-password'] = q['obfs-password'] || '';
  }
  return p;
}

function parseTuic(link) {
  const u = new URL(link);
  const q = qs(u);
  const p = {
    name: nameOf(u, `${u.hostname}:${u.port}`),
    type: 'tuic',
    server: u.hostname,
    port: Number(u.port || 443),
    uuid: decodeURIComponent(u.username),
    password: decodeURIComponent(u.password),
    'congestion-controller': q.congestion_control || 'bbr',
    'udp-relay-mode': q.udp_relay_mode || 'native',
  };
  if (q.sni) p.sni = q.sni;
  if (q.alpn) p.alpn = q.alpn.split(',');
  if (q.allow_insecure === '1') p['skip-cert-verify'] = true;
  return p;
}

const LINK_PARSERS = {
  'vless://': parseVless,
  'vmess://': parseVmess,
  'trojan://': parseTrojan,
  'ss://': parseSS,
  'hysteria2://': parseHy2,
  'hy2://': parseHy2,
  'tuic://': parseTuic,
};

function parseLink(line) {
  const t = line.trim();
  for (const [prefix, fn] of Object.entries(LINK_PARSERS)) {
    if (t.toLowerCase().startsWith(prefix)) {
      try {
        return fn(t);
      } catch {
        return null;
      }
    }
  }
  return null;
}

function parseLinks(text) {
  return text.split(/\r?\n/).map(parseLink).filter(Boolean);
}

function singBoxTransport(proxy, transport) {
  if (transport?.type === 'ws') {
    proxy.network = 'ws';
    const opts = { path: transport.path || '/' };
    if (transport.headers && typeof transport.headers === 'object' && !Array.isArray(transport.headers)) {
      const headers = Object.fromEntries(Object.entries(transport.headers).flatMap(([name, value]) =>
        typeof value === 'string' ? [[name, value]]
          : Array.isArray(value) && value.every((item) => typeof item === 'string') ? [[name, value.join(', ')]] : []));
      if (Object.keys(headers).length) opts.headers = headers;
    }
    if (Number.isInteger(transport.max_early_data) && transport.max_early_data > 0) {
      opts['max-early-data'] = transport.max_early_data;
      if (typeof transport.early_data_header_name === 'string') opts['early-data-header-name'] = transport.early_data_header_name;
    }
    proxy['ws-opts'] = opts;
  } else if (transport?.type === 'grpc') {
    proxy.network = 'grpc';
    proxy['grpc-opts'] = { 'grpc-service-name': transport.service_name || '' };
  }
  return proxy;
}

function fromSingBox(obj) {
  const out = [];
  for (const o of obj.outbounds || []) {
    if (!o?.server) continue;
    const base = { name: o.tag, server: o.server, port: o.server_port };
    if (o.type === 'vless') {
      const p = { ...base, type: 'vless', uuid: o.uuid, udp: true };
      if (o.flow) p.flow = o.flow;
      if (o.tls?.enabled) {
        p.tls = true;
        p.servername = o.tls.server_name;
        if (o.tls.utls?.fingerprint) p['client-fingerprint'] = o.tls.utls.fingerprint;
        if (o.tls.reality?.enabled)
          p['reality-opts'] = { 'public-key': o.tls.reality.public_key, 'short-id': o.tls.reality.short_id || '' };
      }
      out.push(singBoxTransport(p, o.transport));
    } else if (o.type === 'trojan') {
      out.push(singBoxTransport({ ...base, type: 'trojan', password: o.password, sni: o.tls?.server_name, udp: true }, o.transport));
    } else if (o.type === 'shadowsocks') {
      out.push({ ...base, type: 'ss', cipher: o.method, password: o.password, udp: true });
    } else if (o.type === 'hysteria2') {
      out.push({ ...base, type: 'hysteria2', password: o.password, sni: o.tls?.server_name });
    } else if (o.type === 'tuic') {
      out.push({ ...base, type: 'tuic', uuid: o.uuid, password: o.password, sni: o.tls?.server_name });
    } else if (o.type === 'vmess') {
      const p = { ...base, type: 'vmess', uuid: o.uuid, alterId: o.alter_id || 0, cipher: o.security || 'auto' };
      if (o.tls?.enabled === true) {
        p.tls = true;
        if (typeof o.tls.server_name === 'string' && o.tls.server_name) p.servername = o.tls.server_name;
        if (Array.isArray(o.tls.alpn) && o.tls.alpn.length && o.tls.alpn.every((item) => typeof item === 'string' && item.length)) p.alpn = o.tls.alpn;
        if (o.tls.utls?.enabled === true && typeof o.tls.utls.fingerprint === 'string' && o.tls.utls.fingerprint) {
          p['client-fingerprint'] = o.tls.utls.fingerprint;
        }
      }
      out.push(singBoxTransport(p, o.transport));
    }
  }
  return out;
}

/** Разбирает тело подписки, возвращает { proxies, format }. */
function parseSubscription(text) {
  const { proxies, format } = parseBody(text);
  return { proxies: cleanProxies(proxies), format };
}

function parseBody(text) {
  const body = text.trim();
  if (body.startsWith('{')) {
    try {
      const doc = JSON.parse(body);
      if (Array.isArray(doc.proxies)) return { proxies: doc.proxies, format: 'Clash JSON' };
      if (Array.isArray(doc.outbounds)) return { proxies: fromSingBox(doc), format: 'sing-box JSON' };
    } catch {
      /* не JSON */
    }
  }
  if (/^\s*(proxies|proxy-groups|port|mixed-port)\s*:/m.test(body)) {
    const doc = yaml.load(body) || {};
    return { proxies: Array.isArray(doc.proxies) ? doc.proxies : [], format: 'Clash YAML' };
  }
  if (/^[a-z0-9]+:\/\//im.test(body)) return { proxies: parseLinks(body), format: 'Ссылки' };
  if (looksBase64(body)) {
    const decoded = b64decode(body);
    return { proxies: parseLinks(decoded), format: 'Base64' };
  }
  return { proxies: [], format: 'неизвестно' };
}

/** subscription-userinfo: upload=…; download=…; total=…; expire=… */
function parseUserInfo(header) {
  if (!header) return null;
  const known = new Set(['upload', 'download', 'total', 'expire']);
  const info = { upload: 0, download: 0, total: 0, expire: 0 };
  let found = false;
  for (const part of header.split(';')) {
    const [k, v, extra] = part.split('=').map((s) => s.trim());
    if (!known.has(k)) continue;
    const value = Number(v);
    if (extra !== undefined || !/^\d+$/.test(v || '') || !Number.isSafeInteger(value) ||
        (k === 'expire' && value > 8640000000000)) return null;
    info[k] = k === 'expire' ? value * 1000 : value;
    found = true;
  }
  return found ? info : null;
}

function decodeTitle(v) {
  if (!v) return '';
  if (v.startsWith('base64:')) return b64decode(v.slice(7));
  return v;
}

/** Скачивает подписку. fetchImpl — Electron session.fetch (может идти через прокси) или глобальный fetch. */
async function fetchSubscription(url, fetchImpl = fetch) {
  const signal = AbortSignal.timeout(20000);
  let res;
  let text;
  try {
    res = await fetchImpl(url.trim(), { headers: { 'User-Agent': SUB_USER_AGENT }, signal });
    if (!res.ok) {
      void res.body?.cancel().catch(() => {});
      throw new SubscriptionIssue(`Сервер подписки ответил ${res.status}`);
    }
    text = await readLimited(res, signal);
  } catch (error) {
    if (error instanceof SubscriptionIssue) throw error;
    const candidate = error?.cause?.code || error?.code;
    const code = typeof candidate === 'string' && /^(?:E[A-Z0-9_]{2,40}|UND_ERR_[A-Z0-9_]+)$/.test(candidate)
      ? candidate : /net::(ERR_[A-Z0-9_]{1,35})\b/.exec(String(error?.message ?? ''))?.[1];
    // Exception strings from fetch can contain the subscription URL and tokens.
    const why = signal.aborted || error?.name === 'TimeoutError' ? 'сервер не ответил за 20 с' : code || 'ошибка сети';
    throw new Error(`Не удалось загрузить подписку (${why}). Если сайт недоступен напрямую, включите «Обновлять через VPN».`);
  }
  let parsed;
  try { parsed = parseSubscription(text); }
  catch {
    // YAML parser errors quote source lines, which may contain provider credentials.
    throw new Error('Halo не смог разобрать содержимое подписки. Проверьте формат у провайдера.');
  }
  const { proxies, format } = parsed;
  if (!proxies.length) throw new Error('В подписке не найдено ни одного сервера');
  const interval = Number(res.headers.get('profile-update-interval')) || 0;
  return {
    proxies,
    format,
    usage: parseUserInfo(res.headers.get('subscription-userinfo')),
    title: decodeTitle(res.headers.get('profile-title')),
    supportUrl: res.headers.get('support-url') || '',
    updateIntervalHours: interval,
  };
}

module.exports = { parseSubscription, parseLink, parseUserInfo, fetchSubscription, b64decode };

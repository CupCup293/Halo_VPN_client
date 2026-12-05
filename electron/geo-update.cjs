const fs = require('node:fs/promises');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { createHash, randomUUID } = require('node:crypto');
const { Readable, Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { createReadStream, createWriteStream } = require('node:fs');
const { readCodes, REQUIRED } = require('./geodata.cjs');
const MANIFEST = require('./geo-manifest.json');
const { releaseRevision } = require('./geo-revision.cjs');

const REPO = 'runetfreedom/russia-v2ray-rules-dat';
const TARGET = { geoip: 'GeoIP.dat', geosite: 'GeoSite.dat' };
const KINDS = Object.keys(TARGET);
function mirrors(kind, version) {
  const raw = `https://raw.githubusercontent.com/${REPO}/${version}/${kind}.dat`;
  const urls = [raw];
  // Mirrors store immutable objects at <base>/<revision>/<file>.
  const base = process.env.HALO_GEO_MIRROR_URL;
  if (base) {
    try {
      const url = new URL(base);
      if (url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash) {
        urls.push(new URL(`${url.pathname.replace(/\/$/, '')}/${version}/${kind}.dat`, url.origin).href);
      }
    } catch { /* use the default sources if the deployment URL is invalid */ }
  }
  return [...urls, `https://ghfast.top/${raw}`];
}
const GEO_MIRRORS = Object.fromEntries(KINDS.map((kind) => [kind, mirrors(kind, MANIFEST.version)]));
const MAX_SIZE = 120 * 1024 * 1024;
const DOWNLOAD_TIMEOUT = 90000;
const SOURCE_TIMEOUT = 45000;
const SLOT = /^[a-f0-9-]{36}$/;
const REVISION = /^[a-f0-9]{40}$/;
const SHA256 = /^[a-f0-9]{64}$/;

function validManifest(manifest) {
  return REVISION.test(manifest?.version || '') && KINDS.every((kind) => SHA256.test(manifest.sha256?.[kind] || ''));
}

async function verifyFile(file, kind, manifest) {
  const stat = await fs.stat(file);
  if (!stat.isFile() || stat.size > MAX_SIZE) throw new Error(`${TARGET[kind]}: неверный размер`);
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  if (hash.digest('hex') !== manifest.sha256[kind]) throw new Error(`${TARGET[kind]}: SHA-256 не совпадает`);
  const codes = readCodes(file);
  if (!codes || !REQUIRED[kind].every((code) => codes.has(code))) {
    throw new Error(`${TARGET[kind]}: отсутствуют обязательные категории`);
  }
}

async function validateGeo(dir, binPath, manifest = MANIFEST) {
  const results = await Promise.allSettled(KINDS.map((kind) => verifyFile(path.join(dir, TARGET[kind]), kind, manifest)));
  const failure = results.find((result) => result.status === 'rejected');
  if (failure) throw failure.reason;
  if (!binPath) return;
  const config = path.join(dir, 'geo-test.yaml');
  await fs.writeFile(config, [
    'geodata-mode: true', 'geo-auto-update: false', 'rules:',
    ...REQUIRED.geoip.map((code) => `  - GEOIP,${code},REJECT,no-resolve`),
    ...REQUIRED.geosite.map((code) => `  - GEOSITE,${code},REJECT`),
    '  - MATCH,REJECT', '',
  ].join('\n'));
  try {
    await promisify(execFile)(binPath, ['-t', '-d', dir, '-f', config], { timeout: 30000, windowsHide: true });
  } finally {
    await fs.rm(config, { force: true });
  }
}

async function downloadFile(dir, kind, fetchImpl, deadline, manifest) {
  const dest = path.join(dir, TARGET[kind]);
  const errors = [];
  const sources = mirrors(kind, manifest.version);
  const sourceTimeout = Math.min(SOURCE_TIMEOUT, Math.floor(DOWNLOAD_TIMEOUT / sources.length));
  for (const [index, url] of sources.entries()) {
    if (deadline.aborted) break;
    // Leave a slice of the global budget for each fallback, including the built-in third source.
    const signal = AbortSignal.any([deadline, AbortSignal.timeout(sourceTimeout)]);
    try {
      const res = await fetchImpl(url, { signal, cache: 'no-store' });
      if (!res.ok || !res.body || Number(res.headers.get('content-length')) > MAX_SIZE) {
        await res.body?.cancel();
        throw new Error(`HTTP ${res.status} или неверный размер`);
      }
      let size = 0;
      const limit = new Transform({
        transform(chunk, _encoding, done) {
          size += chunk.length;
          done(size > MAX_SIZE ? new Error('Файл превышает лимит') : null, chunk);
        },
      });
      await pipeline(Readable.fromWeb(res.body), limit, createWriteStream(dest), { signal });
      await verifyFile(dest, kind, manifest);
      if (index) return `${TARGET[kind]}: ${errors.join(', ')} → ${new URL(url).host}`;
      return null;
    } catch (error) {
      await fs.rm(dest, { force: true });
      errors.push(`${new URL(url).host}: ${error.message}`);
    }
  }
  throw new Error(`${TARGET[kind]}: ${errors.join(', ') || 'истекло время загрузки'}`);
}

async function readSelection(root) {
  try {
    return JSON.parse(await fs.readFile(path.join(root, 'active.json'), 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
    return {};
  }
}

async function selectGeo(root) {
  const { current, previous } = await readSelection(root) || {};
  for (const entry of [current, previous]) {
    if (!SLOT.test(entry?.slot || '') || !validManifest(entry.manifest)) continue;
    const dir = path.join(root, entry.slot);
    try {
      await validateGeo(dir, null, entry.manifest);
      return { ...entry, dir, version: entry.manifest.version, reason: entry === previous
        ? 'Активный комплект повреждён. Работает предыдущий.' : entry.reason };
    } catch {
      // A damaged generation is never handed to the core.
    }
  }
  return null;
}

async function install(root, binPath, stage, options = {}) {
  await fs.mkdir(root, { recursive: true });
  const slot = randomUUID();
  const temp = await fs.mkdtemp(path.join(root, '.staging-'));
  const dest = path.join(root, slot);
  const marker = path.join(root, `.${slot}.json`);
  let published = false;
  try {
    const reason = await stage(temp);
    const manifest = options.manifest || MANIFEST;
    await validateGeo(temp, binPath, manifest);
    const old = await selectGeo(root);
    const previous = old && { slot: old.slot, updatedAt: old.updatedAt, reason: old.reason, manifest: old.manifest };
    const current = { slot, updatedAt: Date.now(), reason, manifest };
    const selection = { current, previous };
    const prior = await readSelection(root) || {};
    await fs.rename(temp, dest);
    await fs.writeFile(marker, JSON.stringify(selection), { flag: 'wx' });
    await fs.rename(marker, path.join(root, 'active.json'));
    published = true;
    const obsolete = [prior.current?.slot, prior.previous?.slot].filter((value) =>
      SLOT.test(value || '') && value !== previous?.slot && path.join(root, value) !== options.inUse);
    await Promise.allSettled(obsolete.map((value) => fs.rm(path.join(root, value), { recursive: true, force: true })));
    return { ...current, dir: dest, version: manifest.version };
  } finally {
    await Promise.allSettled([
      fs.rm(temp, { recursive: true, force: true }), fs.rm(marker, { force: true }),
      ...(!published ? [fs.rm(dest, { recursive: true, force: true })] : []),
    ]);
  }
}

function updateGeo(dir, fetchImpl = fetch, options = {}) {
  const deadline = AbortSignal.timeout(DOWNLOAD_TIMEOUT);
  return install(dir, options.binPath, async (stage) => {
    const results = await Promise.allSettled(KINDS.map((kind) => downloadFile(stage, kind, fetchImpl, deadline, options.manifest || MANIFEST)));
    const failures = results.filter((result) => result.status === 'rejected');
    if (failures.length) throw new Error(failures.map((result) => result.reason.message).join(' / '));
    return results.map((result) => result.value).filter(Boolean).join(' / ') || null;
  }, options);
}

function manifestRequestError(response, now = Date.now()) {
  const status = response.status;
  const retry = response.headers?.get('retry-after')?.trim();
  const exhausted = response.headers?.get('x-ratelimit-remaining') === '0';
  const limited = status === 429 || status === 403 && (exhausted || Boolean(retry));
  if (!limited) return new Error(status === 403
    ? 'GitHub отклонил запрос манифеста геобаз (HTTP 403)'
    : `Не удалось получить манифест геобаз (HTTP ${status})`);

  const retryAt = retry && /^\d+$/.test(retry) ? now + Number(retry) * 1000 : Date.parse(retry || '');
  const reset = Number(response.headers?.get('x-ratelimit-reset')) * 1000;
  const delayUntil = Math.max(now + 60_000, Number.isFinite(retryAt) ? retryAt : 0,
    exhausted && Number.isFinite(reset) ? reset : 0);
  return Object.assign(new Error(manifestRetryMessage(delayUntil)), { retryAt: delayUntil });
}

function manifestRetryMessage(retryAt) {
  return `GitHub временно ограничил проверку геобаз. Повторите после ${new Date(retryAt).toLocaleString('ru-RU', { hour12: false })}.`;
}

// Trust the publisher's immutable revision on GitHub, never a checksum from the asset mirror.
async function latestManifest(fetchImpl, current) {
  const signal = AbortSignal.timeout(12000);
  const get = async (url, stage, parse) => {
    const host = new URL(url).hostname;
    const checkedAt = Date.now();
    let response;
    try {
      response = await fetchImpl(url, { signal, cache: 'no-store', redirect: 'error' });
    } catch (cause) {
      const code = String(cause?.message || '').match(/(?:net::)?ERR_[A-Z0-9_]{1,70}/)?.[0];
      const reason = signal.aborted ? 'timeout' : 'network';
      throw Object.assign(new Error(reason === 'timeout' ? 'Истекло время запроса манифеста геобаз' : 'Ошибка сети при проверке манифеста геобаз', { cause }),
        { geoDiagnostic: { stage, host, checkedAt, reason, code } });
    }
    if (!response.ok) {
      response.body?.cancel().catch(() => {});
      const error = manifestRequestError(response, checkedAt);
      const remaining = response.headers?.get('x-ratelimit-remaining')?.trim();
      const reason = error.retryAt ? 'rate-limit' : response.status === 403 ? 'denied' : 'http';
      error.geoDiagnostic = { stage, host, checkedAt, reason, status: response.status, retryAt: error.retryAt,
        remaining: remaining && /^\d{1,9}$/.test(remaining) ? Number(remaining) : undefined };
      throw error;
    }
    try {
      return await parse(response);
    } catch (cause) {
      const timedOut = signal.aborted;
      throw Object.assign(new Error(timedOut ? 'Истекло время запроса манифеста геобаз' : 'GitHub вернул неверный формат манифеста геобаз', { cause }),
        { geoDiagnostic: { stage, host, checkedAt, reason: timedOut ? 'timeout' : 'invalid', status: response.status } });
    }
  };
  const version = await get(`https://github.com/${REPO}.git/info/refs?service=git-upload-pack`, 'revision',
    (response) => releaseRevision(response, signal));
  if (current?.version === version) return current;
  if (MANIFEST.version === version) return MANIFEST;
  const hashes = await Promise.all(KINDS.map(async (kind) => {
    const url = `https://raw.githubusercontent.com/${REPO}/${version}/${kind}.dat.sha256sum`;
    const hash = await get(url, kind, async (response) => {
      const value = (await response.text()).trim().split(/\s+/)[0];
      if (!/^[a-f0-9]{64}$/i.test(value || '')) throw new Error('Неверная контрольная сумма');
      return value;
    });
    return [kind, hash];
  }));
  const manifest = { version, sha256: Object.fromEntries(hashes) };
  if (!validManifest(manifest)) throw new Error('Неверные контрольные суммы геобаз');
  return manifest;
}

function installBundledGeo(dir, bundled, options = {}) {
  return install(dir, options.binPath, async (stage) => {
    for (const file of Object.values(TARGET)) await fs.copyFile(path.join(bundled, file), path.join(stage, file));
    return options.reason || 'Использован комплект из установщика';
  }, options);
}

/** Убирает из nameserver-policy категории, которых нет в базе (иначе ядро не загрузит конфиг). */
function filterNameserverPolicy(policy, geosite) {
  if (!policy || !geosite) return policy;
  const out = {};
  for (const [key, value] of Object.entries(policy)) {
    const m = /^geosite:(.+)$/i.exec(key);
    if (!m) {
      out[key] = value;
      continue;
    }
    const codes = m[1].split(',').filter((code) => geosite.has(code.trim().toLowerCase()));
    if (codes.length) out[`geosite:${codes.join(',')}`] = value;
  }
  return out;
}

module.exports = { updateGeo, filterNameserverPolicy, installBundledGeo, selectGeo, validateGeo, latestManifest, manifestRequestError, manifestRetryMessage, GEO_MIRRORS, TARGET, MANIFEST };

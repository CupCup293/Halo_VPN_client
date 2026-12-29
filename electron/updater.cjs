// Обновление Halo: проверка релизов на GitHub, загрузка установщика со сверкой SHA-256 и запуск тихой установки.
// Релизы публикует .github/workflows/release.yml: Halo-Setup-<версия>.exe и Halo-Setup-<версия>.exe.sha256.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { EventEmitter } = require('node:events');
const { once } = require('node:events');
const { Readable, Transform, Writable } = require('node:stream');
const { pipeline } = require('node:stream/promises');

const CHECK_TIMEOUT = 15000;
const DOWNLOAD_TIMEOUT = 15 * 60 * 1000;
const MAX_INSTALLER = 500 * 1024 * 1024;
const MAX_RELEASE_METADATA = 2 * 1024 * 1024;
const MAX_CHECKSUM_METADATA = 8192;

class UpdateIssue extends Error {
  constructor(code, message, httpStatus) {
    super(message);
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

function cancelBody(response) {
  response.body?.cancel().catch(() => {});
}

async function readMetadata(response, limit, signal, issue) {
  if (!response.body || Number(response.headers.get('content-length')) > limit) {
    cancelBody(response);
    throw issue;
  }
  const chunks = [];
  let bytes = 0;
  // Some adapters don't enforce the fetch deadline after the response headers arrive.
  await pipeline(Readable.fromWeb(response.body), new Writable({
    write(chunk, _encoding, done) {
      bytes += chunk.length;
      if (bytes > limit) return done(issue);
      chunks.push(chunk);
      done();
    },
  }), { signal });
  return Buffer.concat(chunks, bytes).toString('utf8');
}

function httpIssue(response) {
  const status = response.status;
  const remaining = response.headers?.get('x-ratelimit-remaining');
  const retryAfter = response.headers?.get('retry-after');
  cancelBody(response);
  if (status === 429 || (status === 403 && (remaining === '0' || retryAfter))) {
    return new UpdateIssue('HTTP_RATE_LIMIT', `GitHub ограничил частоту запросов (HTTP ${status}). Попробуйте позже.`, status);
  }
  if (status === 403 || status === 451) {
    return new UpdateIssue(`HTTP_${status}`, `Доступ к запросу отклонён (HTTP ${status}).`, status);
  }
  if (status === 404) {
    return new UpdateIssue('HTTP_404', 'GitHub не нашёл релиз или файл (HTTP 404).', status);
  }
  if (status === 407) {
    return new UpdateIssue('HTTP_407', 'Прокси требует аутентификации (HTTP 407).', status);
  }
  return new UpdateIssue(`HTTP_${status}`, `Сервер ответил HTTP ${status}.`, status);
}

function reportIssue(error, phase) {
  if (error instanceof UpdateIssue) {
    const { code, message, httpStatus } = error;
    return { message, diagnostic: { phase, code, ...(httpStatus ? { httpStatus } : {}) } };
  }
  if (error?.name === 'TimeoutError') {
    return { message: 'Время ожидания истекло.', diagnostic: { phase, code: 'TIMEOUT' } };
  }
  if (error?.name === 'AbortError') {
    return { message: 'Запрос прерван.', diagnostic: { phase, code: 'ABORTED' } };
  }
  // Electron often includes the URL in exception messages, and fs includes local filenames.
  // Surface only a conventional error code, never the raw exception text.
  const safeCode = (value) => typeof value === 'string' && /^(?:E[A-Z0-9_]{2,39}|UND_ERR_[A-Z0-9_]+)$/.test(value) ? value : null;
  const code = safeCode(error?.cause?.code) || safeCode(error?.code)
    || /net::(ERR_[A-Z0-9_]{1,35})\b/.exec(String(error?.message || ''))?.[1]
    || (error instanceof SyntaxError ? 'INVALID_RESPONSE' : 'UNEXPECTED');
  const problem = {
    EACCES: 'Нет доступа к файлу.',
    EPERM: 'Windows запретила операцию.',
    EBUSY: 'Файл занят другой программой.',
    ENOSPC: 'Недостаточно места на диске.',
    INVALID_RESPONSE: 'Ответ сервера не удалось разобрать.',
  }[code] || (phase === 'launch' ? 'Не удалось создать процесс установщика (spawn).' : 'Операция не выполнена.');
  return { message: `${problem} (${phase === 'launch' ? 'spawn: ' : ''}${code})`, diagnostic: { phase, code } };
}

/** «v1.6.0» → [1, 6, 0]; суффиксы вроде -beta отбрасываются. null — не версия. */
function parseVersion(text) {
  const m = /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:[-+][0-9A-Za-z.-]+)?$/.exec(String(text || '').trim());
  const parts = m?.slice(1).map(Number);
  return parts?.every(Number.isSafeInteger) ? parts : null;
}

/** >0, если a новее b; 0 — одинаковые; null — одна из версий не разобрана. */
function compareVersions(a, b) {
  const x = parseVersion(a);
  const y = parseVersion(b);
  if (!x || !y) return null;
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i];
  return 0;
}

/** «owner/repo» из поля repository в package.json (строка или { url }). */
function repoFromPackage(pkg) {
  const raw = typeof pkg?.repository === 'string' ? pkg.repository : pkg?.repository?.url;
  const m = /github(?:\.com[/:]|:)([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/i.exec(String(raw || ''));
  return m ? `${m[1]}/${m[2]}` : null;
}

/** Первая строка файла .sha256 («<hex>  <имя>») → hex в нижнем регистре. */
function parseSha256(text) {
  const m = /^\s*([a-f\d]{64})\b/i.exec(String(text || ''));
  return m ? m[1].toLowerCase() : null;
}

/**
 * Из ответа GitHub /releases/latest — то, что нужно Halo, или null, если релиз не подходит.
 * offline — установлена Offline-версия (со списками блокировок внутри): обновляемся ею же.
 */
function releaseInfo(release, { offline = false } = {}) {
  if (!release || release.draft || release.prerelease) return null;
  const tag = String(release.tag_name || '').trim();
  if (!/^v?\d+\.\d+\.\d+$/.test(tag)) return null;
  const version = parseVersion(tag)?.join('.');
  if (!version) return null;
  const assets = Array.isArray(release.assets) ? release.assets.filter((asset) => asset && typeof asset === 'object') : [];
  const file = `Halo-Setup-${version}${offline ? '-Offline' : ''}.exe`;
  const installer = assets.find((a) => a.name === file);
  const checksum = assets.find((a) => a.name === `${file}.sha256`);
  return {
    version,
    notes: String(release.body || '').trim().slice(0, 4000),
    page: String(release.html_url || ''),
    publishedAt: Date.parse(release.published_at) || 0,
    installer: installer ? { name: installer.name, url: installer.browser_download_url, size: Number(installer.size) || 0 } : null,
    checksumUrl: checksum?.browser_download_url || null,
  };
}

// The public latest-release permalink is not the REST API. Never follow a version from HTML
// or a different repository: accept only GitHub's canonical stable tag redirect.
async function publicRelease(doFetch, repo, current, { offline, canInstall, signal }) {
  const base = `https://github.com/${repo}/releases`;
  const latestUrl = `${base}/latest`;
  let final;
  if (typeof doFetch.releaseRedirect === 'function') {
    // Electron's native redirect event gives a real Location even if the
    // Fetch Response.url is empty. Do not follow or trust a foreign target.
    const response = await doFetch.releaseRedirect(latestUrl, { signal });
    if (response.status >= 400) throw httpIssue(response);
    if ([301, 302, 303, 307, 308].includes(response.status)) final = response.location;
  } else {
    const response = await doFetch(latestUrl, { method: 'HEAD', signal, redirect: 'follow', cache: 'no-store' });
    if (!response.ok) throw httpIssue(response);
    cancelBody(response);
    final = response.url;
  }
  const prefix = `${base}/tag/`;
  const tag = typeof final === 'string' && final.startsWith(prefix) ? final.slice(prefix.length) : '';
  if (!/^v?\d+\.\d+\.\d+$/.test(tag)) throw new UpdateIssue('INVALID_RELEASE', 'GitHub не вернул адрес стабильного релиза.');
  const version = parseVersion(tag)?.join('.');
  if (!version) throw new UpdateIssue('INVALID_VERSION', 'GitHub вернул некорректный номер версии.');
  const info = { version, page: final, notes: '', publishedAt: 0, installer: null, checksumUrl: null };
  if (!canInstall || compareVersions(version, current) <= 0) return info;
  const name = `Halo-Setup-${version}${offline ? '-Offline' : ''}.exe`;
  const url = `${base}/download/${tag}/${name}`;
  const checksumUrl = `${url}.sha256`;
  const files = await Promise.all([url, checksumUrl].map(async (asset) => {
    const result = await doFetch(asset, { method: 'HEAD', signal, redirect: 'follow', cache: 'no-store' });
    cancelBody(result);
    return result;
  }));
  if (files.every((file) => file.ok)) {
    info.installer = { name, url, size: Number(files[0].headers.get('content-length')) || 0 };
    info.checksumUrl = checksumUrl;
  }
  return info;
}

/**
 * Состояние для интерфейса: { status, current, latest?, notes?, page?, progress?, error?, checkedAt?, diagnostic? }
 * status: idle | checking | latest | available | downloading | ready | error
 */
class Updater extends EventEmitter {
  /**
   * @param {object} o
   * @param {string} o.currentVersion
   * @param {string|null} o.repo        «owner/repo»
   * @param {string} o.downloadDir      куда класть установщик
   * @param {() => Promise<typeof fetch>} o.getFetch  fetch, который сейчас нужно использовать (напрямую или через VPN)
   * @param {boolean} o.canInstall      установка возможна (собранная версия под Windows)
   */
  constructor({ currentVersion, repo, downloadDir, getFetch, canInstall, offline = false, officialAssets = false }) {
    super();
    this.offline = offline;
    this.repo = repo;
    this.downloadDir = downloadDir;
    this.getFetch = getFetch;
    this.canInstall = canInstall;
    this.officialAssets = officialAssets;
    this.state = { status: 'idle', current: currentVersion, canInstall };
    this.release = null;
    this.file = null;
    this.expectedSha256 = null;
    this.checking = null;
    this.apiRetryAt = 0;
    this.downloading = null;
  }

  set(patch) {
    this.state = { ...this.state, ...patch };
    this.emit('state', this.state);
  }

  check({ refreshReady = false } = {}) {
    if (this.checking) return this.checking;
    if (this.downloading || (!refreshReady && this.state.status === 'ready')) return Promise.resolve(this.state);
    this.checking = this.doCheck().finally(() => { this.checking = null; });
    return this.checking;
  }

  async doCheck() {
    const ready = this.state.status === 'ready' ? { state: this.state, release: this.release } : null;
    this.release = null;
    this.set({ status: 'checking', error: undefined, diagnostic: undefined, latest: undefined,
      notes: undefined, page: undefined, publishedAt: undefined, canInstall: false, progress: undefined });
    const signal = AbortSignal.timeout(CHECK_TIMEOUT);
    try {
      if (!this.repo) throw new UpdateIssue('MISSING_REPOSITORY', 'Не указан репозиторий для обновлений.');
      const doFetch = await this.getFetch();
      let info;
      const fromPublicRelease = () => publicRelease(doFetch, this.repo, this.state.current,
        { offline: this.offline, canInstall: this.canInstall, signal });
      if (Date.now() < this.apiRetryAt) {
        info = await fromPublicRelease();
      } else {
        const res = await doFetch(`https://api.github.com/repos/${this.repo}/releases/latest`, {
          headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Halo-VPN-Updater' },
          signal,
          cache: 'no-store',
        });
        if (res.ok) {
          const issue = new UpdateIssue('INVALID_RELEASE', 'GitHub вернул некорректные сведения о релизе.');
          const text = await readMetadata(res, MAX_RELEASE_METADATA, signal, issue);
          let payload;
          try { payload = JSON.parse(text); } catch { throw issue; }
          info = releaseInfo(payload, { offline: this.offline });
          if (info && this.officialAssets) {
            const base = `https://github.com/${this.repo}/releases`;
            const tag = payload.tag_name.trim();
            info.page = `${base}/tag/${tag}`;
            const asset = info.installer && `${base}/download/${tag}/${info.installer.name}`;
            if (!asset || info.installer.url !== asset || info.checksumUrl !== `${asset}.sha256`) {
              info.installer = null;
              info.checksumUrl = null;
            }
          }
        } else {
          const problem = httpIssue(res);
          // Only a confirmed exhausted REST quota. A rejection or a Retry-After still stops the check.
          if (problem.code !== 'HTTP_RATE_LIMIT' || res.headers.get('x-ratelimit-remaining') !== '0' ||
              res.headers.get('retry-after')) throw problem;
          const reset = Number(res.headers.get('x-ratelimit-reset')) * 1000;
          this.apiRetryAt = Math.max(Date.now() + 60000, Number.isFinite(reset) ? reset : 0);
          info = await fromPublicRelease();
        }
      }
      if (!info) throw new UpdateIssue('INVALID_RELEASE', 'GitHub не вернул сведения о стабильном релизе.');
      const comparison = compareVersions(info.version, this.state.current);
      if (comparison === null) throw new UpdateIssue('INVALID_VERSION', 'Не удалось определить установленную версию.');
      // A scheduled recheck may supersede a deferred update. Reuse an unchanged
      // installer only for the same release and edition. Launch still verifies SHA-256.
      if (ready && comparison > 0 && ready.state.latest === info.version && info.installer?.url &&
          ready.release?.installer?.url === info.installer.url && info.checksumUrl === ready.release.checksumUrl) {
        this.release = info;
        this.set({ ...ready.state, checkedAt: Date.now() });
        return this.state;
      }
      this.release = comparison > 0 ? info : null;
      this.set(comparison > 0
        ? { status: 'available', latest: info.version, notes: info.notes, page: info.page, publishedAt: info.publishedAt, checkedAt: Date.now(),
            canInstall: Boolean(this.canInstall && info.installer?.url && info.checksumUrl) }
        : { status: 'latest', latest: info.version, checkedAt: Date.now() });
      return this.state;
    } catch (error) {
      if (ready) {
        this.release = ready.release;
        this.set(ready.state);
        throw error;
      }
      const details = reportIssue(signal.aborted ? signal.reason : error, 'check');
      this.set({ status: 'error', error: `Не удалось проверить обновления: ${details.message}`, diagnostic: details.diagnostic, checkedAt: Date.now() });
      throw new Error(this.state.error);
    }
  }

  download() {
    if (this.downloading) return this.downloading;
    if (this.checking) return this.checking.then(() => this.download());
    if (this.state.status === 'ready') return Promise.resolve(this.state);
    const release = this.release;
    if (!release) return Promise.reject(new Error('Нет доступного обновления'));
    if (!this.canInstall) return Promise.reject(new Error('Автоустановка доступна только в установленной версии для Windows'));
    if (!release.installer?.url || !release.checksumUrl) return Promise.reject(new Error('В релизе нет установщика или контрольной суммы'));
    this.downloading = this.doDownload(release).finally(() => { this.downloading = null; });
    return this.downloading;
  }

  async doDownload(release) {
    const target = path.join(this.downloadDir, release.installer.name);
    const partial = `${target}.part`;
    this.set({ status: 'downloading', progress: 0, error: undefined, diagnostic: undefined });
    let phase = 'checksum';
    let signal = AbortSignal.timeout(CHECK_TIMEOUT);
    try {
      const doFetch = await this.getFetch();
      const sumRes = await doFetch(release.checksumUrl, { signal, cache: 'no-store' });
      if (!sumRes.ok) throw httpIssue(sumRes);
      const invalid = new UpdateIssue('INVALID_CHECKSUM', 'файл контрольной суммы повреждён');
      const expected = parseNamedChecksum(await readMetadata(sumRes, MAX_CHECKSUM_METADATA, signal, invalid),
        this.officialAssets ? release.installer.name : undefined);
      if (!expected) throw invalid;
      phase = 'file';
      signal = undefined;

      fs.mkdirSync(this.downloadDir, { recursive: true, mode: 0o700 });
      if (await matchesInstaller(target, expected)) {
        this.file = target;
        this.expectedSha256 = expected;
        this.set({ status: 'ready', progress: 1 });
        return this.state;
      }
      // Clean stale partial files before opening the response. A blocked path
      // must not leave the HTTP response streaming into an unread socket.
      if (fs.existsSync(partial)) {
        if (fs.lstatSync(partial).isDirectory()) throw new UpdateIssue('EISDIR', 'путь временного файла занят каталогом (EISDIR)');
        fs.unlinkSync(partial);
      }
      phase = 'download';
      signal = AbortSignal.timeout(DOWNLOAD_TIMEOUT);
      const res = await doFetch(release.installer.url, { signal, cache: 'no-store' });
      if (!res.ok) throw httpIssue(res);
      if (!res.body) throw new UpdateIssue('EMPTY_DOWNLOAD', 'сервер не прислал файл установщика');
      const total = Number(res.headers.get('content-length')) || release.installer.size || 0;
      if (total > MAX_INSTALLER) {
        cancelBody(res);
        throw new UpdateIssue('INSTALLER_TOO_LARGE', 'установщик слишком большой');
      }
      const hash = crypto.createHash('sha256');
      let received = 0;
      let lastEmit = 0;
      const verifyChunk = new Transform({
        transform: (chunk, _encoding, done) => {
          received += chunk.length;
          if (received > MAX_INSTALLER) return done(new UpdateIssue('INSTALLER_TOO_LARGE', 'установщик слишком большой'));
          hash.update(chunk);
          if (total && Date.now() - lastEmit > 250) {
            lastEmit = Date.now();
            this.set({ progress: Math.min(0.99, received / total) });
          }
          done(null, chunk);
        },
      });
      // Enforce the same deadline while reading the body, even if the fetch adapter only aborts headers.
      await pipeline(Readable.fromWeb(res.body), verifyChunk, fs.createWriteStream(partial, { flags: 'wx', mode: 0o600 }), { signal });
      signal = undefined;
      phase = 'verify';
      if (!received || hash.digest('hex') !== expected) throw new UpdateIssue('CHECKSUM_MISMATCH', 'контрольная сумма не совпала, файл повреждён');
      phase = 'file';
      fs.renameSync(partial, target);
      this.file = target;
      this.expectedSha256 = expected;
      this.set({ status: 'ready', progress: 1 });
      return this.state;
    } catch (error) {
      try { fs.rmSync(partial, { force: true }); } catch { /* сохраняем причину ошибки записи */ }
      if (phase === 'download' && /^(?:open|write|fsync|fstat)$/.test(error?.syscall || '')) phase = 'file';
      const stage = { checksum: 'контрольная сумма', file: 'локальный файл', download: 'установщик', verify: 'сверка SHA-256' }[phase];
      const details = reportIssue(signal?.aborted ? signal.reason : error, phase);
      this.set({ status: 'error', progress: undefined, error: `Не удалось скачать обновление (${stage}): ${details.message}`, diagnostic: details.diagnostic });
      throw new Error(this.state.error);
    }
  }

  /** Запускает установщик NSIS в тихом режиме; после установки он сам запустит Halo (--force-run). */
  async launchInstaller() {
    if (this.state.status !== 'ready' || !this.file || !this.expectedSha256) throw new Error('Сначала скачайте обновление');
    const file = this.file;
    if (!(await matchesInstaller(file, this.expectedSha256))) {
      this.file = null;
      this.expectedSha256 = null;
      const error = 'Установщик изменился или недоступен. Скачайте обновление заново.';
      this.set({ status: 'error', error, progress: undefined, diagnostic: { phase: 'launch', code: 'INSTALLER_CHANGED' } });
      throw new Error(error);
    }
    try {
      const child = spawn(file, ['/S', '--updated', '--force-run'], { detached: true, stdio: 'ignore', windowsHide: true });
      await once(child, 'spawn');
      child.unref();
      if (this.state.diagnostic) this.set({ error: undefined, diagnostic: undefined });
    } catch (error) {
      const details = reportIssue(error, 'launch');
      this.set({ error: `Не удалось запустить обновление: ${details.message}`, diagnostic: details.diagnostic });
      throw new Error(this.state.error);
    }
  }

  /** Keep a bounded cache; a new download still fetches and verifies the official SHA-256. */
  cleanup() {
    // Cleanup is run on startup, never while a partial download is being written.
    let entries;
    try { entries = fs.readdirSync(this.downloadDir, { withFileTypes: true }); }
    catch { return; }
    const newest = new Map();
    const remove = (file) => { try { fs.rmSync(file, { force: true }); } catch { /* retry on next startup */ } };
    for (const entry of entries) {
      if (!entry.isFile() || !/^Halo-Setup-.*\.exe(\.part)?$/.test(entry.name)) continue;
      const file = path.join(this.downloadDir, entry.name);
      if (file === this.file) continue;
      const match = /^Halo-Setup-(\d+\.\d+\.\d+)(-Offline)?\.exe$/.exec(entry.name);
      let stat;
      try { stat = fs.lstatSync(file); } catch { continue; }
      if (!match || !stat.isFile() || !(compareVersions(match[1], this.state.current) > 0) ||
          stat.size <= 0 || stat.size > MAX_INSTALLER) {
        remove(file);
        continue;
      }
      const edition = match[2] || '';
      const older = newest.get(edition);
      if (!older || compareVersions(match[1], older.version) > 0) {
        if (older) remove(older.file);
        newest.set(edition, { file, version: match[1] });
      } else {
        remove(file);
      }
    }
  }
}

async function matchesInstaller(file, expected) {
  try {
    const stat = await fs.promises.lstat(file);
    if (!stat.isFile() || stat.size <= 0 || stat.size > MAX_INSTALLER) return false;
    const hash = crypto.createHash('sha256');
    let bytes = 0;
    for await (const chunk of fs.createReadStream(file)) {
      bytes += chunk.length;
      if (bytes > MAX_INSTALLER) return false;
      hash.update(chunk);
    }
    return hash.digest('hex') === expected;
  } catch {
    return false;
  }
}

function parseNamedChecksum(text, name) {
  const digest = parseSha256(text);
  if (!digest || !name) return digest;
  const fields = text.trim().split(/\s+/);
  return fields.length === 2 && fields[1].replace(/^\*/, '') === name ? digest : null;
}

module.exports = { Updater, parseVersion, compareVersions, repoFromPackage, parseSha256, releaseInfo,
  parseNamedChecksum, matchesInstaller, readMetadata, MAX_INSTALLER, MAX_CHECKSUM_METADATA };

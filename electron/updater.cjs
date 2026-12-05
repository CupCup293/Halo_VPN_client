// Обновление Halo: проверка релизов на GitHub, загрузка установщика со сверкой SHA-256 и запуск тихой установки.
// Релизы публикует .github/workflows/windows-release.yml: Halo-Setup-<версия>.exe и Halo-Setup-<версия>.exe.sha256.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { EventEmitter } = require('node:events');
const { once } = require('node:events');
const { Readable, Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');

const CHECK_TIMEOUT = 15000;
const DOWNLOAD_TIMEOUT = 15 * 60 * 1000;
const MAX_INSTALLER = 500 * 1024 * 1024;

/** «v1.6.0» → [1, 6, 0]; суффиксы вроде -beta отбрасываются. null — не версия. */
function parseVersion(text) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)/.exec(String(text || '').trim());
  return m ? m.slice(1).map(Number) : null;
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
  const version = parseVersion(release.tag_name)?.join('.');
  if (!version) return null;
  const assets = Array.isArray(release.assets) ? release.assets : [];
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

/**
 * Состояние для интерфейса: { status, current, latest?, notes?, page?, progress?, error?, checkedAt? }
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
  constructor({ currentVersion, repo, downloadDir, getFetch, canInstall, offline = false }) {
    super();
    this.offline = offline;
    this.repo = repo;
    this.downloadDir = downloadDir;
    this.getFetch = getFetch;
    this.canInstall = canInstall;
    this.state = { status: 'idle', current: currentVersion, canInstall };
    this.release = null;
    this.file = null;
    this.expectedSha256 = null;
    this.checking = null;
    this.downloading = null;
  }

  set(patch) {
    this.state = { ...this.state, ...patch };
    this.emit('state', this.state);
  }

  check() {
    if (this.checking) return this.checking;
    if (this.downloading || this.state.status === 'ready') return Promise.resolve(this.state);
    this.checking = this.doCheck().finally(() => { this.checking = null; });
    return this.checking;
  }

  async doCheck() {
    if (!this.repo) throw new Error('Не указан репозиторий для обновлений');
    this.set({ status: 'checking', error: undefined });
    try {
      const doFetch = await this.getFetch();
      const res = await doFetch(`https://api.github.com/repos/${this.repo}/releases/latest`, {
        headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Halo-VPN-Updater' },
        signal: AbortSignal.timeout(CHECK_TIMEOUT),
        cache: 'no-store',
      });
      if (res.status === 404) {
        this.release = null;
        this.set({ status: 'latest', latest: this.state.current, checkedAt: Date.now() });
        return this.state;
      }
      if (!res.ok) throw new Error(res.status === 403 ? 'GitHub временно ограничил запросы, попробуйте позже' : `GitHub ответил ${res.status}`);
      const info = releaseInfo(await res.json(), { offline: this.offline });
      const newer = info && compareVersions(info.version, this.state.current) > 0;
      this.release = newer ? info : null;
      this.set(newer
        ? { status: 'available', latest: info.version, notes: info.notes, page: info.page, publishedAt: info.publishedAt, checkedAt: Date.now(),
            canInstall: Boolean(this.canInstall && info.installer?.url && info.checksumUrl) }
        : { status: 'latest', latest: info?.version || this.state.current, notes: undefined, checkedAt: Date.now() });
      return this.state;
    } catch (error) {
      const message = error.name === 'TimeoutError' ? 'GitHub не ответил вовремя' : error.message;
      this.set({ status: 'error', error: `Не удалось проверить обновления: ${message}`, checkedAt: Date.now() });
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
    this.set({ status: 'downloading', progress: 0, error: undefined });
    try {
      const doFetch = await this.getFetch();
      const sumRes = await doFetch(release.checksumUrl, { signal: AbortSignal.timeout(CHECK_TIMEOUT), cache: 'no-store' });
      if (!sumRes.ok) throw new Error(`контрольная сумма недоступна (${sumRes.status})`);
      const expected = parseSha256(await sumRes.text());
      if (!expected) throw new Error('файл контрольной суммы повреждён');

      fs.mkdirSync(this.downloadDir, { recursive: true });
      if (await matchesInstaller(target, expected)) {
        this.file = target;
        this.expectedSha256 = expected;
        this.set({ status: 'ready', progress: 1 });
        return this.state;
      }
      const res = await doFetch(release.installer.url, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT), cache: 'no-store' });
      if (!res.ok || !res.body) throw new Error(`сервер ответил ${res.status}`);
      const total = Number(res.headers.get('content-length')) || release.installer.size || 0;
      if (total > MAX_INSTALLER) throw new Error('установщик слишком большой');
      const hash = crypto.createHash('sha256');
      let received = 0;
      let lastEmit = 0;
      const verifyChunk = new Transform({
        transform: (chunk, _encoding, done) => {
          received += chunk.length;
          if (received > MAX_INSTALLER) return done(new Error('установщик слишком большой'));
          hash.update(chunk);
          if (total && Date.now() - lastEmit > 250) {
            lastEmit = Date.now();
            this.set({ progress: Math.min(0.99, received / total) });
          }
          done(null, chunk);
        },
      });
      await pipeline(Readable.fromWeb(res.body), verifyChunk, fs.createWriteStream(partial));
      if (hash.digest('hex') !== expected) throw new Error('контрольная сумма не совпала, файл повреждён');
      fs.renameSync(partial, target);
      this.file = target;
      this.expectedSha256 = expected;
      this.set({ status: 'ready', progress: 1 });
      return this.state;
    } catch (error) {
      try { fs.rmSync(partial, { force: true }); } catch { /* сохраняем причину ошибки записи */ }
      const message = error.name === 'TimeoutError' ? 'загрузка заняла слишком много времени' : error.message;
      this.set({ status: 'error', progress: undefined, error: `Не удалось скачать обновление: ${message}` });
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
      this.set({ status: 'error', error, progress: undefined });
      throw new Error(error);
    }
    const child = spawn(file, ['/S', '--updated', '--force-run'], { detached: true, stdio: 'ignore', windowsHide: true });
    await once(child, 'spawn');
    child.unref();
  }

  /** Удаляет старые установщики, кроме того, что готов к установке. */
  cleanup() {
    try {
      for (const name of fs.readdirSync(this.downloadDir)) {
        const file = path.join(this.downloadDir, name);
        if (file !== this.file && /^Halo-Setup-.*\.exe(\.part)?$/.test(name)) fs.rmSync(file, { force: true });
      }
    } catch {
      /* папки ещё нет */
    }
  }
}

async function matchesInstaller(file, expected) {
  try {
    const stat = await fs.promises.stat(file);
    if (!stat.isFile() || stat.size > MAX_INSTALLER) return false;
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

module.exports = { Updater, parseVersion, compareVersions, repoFromPackage, parseSha256, releaseInfo };

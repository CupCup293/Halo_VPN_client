// A full, locally retained rollback kit for packaged Windows installations.
// It never launches a downgrade or restores user settings without the user.
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { Readable, Transform } = require('node:stream');
const { createWriteStream } = require('node:fs');
const { pipeline } = require('node:stream/promises');
const { compareVersions, matchesInstaller, parseNamedChecksum, readMetadata,
  MAX_INSTALLER, MAX_CHECKSUM_METADATA } = require('./updater.cjs');

const NAME = 'recovery';
const MAX_RECORD = 4096;
const FILES = 'README.txt';
const installerName = (version, offline) => `Halo-Setup-${version}${offline ? '-Offline' : ''}.exe`;
const validVersion = (version) => typeof version === 'string' && /^\d+\.\d+\.\d+$/.test(version) &&
  compareVersions(version, version) === 0;
const validRepo = (repo) => typeof repo === 'string' && /^[\w.-]+\/[\w.-]+$/.test(repo);
const folderFor = (root, version, offline) => path.join(root, NAME, `${version}${offline ? '-Offline' : ''}`);

async function recoveryInfo(root, current, offline) {
  if (!validVersion(current)) return null;
  let latest = null;
  const base = path.join(root, NAME);
  let entries;
  try { entries = await fs.readdir(base, { withFileTypes: true }); }
  catch { return null; }
  for (const entry of entries) {
    const m = /^(\d+\.\d+\.\d+)(-Offline)?$/.exec(entry.name);
    if (!entry.isDirectory() || !m || !validVersion(m[1]) || !!m[2] !== offline || compareVersions(current, m[1]) <= 0) continue;
    const directory = folderFor(root, m[1], offline);
    try {
      const file = path.join(directory, 'release.json');
      const stat = await fs.lstat(file);
      if (!stat.isFile() || stat.size > MAX_RECORD) continue;
      const record = JSON.parse(await fs.readFile(file, 'utf8'));
      if (record.version !== m[1] || !/^[a-f0-9]{64}$/.test(record.sha256) ||
          record.file !== installerName(record.version, offline)) continue;
      const [installer, backup] = await Promise.all([
        fs.lstat(path.join(directory, record.file)), fs.lstat(path.join(directory, 'halo-state.backup.json')),
      ]);
      if (!installer.isFile() || installer.size < 1 || installer.size !== record.size || !backup.isFile() || !backup.size) continue;
      if (!latest || compareVersions(record.version, latest.version) > 0) latest = { ...record, directory };
    } catch { /* An incomplete kit is never offered. */ }
  }
  return latest;
}

function recoveryProblem(message) {
  return Object.assign(new Error(message), { safeMessage: message });
}

async function prepareUpdateRecovery({ root, repo, current, offline, getFetch, saveSettings, progress = () => {} }) {
  if (!validRepo(repo) || !validVersion(current)) throw recoveryProblem('Не удалось определить прежний выпуск Halo.');
  const folder = folderFor(root, current, offline);
  const name = installerName(current, offline);
  const base = `https://github.com/${repo}/releases/download/v${current}/${name}`;
  const budget = AbortSignal.timeout(15 * 60 * 1000);
  const checksumSignal = AbortSignal.any([budget, AbortSignal.timeout(15000)]);
  const fetch = await getFetch();
  const sumResponse = await fetch(`${base}.sha256`, { signal: checksumSignal, cache: 'no-store' });
  if (!sumResponse.ok) {
    void sumResponse.body?.cancel().catch(() => {});
    throw recoveryProblem(`GitHub не отдал контрольную сумму прежней версии (HTTP ${sumResponse.status}).`);
  }
  const invalid = recoveryProblem('Контрольная сумма прежней версии Halo некорректна.');
  const sha256 = parseNamedChecksum(await readMetadata(sumResponse, MAX_CHECKSUM_METADATA, checksumSignal, invalid), name);
  if (!sha256) throw invalid;

  await fs.mkdir(folder, { recursive: true, mode: 0o700 });
  const dirStat = await fs.lstat(folder);
  if (!dirStat.isDirectory()) throw recoveryProblem('Папка восстановления недоступна.');
  const target = path.join(folder, name);
  const stage = await fs.mkdtemp(path.join(folder, '.stage-'));
  let received;
  try {
    if (await matchesInstaller(target, sha256)) {
      received = (await fs.lstat(target)).size;
    } else {
      const response = await fetch(base, { signal: budget, cache: 'no-store' });
      if (!response.ok || !response.body || Number(response.headers.get('content-length')) > MAX_INSTALLER) {
        void response.body?.cancel().catch(() => {});
        if (!response.ok) throw recoveryProblem(`GitHub не отдал прежний установщик (HTTP ${response.status}).`);
        throw recoveryProblem('GitHub вернул пустой или слишком большой установщик.');
      }
      const hash = crypto.createHash('sha256');
      const total = Number(response.headers.get('content-length')) || 0;
      let lastProgress = 0;
      received = 0;
      const verify = new Transform({
        transform(chunk, _encoding, done) {
          received += chunk.length;
          if (received > MAX_INSTALLER) return done(recoveryProblem('Прежний установщик слишком большой.'));
          hash.update(chunk);
          if (total && Date.now() - lastProgress > 250) {
            lastProgress = Date.now();
            progress(Math.min(0.99, received / total));
          }
          done(null, chunk);
        },
      });
      const partial = path.join(stage, name);
      await pipeline(Readable.fromWeb(response.body), verify, createWriteStream(partial, { flags: 'wx', mode: 0o600 }), { signal: budget });
      if (!received || hash.digest('hex') !== sha256) throw recoveryProblem('Контрольная сумма прежнего установщика не совпала.');
      await fs.rename(partial, target);
    }
    await saveSettings(path.join(stage, 'halo-state.backup.json'));
    await fs.writeFile(path.join(stage, FILES),
      `Halo VPN ${current}\r\n\r\nЗакройте Halo и запустите ${name}. Не удаляйте данные Halo при установке.\r\n` +
      'Обычно профиль сохраняется. Копия настроек содержит приватные данные; не отправляйте её другим.\r\n' +
      'Если данные повреждены, закройте Halo, сохраните текущий halo-state.json отдельно, затем скопируйте halo-state.backup.json в папку данных Halo под именем halo-state.json. Обычно это %APPDATA%\\Halo.\r\n',
      { mode: 0o600 });
    const record = { version: current, file: name, sha256, size: received };
    const checksum = `${name}.sha256`;
    await fs.writeFile(path.join(stage, checksum), `${sha256}  ${name}\r\n`, { mode: 0o600 });
    await fs.writeFile(path.join(stage, 'release.json'), JSON.stringify(record), { mode: 0o600 });
    for (const file of ['halo-state.backup.json', FILES, checksum, 'release.json']) await fs.rename(path.join(stage, file), path.join(folder, file));
    return { ...record, directory: folder };
  } finally {
    await fs.rm(stage, { recursive: true, force: true }).catch(() => {});
  }
}

async function pruneRecovery(root, keep, offline) {
  const base = path.join(root, NAME);
  for (const entry of await fs.readdir(base, { withFileTypes: true }).catch(() => [])) {
    const m = /^(\d+\.\d+\.\d+)(-Offline)?$/.exec(entry.name);
    if (entry.isDirectory() && m && validVersion(m[1]) && !!m[2] === offline && compareVersions(m[1], keep) < 0) {
      await fs.rm(path.join(base, entry.name), { recursive: true, force: true }).catch(() => {});
    }
  }
}

module.exports = { prepareUpdateRecovery, recoveryInfo, pruneRecovery };

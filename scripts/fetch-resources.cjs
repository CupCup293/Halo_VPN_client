// Ресурсы для сборки, которые не хранятся в git:
//   --geo          resources/geo/GeoIP.dat, GeoSite.dat — базы runetfreedom, вшиваются в установщик (Halo работает без сети);
//   --core-linux, --core-windows — закреплённые сборки ядра для выпуска.
//   --verify-packaged=<директория ресурсов> — сверить файл из собранного приложения и запустить -v.
// Без флагов скачивает базы. Флаг --force перезагружает запрошенные ресурсы.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const zlib = require('node:zlib');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { validateGeo, updateGeo, TARGET } = require('../electron/geo-update.cjs');

const root = path.join(__dirname, '..');
const version = require('../electron/core-release.cjs');
const MIHOMO_VERSION = `v${version}`;
// Archive digests are published with the upstream release. Binary digests let us
// reject stale local cores even when the expected file already exists.
const CORES = {
  linux: {
    archive: `mihomo-linux-amd64-compatible-${MIHOMO_VERSION}.gz`,
    target: 'core-linux/mihomo',
    archiveSha: '2763f5b414527f7baf6dc57e3f82f3ab561eedf34bfd7c2f2cde1f7e592efe06',
    binarySha: '5b6644c487e5dffae86b0e0e9bb5cec445579a3a9d03977c09576fee2aeefc01',
  },
  windows: {
    archive: `mihomo-windows-amd64-compatible-${MIHOMO_VERSION}.zip`,
    target: 'core/mihomo.exe',
    entry: 'mihomo-windows-amd64-compatible.exe',
    archiveSha: 'cd6738d4648cc1a5f48049a1343b697ab510889d648f045c5c780fc1ab443a79',
    binarySha: '5a0231811a80b27477ebdee15684b41946d01afbd2114534e9a4b256125ca147',
  },
};
const MAX_CORE = 128 * 1024 * 1024;
const sha256 = (data) => crypto.createHash('sha256').update(data).digest('hex');
const args = new Set(process.argv.slice(2));
const force = args.has('--force');

async function download(urls) {
  let lastError;
  for (const url of urls) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(10 * 60 * 1000), headers: { 'User-Agent': 'halo-build' } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return Buffer.from(await res.arrayBuffer());
    } catch (error) {
      lastError = error;
      console.warn(`  ${url}: ${error.message}`);
    }
  }
  throw lastError;
}

async function fetchGeo() {
  const dir = path.join(root, 'resources', 'geo');
  const binPath = path.join(root, 'resources', process.platform === 'win32' ? 'core/mihomo.exe' : 'core-linux/mihomo');
  if (!force) {
    try {
      await validateGeo(dir, binPath);
      console.log('geo: встроенный комплект проверен');
      return;
    } catch (error) {
      console.log(`geo: загружаю закреплённый комплект (${error.message})`);
    }
  }
  const stage = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'halo-build-geo-'));
  try {
    const installed = await updateGeo(stage, fetch, { binPath });
    fs.mkdirSync(dir, { recursive: true });
    for (const file of Object.values(TARGET)) fs.copyFileSync(path.join(installed.dir, file), path.join(dir, file));
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
}

function currentCore(file, expected) {
  try {
    const stat = fs.statSync(file);
    return stat.isFile() && stat.size <= MAX_CORE && sha256(fs.readFileSync(file)) === expected;
  } catch {
    return false;
  }
}

function unpackCore(archive, spec) {
  if (!spec.entry) return zlib.gunzipSync(archive, { maxOutputLength: MAX_CORE });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'halo-mihomo-'));
  try {
    const file = path.join(dir, spec.archive);
    fs.writeFileSync(file, archive, { flag: 'wx' });
    // Read exactly the manifest entry; never unpack archive paths into resources.
    const windows = process.platform === 'win32';
    return execFileSync(windows ? 'tar.exe' : 'unzip', [windows ? '-xOf' : '-p', file, spec.entry], {
      maxBuffer: MAX_CORE, timeout: 30000, windowsHide: true,
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function fetchCore(platform) {
  const spec = CORES[platform];
  const file = path.join(root, 'resources', spec.target);
  if (!force && currentCore(file, spec.binarySha)) {
    console.log(`core-${platform}: ${MIHOMO_VERSION} уже проверен`);
    return;
  }
  console.log(`core-${platform}: скачиваю ${spec.archive}`);
  const archive = await download([`https://github.com/MetaCubeX/mihomo/releases/download/${MIHOMO_VERSION}/${spec.archive}`]);
  if (sha256(archive) !== spec.archiveSha) throw new Error(`Не совпадает SHA-256 архива ${spec.archive}`);
  const bin = unpackCore(archive, spec);
  if (sha256(bin) !== spec.binarySha) throw new Error(`Не совпадает SHA-256 ядра ${spec.target}`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const stage = `${file}.tmp-${crypto.randomUUID()}`;
  try {
    fs.writeFileSync(stage, bin, { flag: 'wx', mode: 0o755 });
    fs.renameSync(stage, file);
  } finally {
    fs.rmSync(stage, { force: true });
  }
}

function verifyPackaged(resources) {
  if (!resources) throw new Error('Укажите директорию ресурсов сборки');
  const spec = process.platform === 'win32' ? CORES.windows : CORES.linux;
  // Both installers store the core under resources/core, even though the
  // Linux executable is staged in a separate directory in the checkout.
  const bin = path.resolve(resources, 'core', path.basename(spec.target));
  if (!currentCore(bin, spec.binarySha)) throw new Error(`Упакованное ядро не соответствует ${MIHOMO_VERSION}: ${bin}`);
  const output = execFileSync(bin, ['-v'], { encoding: 'utf8', windowsHide: true, timeout: 15000 });
  if (!output.split(/\s+/).includes(MIHOMO_VERSION)) throw new Error(`Неожиданная версия ядра: ${output.trim()}`);
  console.log(output.trim());
}

(async () => {
  const verify = [...args].find((arg) => arg.startsWith('--verify-packaged='));
  if (verify) return verifyPackaged(verify.slice('--verify-packaged='.length));
  if (args.has('--core-windows')) await fetchCore('windows');
  if (args.has('--core-linux')) await fetchCore('linux');
  if (args.has('--geo') || ![...args].some((a) => a.startsWith('--') && a !== '--force')) await fetchGeo();
})().catch((error) => {
  console.error(`fetch-resources: ${error.message}`);
  process.exit(1);
});

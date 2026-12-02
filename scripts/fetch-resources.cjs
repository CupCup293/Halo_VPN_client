// Ресурсы для сборки, которые не хранятся в git:
//   --geo          resources/geo/GeoIP.dat, GeoSite.dat — базы runetfreedom, вшиваются в установщик (Halo работает без сети);
//   --core-linux   resources/core-linux/mihomo — ядро для Linux (Windows-ядро лежит в resources/core/mihomo.exe).
// Без флагов скачивает базы. Уже скачанные корректные файлы не перекачивает (флаг --force — перекачать).
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { validateGeo, updateGeo, TARGET } = require('../electron/geo-update.cjs');

const root = path.join(__dirname, '..');
const MIHOMO_VERSION = 'v1.19.32';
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

async function fetchLinuxCore() {
  const dir = path.join(root, 'resources', 'core-linux');
  const file = path.join(dir, 'mihomo');
  if (!force && fs.existsSync(file)) {
    console.log('core-linux: mihomo уже есть');
    return;
  }
  fs.mkdirSync(dir, { recursive: true });
  const name = `mihomo-linux-amd64-compatible-${MIHOMO_VERSION}.gz`;
  console.log(`core-linux: скачиваю ${name}`);
  const gz = await download([`https://github.com/MetaCubeX/mihomo/releases/download/${MIHOMO_VERSION}/${name}`]);
  fs.writeFileSync(file, zlib.gunzipSync(gz), { mode: 0o755 });
  fs.chmodSync(file, 0o755);
}

(async () => {
  if (args.has('--core-linux')) await fetchLinuxCore();
  if (args.has('--geo') || ![...args].some((a) => a.startsWith('--') && a !== '--force')) await fetchGeo();
})().catch((error) => {
  console.error(`fetch-resources: ${error.message}`);
  process.exit(1);
});

// Ресурсы для сборки, которые не хранятся в git:
//   --geo          resources/geo/GeoIP.dat, GeoSite.dat — базы runetfreedom, вшиваются в установщик (Halo работает без сети);
//   --core-linux   resources/core-linux/mihomo — ядро для Linux (Windows-ядро лежит в resources/core/mihomo.exe).
// Без флагов скачивает базы. Уже скачанные корректные файлы не перекачивает (флаг --force — перекачать).
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { readCodes, REQUIRED } = require('../electron/geodata.cjs');
const { GEO_MIRRORS } = require('../electron/geo-update.cjs');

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
  fs.mkdirSync(dir, { recursive: true });
  for (const [kind, target] of [['geoip', 'GeoIP.dat'], ['geosite', 'GeoSite.dat']]) {
    const file = path.join(dir, target);
    const ok = (f) => {
      const codes = readCodes(f);
      return !!codes && REQUIRED[kind].every((c) => codes.has(c));
    };
    if (!force && fs.existsSync(file) && ok(file)) {
      console.log(`geo: ${target} уже есть`);
      continue;
    }
    console.log(`geo: скачиваю ${target}`);
    const data = await download(GEO_MIRRORS[kind]);
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, data);
    if (!ok(tmp)) {
      fs.rmSync(tmp, { force: true });
      throw new Error(`${target}: в базе нет категорий ${REQUIRED[kind].join(', ')}`);
    }
    fs.renameSync(tmp, file);
    console.log(`geo: ${target} — ${(data.length / 1e6).toFixed(1)} МБ`);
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
  if (args.has('--geo') || ![...args].some((a) => a.startsWith('--') && a !== '--force')) await fetchGeo();
  if (args.has('--core-linux')) await fetchLinuxCore();
})().catch((error) => {
  console.error(`fetch-resources: ${error.message}`);
  process.exit(1);
});

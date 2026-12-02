// Обновление гео-баз (списков блокировок) силами Halo, а не ядра.
// Ядро качает базы только с одного адреса и без VPN, поэтому в России загрузка то проходит, то нет.
// Halo пробует несколько зеркал, при подключении качает через VPN, проверяет содержимое и только потом
// заменяет файлы. Пока свежей базы нет, работает база, вшитая в программу (resources/geo).
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { Readable, Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { readCodes, REQUIRED } = require('./geodata.cjs');

const REPO = 'runetfreedom/russia-v2ray-rules-dat';
const GEO_MIRRORS = {
  geoip: [
    `https://github.com/${REPO}/releases/latest/download/geoip.dat`,
    `https://raw.githubusercontent.com/${REPO}/release/geoip.dat`,
    `https://fastly.jsdelivr.net/gh/${REPO}@release/geoip.dat`,
    `https://cdn.jsdelivr.net/gh/${REPO}@release/geoip.dat`,
  ],
  geosite: [
    `https://github.com/${REPO}/releases/latest/download/geosite.dat`,
    `https://raw.githubusercontent.com/${REPO}/release/geosite.dat`,
  ],
};
const TARGET = { geoip: 'GeoIP.dat', geosite: 'GeoSite.dat' };
const OTHER_NAMES = { geoip: ['geoip.dat'], geosite: ['geosite.dat'] };
const TIMEOUT = 5 * 60 * 1000;
const MAX_SIZE = 300 * 1024 * 1024;

function sameFile(a, b) {
  if (a === b) return true;
  try {
    const x = fs.statSync(a, { bigint: true });
    const y = fs.statSync(b, { bigint: true });
    return x.ino === y.ino && x.dev === y.dev;
  } catch {
    return false;
  }
}

function valid(file, kind) {
  const codes = readCodes(file);
  return !!codes && REQUIRED[kind].every((code) => codes.has(code));
}

async function digest(file) {
  const hash = createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

/**
 * Скачивает обе базы в dir. fetchImpl — fetch (через VPN или напрямую).
 * Возвращает { updated: ['GeoIP.dat', …] }; если ни одно зеркало не дало корректную базу — ошибка.
 */
async function updateGeo(dir, fetchImpl = fetch) {
  fs.mkdirSync(dir, { recursive: true });
  const updated = [];
  const errors = [];
  for (const kind of Object.keys(GEO_MIRRORS)) {
    const target = path.join(dir, TARGET[kind]);
    const tmp = `${target}.download`;
    let done = false;
    for (const url of GEO_MIRRORS[kind]) {
      try {
        const res = await fetchImpl(url, { signal: AbortSignal.timeout(TIMEOUT), cache: 'no-store' });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        if (!res.body || Number(res.headers.get('content-length')) > MAX_SIZE) throw new Error('неожиданный размер файла');
        let size = 0;
        const limit = new Transform({
          transform(chunk, _encoding, done) {
            size += chunk.length;
            if (size > MAX_SIZE) return done(new Error('неожиданный размер файла'));
            done(null, chunk);
          },
        });
        await pipeline(Readable.fromWeb(res.body), limit, fs.createWriteStream(tmp));
        if (size < 1024) throw new Error('неожиданный размер файла');
        if (!valid(tmp, kind)) throw new Error('в базе нет российских категорий');
        const same = fs.existsSync(target) && fs.statSync(target).size === size && await digest(target) === await digest(tmp);
        if (same) fs.rmSync(tmp, { force: true });
        else {
          fs.renameSync(tmp, target);
          updated.push(TARGET[kind]);
        }
        for (const name of OTHER_NAMES[kind]) {
          const other = path.join(dir, name);
          // В Windows и macOS регистр в имени не важен: geosite.dat и GeoSite.dat — один и тот же файл.
          if (!fs.existsSync(other) || sameFile(other, target)) continue;
          fs.rmSync(other, { force: true });
        }
        done = true;
        break;
      } catch (error) {
        fs.rmSync(tmp, { force: true });
        errors.push(`${new URL(url).host}: ${error.name === 'TimeoutError' ? 'нет ответа' : error.message}`);
      }
    }
    if (!done) throw new Error(`Не удалось обновить ${TARGET[kind]} (${errors.slice(-GEO_MIRRORS[kind].length).join('; ')})`);
  }
  return { updated };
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

module.exports = { updateGeo, filterNameserverPolicy, GEO_MIRRORS, TARGET };

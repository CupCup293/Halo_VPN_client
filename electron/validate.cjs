const { domainToASCII } = require('node:url');

// Проверка данных, которые приходят извне: из интерфейса, ссылок halo:// и заголовков подписок.

/** Адрес подписки: только http(s) с хостом. Возвращает нормализованную строку или null. */
function subscriptionUrl(input) {
  try {
    const url = new URL(String(input || '').trim());
    if (!['http:', 'https:'].includes(url.protocol) || !url.hostname) return null;
    return url.toString();
  } catch {
    return null;
  }
}

/**
 * Ссылку можно открыть во внешней программе: веб-страница, Telegram или почта.
 * Ссылка поддержки приходит из заголовка подписки, поэтому file:, ms-*: и подобные схемы не открываем.
 */
function externalUrl(input) {
  try {
    const url = new URL(String(input || '').trim());
    if (['http:', 'https:'].includes(url.protocol) && url.hostname) return url.toString();
    if (['tg:', 'mailto:'].includes(url.protocol)) return url.toString();
    return null;
  } catch {
    return null;
  }
}

/** Домен для правила mihomo DOMAIN-SUFFIX: буквы, цифры, дефисы и точки, без запятых и пробелов. */
function siteDomain(input) {
  const raw = String(input || '').trim().replace(/^\*?\./, '');
  if (/[%:/@?#\\,\s]/.test(raw)) return null;
  const domain = domainToASCII(raw).toLowerCase().replace(/\.$/, '');
  const label = /^[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?$/;
  const labels = domain.split('.');
  if (domain.length > 253 || labels.length < 2 || !labels.every((part) => label.test(part))) return null;
  return domain;
}

/**
 * Список личных сайтов: только корректные домены и действия, без дублей (последняя запись побеждает).
 * Некорректные записи отбрасываются, иначе они попали бы в правила mihomo и сломали конфиг.
 */
function userSites(list, { allowBlock = false } = {}) {
  if (!Array.isArray(list)) throw new Error('Некорректный список сайтов');
  const actions = new Set(allowBlock ? ['vpn', 'direct', 'block'] : ['vpn', 'direct']);
  const seen = new Set();
  const out = [];
  for (const item of [...list].reverse()) {
    const domain = siteDomain(item?.domain);
    if (!domain || !actions.has(item.action) || seen.has(domain)) continue;
    seen.add(domain);
    out.unshift({ domain, action: item.action });
  }
  return out;
}

const BOOLEAN_SETTINGS = ['tun', 'gameCompatibility', 'systemProxy', 'allowLan', 'adblock', 'autoUpdateLists', 'launchAtLogin', 'autoConnect', 'smartReserve', 'startHidden', 'updateViaProxy', 'autoUpdateApp', 'discordPresence'];
const ENUMS = { mode: ['blocked', 'except-ru', 'global', 'direct'], dnsMode: ['fake-ip', 'redir-host'], otherApps: ['rules', 'direct'] };

function pingTolerance(value) {
  if (!Number.isInteger(value) || value < 0 || value > 500 || value % 10 !== 0) {
    throw new Error('Допуск пинга должен быть от 0 до 500 мс с шагом 10 мс');
  }
  return value;
}

/**
 * Изменение настроек из интерфейса: только известные ключи с допустимыми значениями.
 * Неверное значение (порт, адрес DoH) сохранилось бы и ломало конфиг ядра при каждом запуске.
 */
function settingsPatch(partial, categoryIds) {
  if (!partial || typeof partial !== 'object' || Array.isArray(partial)) throw new Error('Некорректные настройки');
  const out = {};
  for (const [key, value] of Object.entries(partial)) {
    if (BOOLEAN_SETTINGS.includes(key)) {
      if (typeof value !== 'boolean') throw new Error(`Некорректное значение «${key}»`);
      out[key] = value;
    } else if (Object.hasOwn(ENUMS, key)) {
      if (!ENUMS[key].includes(value)) throw new Error(`Некорректное значение «${key}»`);
      out[key] = value;
    } else if (key === 'autoTolerance') {
      out[key] = pingTolerance(value);
    } else if (key === 'mixedPort') {
      if (!Number.isInteger(value) || value < 1024 || value > 65535) throw new Error('Порт должен быть от 1024 до 65535');
      out[key] = value;
    } else if (key === 'updateSubsHours') {
      if (!Number.isInteger(value) || value < 0 || value > 24 * 30) throw new Error('Некорректный интервал обновления');
      out[key] = value;
    } else if (key === 'doh') {
      let url;
      try { url = typeof value === 'string' ? new URL(value) : null; } catch { url = null; }
      if (!url || url.protocol !== 'https:' || /[\s#,'"]/.test(String(value))) throw new Error('Адрес DoH должен начинаться с https://');
      out[key] = url.toString();
    } else if (key === 'categories') {
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Некорректные категории');
      out.categories = {};
      for (const [id, on] of Object.entries(value)) if (categoryIds.includes(id) && typeof on === 'boolean') out.categories[id] = on;
    } else {
      throw new Error(`Неизвестная настройка «${key}»`);
    }
  }
  return out;
}

module.exports = { pingTolerance, subscriptionUrl, externalUrl, siteDomain, userSites, settingsPatch };

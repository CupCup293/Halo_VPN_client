// Простое JSON-хранилище состояния в папке userData.
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { DEFAULT_SETTINGS, DEFAULT_CATEGORIES, uniqueNames } = require('./config.cjs');
const { MERGED, mergedSubscription } = require('./subscription-pool.cjs');
const { settingsPatch, userSites } = require('./validate.cjs');
const { restoreTrafficDays } = require('./traffic-usage.cjs');

const EMPTY = {
  profiles: [], // { id, name, url, format, proxies, usage, updatedAt, supportUrl }
  activeProfileId: null,
  settings: DEFAULT_SETTINGS,
  appRules: [], // { process, name, action: vpn|rules|direct|block }
  userSites: [], // { domain, action: vpn|direct }
  networkEvents: [],
  routingProfiles: [],
  routingGroups: [
    { id: 'browsers', name: 'Браузеры', action: 'rules' },
    { id: 'games', name: 'Игры', action: 'direct' },
    { id: 'messengers', name: 'Мессенджеры', action: 'vpn' },
  ],
  routingBindings: [],
  activeRoutingProfile: null,
  routingManual: false,
  temporaryRoutes: {},
  trafficUsage: {},
};

function restoreSettings(saved) {
  const defaults = structuredClone(DEFAULT_SETTINGS);
  if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return defaults;
  const categoryIds = Object.keys(DEFAULT_CATEGORIES);
  // Match the UI validator, but recover one field at a time so a damaged value never discards other settings.
  for (const [key, value] of Object.entries(saved)) {
    if (!Object.hasOwn(defaults, key)) continue;
    try {
      const clean = settingsPatch({ [key]: value }, categoryIds);
      if (key === 'categories') Object.assign(defaults.categories, clean.categories);
      else defaults[key] = clean[key];
    } catch {
      // Keep the default for this field.
    }
  }
  return defaults;
}

class Store {
  constructor(dir) {
    this.file = path.join(dir, 'halo-state.json');
    this.data = structuredClone(EMPTY);
    this.recovered = null;
    let text;
    try {
      text = fs.readFileSync(this.file, 'utf8');
    } catch (error) {
      // Only a missing file is a first launch. Permissions and transient I/O errors
      // must not let an empty profile overwrite existing settings on the next save.
      if (error.code === 'ENOENT') { this.firstLaunch = true; return; }
      throw new Error(`Не удалось прочитать настройки Halo (${error.code || error.message}). Файл не изменён.`, { cause: error });
    }
    try {
      const saved = JSON.parse(text);
      if (!saved || typeof saved !== 'object' || Array.isArray(saved)) throw new Error('не объект');
      this.data = {
        ...this.data,
        ...saved,
        settings: restoreSettings(saved.settings),
      };
      for (const key of ['profiles', 'appRules', 'userSites', 'networkEvents', 'routingProfiles', 'routingGroups', 'routingBindings']) {
        if (!Array.isArray(this.data[key])) this.data[key] = structuredClone(EMPTY[key]);
      }
      // Группы, резервный канал, страна выхода и профили по сетям убраны из интерфейса —
      // их остатки не должны незаметно влиять на маршрут.
      this.data.appRules = this.data.appRules
        .filter((rule) => typeof rule?.process === 'string' && rule.process.trim())
        .map(({ groupId, inheritRoute, fallback, country, returnMode, ...rule }) => rule);
      this.data.profiles = this.data.profiles
        .filter((profile) => typeof profile?.id === 'string' && Array.isArray(profile.proxies))
        .map((profile) => ({ ...profile, proxies: uniqueNames(profile.proxies.filter((proxy) => typeof proxy?.name === 'string')) }));
      this.data.userSites = userSites(this.data.userSites, { allowBlock: true });
      this.data.routingProfiles = this.data.routingProfiles.filter((profile) => typeof profile?.id === 'string');
      this.data.routingBindings = [];
      const active = this.data.activeProfileId;
      if (!(active === MERGED && this.data.profiles.length >= 2) && !this.data.profiles.some(({ id }) => id === active)) {
        this.data.activeProfileId = this.data.profiles[0]?.id || null;
      }
      const temporary = this.data.temporaryRoutes;
      if (!temporary || typeof temporary !== 'object' || Array.isArray(temporary)) this.data.temporaryRoutes = {};
      this.data.trafficUsage = restoreTrafficDays(this.data.trafficUsage);
    } catch (parseError) {
      // Preserve the original before allowing any operation on the replacement defaults.
      const backup = `${this.file}.broken-${Date.now()}-${randomUUID()}`;
      try {
        fs.copyFileSync(this.file, backup, fs.constants.COPYFILE_EXCL);
      } catch (backupError) {
        throw new Error(`Настройки Halo повреждены. Не удалось сохранить резервную копию (${backupError.code || backupError.message}); исходный файл оставлен на месте.`,
          { cause: new AggregateError([parseError, backupError]) });
      }
      this.recovered = backup;
      this.data = structuredClone(EMPTY);
    }
  }

  save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const temporary = this.file + '.tmp';
    try {
      fs.writeFileSync(temporary, JSON.stringify(this.data, null, 2), { encoding: 'utf8', flush: true });
      fs.renameSync(temporary, this.file);
    } finally {
      fs.rmSync(temporary, { force: true });
    }
  }

  get activeProfile() {
    // «Все подписки» без второй подписки не существует — тогда активна единственная оставшаяся.
    if (this.data.activeProfileId === MERGED) return mergedSubscription(this.data.profiles) || this.data.profiles[0] || null;
    return this.data.profiles.find((p) => p.id === this.data.activeProfileId) || null;
  }
}

module.exports = { Store };

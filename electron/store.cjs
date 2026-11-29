// Простое JSON-хранилище состояния в папке userData.
const fs = require('node:fs');
const path = require('node:path');
const { DEFAULT_SETTINGS, DEFAULT_CATEGORIES } = require('./config.cjs');
const { MERGED, mergedSubscription } = require('./subscription-pool.cjs');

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

class Store {
  constructor(dir) {
    this.file = path.join(dir, 'halo-state.json');
    this.data = structuredClone(EMPTY);
    try {
      const saved = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      this.data = {
        ...this.data,
        ...saved,
        settings: { ...DEFAULT_SETTINGS, ...saved.settings, categories: { ...DEFAULT_CATEGORIES, ...saved.settings?.categories } },
      };
    } catch {
      /* первый запуск */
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
    if (this.data.activeProfileId === MERGED) return mergedSubscription(this.data.profiles);
    return this.data.profiles.find((p) => p.id === this.data.activeProfileId) || null;
  }
}

module.exports = { Store };

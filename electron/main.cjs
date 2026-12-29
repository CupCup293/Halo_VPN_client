// Главный процесс Halo: окно, трей, подписки, ядро mihomo и связь с интерфейсом.
const { app, BrowserWindow, ipcMain, Tray, Menu, nativeImage, dialog, session, shell, clipboard, net } = require('electron');
const path = require('node:path');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const { ask, desktopNotice } = require('./popup.cjs');
const discord = require('./discord.cjs').createPresence();
const { Store } = require('./store.cjs');
const { Core } = require('./core.cjs');
const { createApplicationCatalog } = require('./app-catalog.cjs');
const { createConflictRefresh, createProxyGuard } = require('./desktop-network-watch.cjs');
const { startConnection, waitForLocalListeners, shutdownConnection } = require('./connection-start.cjs');
const { buildConfig, toYaml, uniqueNames, CATEGORIES, VPN, AUTO, STABLE, MAIN_RESERVE, KILL_SWITCH_PORT, IP_CHECK, TEST_URL, adapterFor } = require('./config.cjs');
const { PROBE_GROUP_PREFIX, mainSelection, probeQueue } = require('./exit-routing.cjs');
const { createProxyReader } = require('./proxy-snapshot.cjs');
const { GAME_PROCESSES, gameCompatibilityRules, activeGameNames } = require('./game-compatibility.cjs');
const { fetchSubscription } = require('./subscription.cjs');
const { setLinuxAutostart, setSystemProxy, recoverWindowsProxy, recoverOrphanedSystemProxy, isAdmin, hasLinuxTunCapability, relaunchAsAdmin, runningProcesses, installedApps, detectConflicts, foreignProxy, physicalInterface, currentUplinks, currentAdapters, bestUplinks } = require('./system.cjs');
const { CHANNELS, connectionProcess, observedRoute, freePort, probeExit, measureDownload } = require('./network-diagnostics.cjs');
const { createDiagnosticSession, diagnoseHosts, parseProbeTarget, probeIp } = require('./web-diagnostics.cjs');
const { ROUTES, routeKey, evaluateRule, previewRule } = require('./network-policy.cjs');
const { configureFirewall, firewallStatus } = require('./firewall.cjs');
const { MERGED, mergedSubscription, shortlist, rankSubscriptions } = require('./subscription-pool.cjs');
const { effectiveRules, automaticProfile, previewChanges, snapshot, readExport, availableExe } = require('./routing-profiles.cjs');
const { NO_ROUTE_CHANGE, prepareRoutingChange, commitRoutingChange, createImportPreviews } = require('./routing-transactions.cjs');
const { localDay, sampleTraffic, trafficTotals } = require('./traffic-usage.cjs');
const { ServiceClient } = require('./service.cjs');
const bundledCoreVersion = require('./core-release.cjs');
const { createServiceActions } = require('./service-actions.cjs');
const { circlePng } = require('./icon.cjs');
const { createAppUpdates, takeUpdateReconnect } = require('./app-updates.cjs');
const { Updater, repoFromPackage, matchesInstaller } = require('./updater.cjs');
const { prepareUpdateRecovery, recoveryInfo, pruneRecovery } = require('./update-recovery.cjs');
const validate = require('./validate.cjs');
const geodata = require('./geodata.cjs');
const { geoFetch } = require('./geo-fetch.cjs');
const { createUpdateFetch } = require('./update-fetch.cjs');
const { buildBasicConfig } = require('./geo-basic.cjs');
const { updateGeo, filterNameserverPolicy, installBundledGeo, selectGeo, latestManifest, manifestRetryMessage, MANIFEST } = require('./geo-update.cjs');
const pkg = require('../package.json');

const isDev = !!process.env.VITE_DEV;
const APP_NAME = 'Halo VPN';
const DELAY_TIMEOUT = 5000;
const UPDATE_CHECK_INTERVAL = 6 * 3600e3;

const handoffPid = Number(process.argv.find((arg) => /^--halo-relaunch-from=\d+$/.test(arg))?.split('=')[1]);

async function waitForHandoff(pid) {
  if (!pid || pid === process.pid) return;
  for (let attempt = 0; attempt < 160; attempt++) {
    try { process.kill(pid, 0); } catch { return; }
    await new Promise((resolve) => setTimeout(resolve, 125));
  }
}

let win = null;
let tray = null;
let store;
let core;
let service;
let updater;
let appUpdates;
let lifecycle = Promise.resolve();
let autoConnectGeneration = 0;
let configQueue = Promise.resolve();
let geoState = { updating: false, error: null };
let geoRun = null;
let installedGeo = null;
let runningWithoutGeo = false;
let bundledGeoFailed = false;
let geoCheckedAt = 0;
let geoRetryAt = 0;
let crashRecoveryAttempt = 0;
const CRASH_RETRY_DELAYS = [1000, 3000, 10000];
let serviceInfo = { installed: false, running: false, outdated: false };
let connected = false;
let connectedAt = 0;
let proxySetByUs = false;
let quitting = false;
let conflicts = [];
let bindInterface = null;
let currentNode = null;
let uplinks = {};
let adapters = [];
let appliedConfig;
let proxyRevision = 0;
let rulesRevision = 0;
let proxySelectionRevision = 0;
let changingProxySelection = false;
const readProxySnapshot = createProxyReader(() => {
  if (!connected || !core.running || changingProxySelection) return null;
  const profile = store.activeProfile;
  return profile && {
    key: JSON.stringify([connectedAt, profile.id, proxyRevision, proxySelectionRevision]),
    nodes: profile.proxies,
  };
}, () => core.api('GET', '/proxies'), (selected) => {
  if (currentNode === selected) return;
  currentNode = selected;
  broadcast();
});
let appliedProxySignature = null;
let probePorts = {};
let exitPorts = [];
let exitCatalog = null;
let exitRun = null;
let activeObservations = new Map();
let activeGameConnections = [];
const appObservations = new Map();
let decisions = {};
let health = {};
let vpnExit = null;
let subscriptionScan = null;
let subscriptionScores = {};
let preferredSubscription = null;
let trafficBaseline = new Map();
let trafficDirty = false;
let connectionRead = null;
const importPreviews = createImportPreviews();
let appNetworkQueue = Promise.resolve();
const pendingAppConnections = new Set();
const notified = new Map();

const resource = (...p) => (app.isPackaged ? path.join(process.resourcesPath, ...p) : path.join(__dirname, '..', 'resources', ...p));
// Offline-установщик несёт списки блокировок внутри; обычный скачивает их при первом подключении.
const bundledGeo = () => require('node:fs').existsSync(resource('geo', 'GeoSite.dat'));
function coreBin() {
  if (process.platform === 'win32') return resource('core', 'mihomo.exe');
  return resource(app.isPackaged ? 'core' : 'core-linux', 'mihomo');
}

function visibleWindow() {
  return win && !win.isDestroyed() && win.isVisible() && !win.isMinimized() && !win.webContents.isLoadingMainFrame();
}

function send(channel, payload) {
  if (channel === 'error' && !visibleWindow() && !quitting) {
    notify(APP_NAME, payload.message, 'error');
    return;
  }
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

const publicNodesCache = new WeakMap();
function publicNodes(proxies) {
  let nodes = publicNodesCache.get(proxies);
  if (!nodes) {
    nodes = proxies.map((proxy) => ({
      name: proxy.name, type: proxy.type, server: proxy.server, network: proxy.network,
      reality: Boolean(proxy['reality-opts']), sourceProfile: proxy.sourceProfile, sourceName: proxy.sourceName,
    }));
    publicNodesCache.set(proxies, nodes);
  }
  return nodes;
}

function publicState() {
  const d = store.data;
  const merged = mergedSubscription(d.profiles);
  return {
    profiles: [...d.profiles, ...(merged ? [merged] : [])].map(({ proxies, ...p }) => ({
      ...p,
      nodes: publicNodes(proxies),
    })),
    activeProfileId: d.activeProfileId,
    proxyRevision,
    rulesRevision,
    selectedNode: selectedNodeFor(store.activeProfile),
    mainExit: currentNode,
    settings: d.settings,
    gameCompatibility: { supported: GAME_PROCESSES.map(([name]) => name),
      active: connected && d.settings.tun && d.settings.gameCompatibility ? activeGameConnections : [] },
    appRules: d.appRules,
    userSites: d.userSites,
    categories: Object.fromEntries(Object.entries(CATEGORIES).map(([id, c]) => [id, c.title])),
    connected,
    connectedAt,
    killSwitchPort: process.platform === 'win32' ? KILL_SWITCH_PORT : null,
    version: app.getVersion(),
    platform: process.platform,
    firstLaunch: Boolean(store.firstLaunch),
    update: updater?.state || null,
    geo: {
      updatedAt: installedGeo?.updatedAt || null, version: installedGeo?.version || (bundledGeo() ? MANIFEST.version : null),
      reason: installedGeo?.reason || null, waitingReconnect: connected && installedGeo && core.geoDir !== installedGeo.dir,
      updating: geoState.updating, error: geoState.error, diagnostic: geoState.diagnostic, bundled: bundledGeo(),
      unavailable: geoUnavailable(), basicActive: connected && runningWithoutGeo,
    },
    coreVersion: app.isPackaged ? `mihomo ${bundledCoreVersion}` : 'mihomo (локальная сборка)',
    service: serviceInfo,
    conflicts,
    uplinks,
    adapters,
    networkEvents: d.networkEvents,
    decisions,
    channelHealth: Object.fromEntries(Object.entries(health).map(([key, { ip, country, ok, checkedAt }]) => [key, { ip, country, ok, checkedAt }])),
    subscriptionPool: { id: MERGED, scanning: Boolean(subscriptionScan), selected: preferredSubscription, scores: Object.values(subscriptionScores) },
    routing: {
      active: d.activeRoutingProfile, profiles: d.routingProfiles.map(({ id, name }) => ({ id, name })),
      groups: d.routingGroups, bindings: d.routingBindings, manual: d.routingManual,
      temporary: d.temporaryRoutes, suggestion: automaticProfile(d, uplinks),
    },
  };
}

/** Сервер, выбранный для активной подписки (можно выбрать и до подключения). null — «Авто · лучший». */
function selectedNodeFor(profile) {
  const pick = store.data.selectedNode;
  if (!profile || !pick || pick.profileId !== profile.id) return null;
  return pick.name === AUTO || profile.proxies.some((p) => p.name === pick.name) ? pick.name : null;
}

async function applySelectedNode() {
  if (!core.running) return;
  const selected = selectedNodeFor(store.activeProfile) || AUTO;
  const name = appliedConfig?.['proxy-groups'].some((group) => group.name === MAIN_RESERVE) ? MAIN_RESERVE : selected;
  await core.api('PUT', `/proxies/${encodeURIComponent(VPN)}`, { name });
  currentNode = await getVpnExit().catch(() => null);
}

function selectNode(name) {
  return serial(() => selectNodeNow(name));
}

async function selectNodeNow(name) {
  const profile = store.activeProfile;
  if (!profile) throw new Error('Сначала добавьте подписку');
  if (name !== AUTO && !profile.proxies.some((p) => p.name === name)) throw new Error('Сервер не найден в подписке');
  const previous = store.data.selectedNode;
  changingProxySelection = true;
  proxySelectionRevision++;
  store.data.selectedNode = { profileId: profile.id, name };
  try {
    if (core.running) {
      if (store.data.settings.smartReserve) await applyConfig();
      else await applySelectedNode();
    }
    store.save();
  } catch (error) {
    store.data.selectedNode = previous;
    if (core.running) await applyConfig().catch(() => {});
    throw error;
  } finally {
    changingProxySelection = false;
  }
  broadcast();
  if (core.running && name === AUTO && store.data.activeProfileId === MERGED) scanSubscriptions().catch(() => {});
  return true;
}

function broadcast() {
  send('state', publicState());
  updateTray();
}

function currentConfig() {
  const profile = store.activeProfile;
  const appRules = store.data.appRules;
  const context = routingContext(profile);
  const rules = effectiveRules(store.data);
  const options = {
      proxies: profile ? profile.proxies : [],
      preferredSubscription: profile?.id === MERGED ? preferredSubscription : null,
      selectedNode: selectedNodeFor(profile),
      settings: { ...store.data.settings, gameCompatibility: process.platform === 'win32' && store.data.settings.gameCompatibility },
      appRules,
      routingRules: rules.map((rule) => {
        const decision = evaluateRule(rule, context, decisions[rule.process.toLowerCase()]);
        return { ...rule, action: decision.action, adapterId: decision.adapterId, vpnNode: decision.vpnNode,
          policyBlocked: decision.action === 'block' && Boolean(decision.reason) };
      }),
      userSites: store.data.userSites,
      controller: core.controller,
      bindInterface,
      uplinks,
      adapters,
      probePorts,
      exitPorts: rules.some((rule) => rule.action === 'vpn' && rule.vpnExit?.mode === 'country') ? exitPorts : [],
      killSwitch: process.platform === 'win32' && appRules.some((rule) => rule.killSwitch),
  };
  return runningWithoutGeo ? buildBasicConfig(options) : withAvailableGeo(buildConfig(options));
}

const geoRoot = () => path.join(core.workDir, 'geo-sets');

function geoUnavailable() {
  return process.platform === 'win32' && (connected
    ? runningWithoutGeo
    : !installedGeo && (!bundledGeo() || bundledGeoFailed));
}

/** Windows can start ordinary VPN before optional geodata is downloaded. */
async function ensureGeo() {
  runningWithoutGeo = false;
  try {
    installedGeo = await selectGeo(geoRoot());
    if (!installedGeo && process.platform === 'win32') {
      if (bundledGeo() && !bundledGeoFailed) {
        try {
          await refreshGeo({ initial: true, bundledOnly: true });
        } catch {
          bundledGeoFailed = true;
        }
      }
      if (!installedGeo) {
        core.geoDir = core.workDir; // The Windows service accepts an optional pair from this path.
        runningWithoutGeo = true;
        return;
      }
    }
    if (!installedGeo) await refreshGeo({ initial: true });
    core.geoDir = installedGeo.dir;
  } catch (error) {
    throw new Error(`Не удалось подготовить геобазы: ${error.message}`);
  }
}

function withAvailableGeo(cfg) {
  const geo = geodata.available(core.geoDir);
  if (process.platform === 'win32' && store.data.settings.adblock && geo.geosite && !geo.geosite.has('category-ads-all')) {
    throw new Error('В установленных геобазах нет списка блокировки рекламы. Обновите геобазы или явно выключите блокировку рекламы.');
  }
  cfg.rules = geodata.filterRules(cfg.rules, geo).rules;
  cfg.dns['nameserver-policy'] = filterNameserverPolicy(cfg.dns['nameserver-policy'], geo.geosite);
  return cfg;
}

/** Обновление приложения использует текущий маршрут, не переключаясь на прямой. */
const networkFetch = createUpdateFetch((partition) => session.fromPartition(partition),
  () => connected ? store.data.settings.mixedPort : null, (options) => net.request(options));

function geoNetworkFetch() {
  return geoFetch((partition) => session.fromPartition(partition),
    () => connected ? store.data.settings.mixedPort : null);
}

/** Загружает комплект для следующего подключения, сохраняя текущую сессию. */
function refreshGeo({ initial = false, bundledOnly = false } = {}) {
  if (geoRun) return geoRun;
  if (!initial && Date.now() < geoRetryAt) {
    return Promise.reject(new Error(manifestRetryMessage(geoRetryAt)));
  }
  geoState = { updating: true, error: null };
  broadcast();
  geoRun = (async () => {
    let current;
    let manifestError;
    try {
      current = await selectGeo(geoRoot());
      const options = { binPath: core.binPath, inUse: core.geoDir };
      if (initial && current) {
        installedGeo = current;
      } else if (!current && bundledGeo()) {
        try {
          installedGeo = await installBundledGeo(geoRoot(), resource('geo'), options);
        } catch (error) {
          if (bundledOnly) throw error;
          installedGeo = await updateGeo(geoRoot(), await geoNetworkFetch(), options);
          installedGeo.reason = ['Встроенный комплект повреждён', installedGeo.reason].filter(Boolean).join(' / ');
        }
      } else {
        const fetchGeo = await geoNetworkFetch();
        const manifest = initial ? MANIFEST : await latestManifest(fetchGeo, current?.manifest).catch((error) => {
          if (Number.isFinite(error.retryAt)) geoRetryAt = error.retryAt;
          if (current) throw error;
          manifestError = error;
          return MANIFEST;
        });
        if (!initial && !manifestError) geoRetryAt = 0;
        installedGeo = current?.version === manifest.version ? current
          : await updateGeo(geoRoot(), fetchGeo, { ...options, manifest });
      }
      geoCheckedAt = Date.now();
      geoState = { updating: false, error: manifestError ? `${manifestError.message} Используется проверенный комплект из версии Halo.` : null, diagnostic: manifestError?.geoDiagnostic };
      return { updated: installedGeo.dir === current?.dir ? [] : ['GeoIP.dat', 'GeoSite.dat'] };
    } catch (error) {
      const message = current ? `${error.message} Установленные геобазы сохранены.` : error.message;
      geoState = { updating: false, error: message, diagnostic: error.geoDiagnostic };
      throw new Error(message, { cause: error });
    }
  })().finally(() => { geoRun = null; broadcast(); });
  return geoRun;
}

let geoAttemptAt = 0;
function scheduledGeoUpdate() {
  if (!store.data.settings.autoUpdateLists || process.env.HALO_SNAP || Date.now() < geoRetryAt) return;
  if (Date.now() - Math.max(geoCheckedAt, installedGeo?.updatedAt || 0) < 23 * 3600e3) return;
  // После неудачи не перекачиваем ~100 МБ каждый час: повтор не чаще раза в 3 часа.
  if (Date.now() - geoAttemptAt < 3 * 3600e3) return;
  geoAttemptAt = Date.now();
  refreshGeo().catch(() => { /* ошибка видна в настройках, работает прежняя или вшитая база */ });
}

function channelIdentity(key) {
  if (key === 'vpn') return store.activeProfile?.proxies.length && vpnExit
    ? JSON.stringify([store.activeProfile.id, store.activeProfile.updatedAt, vpnExit]) : null;
  const [action, adapterId] = key.split(':');
  const adapter = adapterFor({ action, adapterId }, uplinks, adapters);
  return adapter?.ready ? JSON.stringify([adapter.adapterId, adapter.id, adapter.interfaceName]) : null;
}

function exitScope(profile) {
  if (!profile) return null;
  const revision = profile.id === MERGED
    ? store.data.profiles.map(({ id, name, updatedAt }) => [id, name, updatedAt])
    : profile.updatedAt;
  return JSON.stringify([connectedAt, profile.id, revision]);
}

function routingContext(profile = store.activeProfile) {
  const available = new Set(Object.keys(probePorts).filter((key) => channelIdentity(key)));
  if (uplinks.wifi) available.add('wifi');
  if (uplinks.ethernet) available.add('ethernet');
  const valid = Object.fromEntries(Object.entries(health).filter(([key, data]) => data.identity === channelIdentity(key)));
  return { available, health: valid, trustedWifiId: uplinks.wifi?.id, profileId: profile?.id,
    vpnNodes: new Set(profile?.proxies.map(({ name }) => name)), exits: exitCatalog?.scope === exitScope(profile) ? exitCatalog.evidence : undefined };
}

async function getVpnExit() {
  const primary = await core.api('GET', `/proxies/${VPN}`);
  const proxies = { [VPN]: primary };
  if (primary.now === AUTO || primary.now === MAIN_RESERVE) {
    proxies[primary.now] = await core.api('GET', `/proxies/${encodeURIComponent(primary.now)}`);
  }
  return mainSelection(proxies);
}

function refreshCountryExits() {
  if (exitRun || !connected || process.platform !== 'win32') return;
  const rules = effectiveRules(store.data).filter((rule) => rule.action === 'vpn' && rule.vpnExit?.mode === 'country');
  if (!rules.length) return;
  const profile = store.activeProfile;
  const config = appliedConfig;
  const listeners = config?.listeners?.filter(({ name }) => name.startsWith(PROBE_GROUP_PREFIX)) || [];
  if (!profile || !listeners.length) return;
  const scope = exitScope(profile);
  const current = () => connected && scope === exitScope(store.activeProfile) && config === appliedConfig;
  if (exitCatalog?.scope !== scope) exitCatalog = { scope, evidence: new Map() };
  const { evidence } = exitCatalog;
  const countries = new Set(rules.map(({ vpnExit }) => vpnExit.country));
  const priorities = new Set(rules.map(({ process }) => decisions[process.toLowerCase()]?.vpnNode).filter(Boolean));
  const queue = probeQueue(profile.proxies, countries, evidence, priorities).slice(0, listeners.length * 3);
  if (!queue.length) return;
  let next = 0;
  exitRun = Promise.all(listeners.map(async (listener) => {
    const endpoint = `/proxies/${encodeURIComponent(listener.proxy)}`;
    while (current() && next < queue.length) {
      const name = queue[next++];
      const started = Date.now();
      let hit;
      try {
        await core.api('PUT', endpoint, { name });
        hit = await probeExit(listener);
        if (!current() || (await core.api('GET', endpoint)).now !== name) continue;
      } catch {
        hit = null;
      }
      if (current()) evidence.set(name, { ...hit, checkedAt: Date.now(), delay: Date.now() - started });
    }
  })).then(() => {
    if (current()) return refreshAppNetwork();
  }).catch((error) => send('error', { message: `Не удалось применить выход VPN: ${error.message}` }))
    .finally(() => { exitRun = null; });
}

async function refreshChannelHealth() {
  const rules = effectiveRules(store.data).filter((rule) => rule.fallback || rule.country);
  if (!rules.length) return;
  const keys = [...new Set(rules.flatMap((rule) => [routeKey(rule.action, rule.adapterId), rule.fallback].filter((key) => key && key !== 'block')))];
  if (keys.includes('vpn')) {
    try { vpnExit = (await getVpnExit()) || null; } catch { vpnExit = null; }
  }
  const config = appliedConfig;
  const updates = await Promise.all(keys.map(async (key) => {
    const identity = channelIdentity(key);
    const listener = config?.listeners?.find(({ name }) => name === `halo-probe-${key.replace(':', '-')}`);
    const previous = health[key];
    if (!listener || !identity) return [key, null];
    if (previous?.identity === identity && Date.now() - previous.checkedAt < 8000) return [key, previous];
    try {
      const result = await probeExit(listener);
      const unchanged = previous?.ok && previous.identity === identity && previous.ip === result.ip && previous.country === result.country;
      return [key, { ...result, ok: true, identity, vpnNode: key === 'vpn' ? vpnExit : undefined,
        failures: 0, healthySince: unchanged ? previous.healthySince : result.checkedAt }];
    } catch {
      const failures = previous?.identity === identity ? (previous.failures || 0) + 1 : 1;
      if (failures === 1 && previous?.ok && previous.identity === identity) return [key, { ...previous, failures }];
      return [key, { ok: false, checkedAt: Date.now(), identity, failures }];
    }
  }));
  if (config !== appliedConfig || !connected) return;
  if (keys.includes('vpn')) {
    const after = await getVpnExit().catch(() => null);
    if (after !== vpnExit) {
      vpnExit = after;
      health = Object.fromEntries(updates.filter(([key, data]) => key !== 'vpn' && data));
      return;
    }
  }
  health = Object.fromEntries(updates.filter(([, data]) => data));
}

function applyConfig() {
  const result = configQueue.then(async () => {
    const next = currentConfig();
    // A main-server change can rebuild the entire config. Seed existing app
    // groups with their own current node, never with the new primary.
    if (connected && core.running && changingProxySelection) {
      const stable = next['proxy-groups'].filter((group) => group.name.startsWith(STABLE));
      await Promise.all(stable.map(async (group) => {
        const previous = await core.api('GET', `/proxies/${group.name}`, undefined, AbortSignal.timeout(800)).catch(() => null);
        const index = group.proxies.indexOf(previous?.now);
        if (index > 0) group.proxies = [previous.now, ...group.proxies.filter((name) => name !== previous.now)];
      }));
    }
    core.writeConfig(toYaml(next));
    if (core.running) await core.reload();
    const proxySignature = JSON.stringify(next.proxies);
    if (proxySignature !== appliedProxySignature) {
      appliedProxySignature = proxySignature;
      proxyRevision++;
    }
    const previousRules = appliedConfig?.rules || [];
    if (previousRules.length !== next.rules.length || next.rules.some((rule, index) => previousRules[index] !== rule)) {
      rulesRevision++;
    }
    appliedConfig = next;
    if (core.running) currentNode = await getVpnExit().catch(() => null);
  });
  configQueue = result.catch(() => {});
  return result;
}

function queueAppNetwork(task) {
  const result = appNetworkQueue.then(task);
  appNetworkQueue = result.catch(() => {});
  return result;
}

async function closeAppConnections(processes) {
  if (!core.running || processes.size === 0) return;
  const { connections = [] } = (await core.api('GET', '/connections')) || {};
  const affected = connections.filter((connection) => processes.has(connectionProcess(connection)));
  await Promise.all(affected.map(({ id }) => core.api('DELETE', `/connections/${encodeURIComponent(id)}`)));
}

function networkEvents(events) {
  if (!events.length) return;
  const at = Date.now();
  store.data.networkEvents = [...store.data.networkEvents, ...events.map((event) => ({ ...event, at }))].slice(-250);
  store.save();
}

function readConnections() {
  if (!connected || !core.running) return Promise.resolve({ connections: [] });
  if (connectionRead) return connectionRead.promise;
  const request = { promise: null };
  connectionRead = request;
  request.promise = sampleConnections(request).finally(() => {
    if (connectionRead === request) connectionRead = null;
  });
  return request.promise;
}

async function sampleConnections(request) {
  const result = await core.api('GET', '/connections');
  // An old poll must not write observations or traffic after the VPN reconnects.
  if (!connected || !core.running || connectionRead !== request) return { connections: [] };
  // Mihomo uses null for an empty connection list. A missing or malformed
  // list isn't an empty sample: throwing preserves active rows and counters.
  if (!result || !Object.hasOwn(result, 'connections') || (result.connections !== null && !Array.isArray(result.connections))) {
    throw new Error('Ядро не вернуло список соединений');
  }
  const rawRows = result.connections || [];
  const seen = new Map();
  const connections = [];
  const text = (value) => typeof value === 'string' ? value : '';
  for (const raw of rawRows) {
    if (typeof raw?.id !== 'string' || !raw.id || seen.has(raw.id)) {
      throw new Error('Ядро вернуло неполный список соединений');
    }
    const metadata = raw.metadata;
    const connection = { ...raw, start: text(raw.start), rule: text(raw.rule), rulePayload: text(raw.rulePayload),
      metadata: {
        host: text(metadata?.host), destinationIP: text(metadata?.destinationIP),
        destinationPort: text(metadata?.destinationPort), process: text(metadata?.process),
        processPath: text(metadata?.processPath), network: text(metadata?.network),
      },
      chains: Array.isArray(raw.chains) ? raw.chains.filter((chain) => typeof chain === 'string') : [],
    };
    const process = connectionProcess(connection);
    const previous = activeObservations.get(connection.id);
    // After an ID is reused, don't attach the preceding connection's rule or route.
    const observation = previous && previous.start === connection.start ? previous : observedRoute(connection, appliedConfig);
    connection.observation = observation;
    connection.process = process;
    seen.set(connection.id, observation);
    connections.push(connection);
  }
  // Nothing above changes saved observations until the whole sample has been validated.
  for (const { process, observation } of connections) {
    if (!process) continue;
    const previous = appObservations.get(process);
    const start = Date.parse(observation.start) || observation.observedAt;
    if (previous && (Date.parse(previous.start) || previous.observedAt) >= start) continue;
    appObservations.delete(process);
    appObservations.set(process, observation);
    if (appObservations.size > 500) appObservations.delete(appObservations.keys().next().value);
  }
  activeObservations = seen;
  // Use the existing connection sample, not a second service/process scanner.
  const nextGames = process.platform === 'win32' && store.data.settings.gameCompatibility
    ? activeGameNames(connections, gameCompatibilityRules(store.data.settings, store.data.appRules, effectiveRules(store.data)),
      appliedConfig?.rules || []) : [];
  if (nextGames.join('\n') !== activeGameConnections.join('\n')) {
    activeGameConnections = nextGames;
    broadcast();
  }
  const sample = sampleTraffic(store.data.trafficUsage, trafficBaseline, connections);
  trafficBaseline = sample.baseline;
  if (sample.days !== store.data.trafficUsage) {
    store.data.trafficUsage = sample.days;
    trafficDirty = true;
  }
  return { ...result, connections };
}

async function resetTrafficUsage() {
  // Finish any older read and sample live counters before clearing. Keeping
  // this baseline means the next poll only counts bytes after the reset.
  if (connected && core.running) {
    await connectionRead?.promise.catch(() => {});
    await readConnections();
  }
  const before = store.data.trafficUsage;
  store.data.trafficUsage = {};
  try {
    store.save();
  } catch (error) {
    store.data.trafficUsage = before;
    throw error;
  }
  trafficDirty = false;
}

async function closeConnection(session, id) {
  if (!connected || !core.running || session !== connectedAt) {
    throw new Error('Подключение уже изменилось. Обновите список соединений');
  }
  if (id !== null && (typeof id !== 'string' || id.length === 0)) throw new Error('Не указано соединение');
  return core.api('DELETE', id === null ? '/connections' : `/connections/${encodeURIComponent(id)}`);
}

function refreshAppNetwork(changedProcess) {
  return queueAppNetwork(async () => {
    const effective = effectiveRules(store.data);
    const rules = effective.filter(hasNetworkRule);
    const previous = uplinks;
    const previousAdapters = adapters;
    // Simple app edits need no PowerShell inventory. Periodic checks still refresh all adapters.
    const reuseAdapters = changedProcess && rules.length === 0;
    const nextAdapters = reuseAdapters ? previousAdapters : await currentAdapters();
    const next = reuseAdapters ? previous : bestUplinks(nextAdapters);
    const key = (adapter) => adapter && `${adapter.adapterId}/${adapter.id}/${adapter.interfaceName}`;
    const changed = (kind) => key(previous[kind]) !== key(next[kind]);
    const events = [];
    for (const rule of rules) {
      const wasTrusted = rule.trustedWifi?.id === previous.wifi?.id;
      const isTrusted = rule.trustedWifi?.id === next.wifi?.id;
      const oldRoute = adapterFor(rule, previous, previousAdapters);
      const newRoute = adapterFor(rule, next, nextAdapters);
      if ((rule.trustedWifi && wasTrusted !== isTrusted) || key(oldRoute) !== key(newRoute)) {
        pendingAppConnections.add(rule.process.toLowerCase());
        if (rule.trustedWifi && wasTrusted !== isTrusted) {
          events.push({ process: rule.process, network: rule.trustedWifi.name, message: isTrusted ? 'Доверенная сеть снова доступна' : 'Доверенная сеть потеряна. Применена блокировка' });
        } else if (key(oldRoute) !== key(newRoute)) {
          events.push({ process: rule.process, network: newRoute?.interfaceName || oldRoute?.interfaceName, message: newRoute ? 'Применён маршрут через адаптер' : 'Адаптер недоступен. Применена блокировка' });
        }
      }
    }
    if (changedProcess) pendingAppConnections.add(changedProcess.toLowerCase());
    const adaptersChanged = !reuseAdapters && JSON.stringify(previousAdapters) !== JSON.stringify(nextAdapters);
    adapters = nextAdapters;
    uplinks = next;
    const oldDecisions = decisions;
    const context = routingContext();
    let routeChanged = false;
    const nextDecisions = Object.fromEntries(effective.map((rule) => {
      const process = rule.process.toLowerCase();
      const before = oldDecisions[process];
      const decision = evaluateRule(rule, context, before);
      if (!before || before.action !== decision.action || before.adapterId !== decision.adapterId || before.vpnNode !== decision.vpnNode) {
        routeChanged = true;
      }
      if (before && (before.action !== decision.action || before.adapterId !== decision.adapterId || before.vpnNode !== decision.vpnNode)) {
        if (!before.reserve || decision.reserve || decision.action === 'block' || rule.country) pendingAppConnections.add(process);
        events.push({ process, message: decision.reason || (before.reserve ? 'Основной маршрут восстановлен' : 'Применён новый маршрут') });
      }
      return [process, decision];
    }));
    decisions = nextDecisions;
    if (!changed('wifi') && !changed('ethernet') && pendingAppConnections.size === 0 && !routeChanged) {
      if (adaptersChanged || connected && (Object.keys(health).length || JSON.stringify(oldDecisions) !== JSON.stringify(nextDecisions))) broadcast();
      return;
    }
    try {
      await applyConfig();
    } catch (error) {
      uplinks = previous;
      adapters = previousAdapters;
      decisions = oldDecisions;
      throw error;
    }
    if (connected) networkEvents(events);
    const processes = [...pendingAppConnections];
    try {
      await closeAppConnections(pendingAppConnections);
      pendingAppConnections.clear();
    } catch (error) {
      if (connected) networkEvents(processes.map((process) => ({ process, message: 'Не удалось подтвердить закрытие открытых соединений' })));
      throw error;
    } finally {
      broadcast();
    }
  });
}

function hasNetworkRule(rule) {
  return rule.trustedWifi || rule.action === 'wifi' || rule.action === 'ethernet' || rule.fallback || rule.country || rule.vpnExit;
}

async function assignProbePorts() {
  if (process.platform !== 'win32') return;
  const keys = new Set([...ROUTES, ...store.data.appRules.filter((rule) => rule.adapterId && ROUTES.includes(rule.action))
    .map((rule) => routeKey(rule.action, rule.adapterId))]);
  const ports = await Promise.all([...keys].map(async (key) => [key, probePorts[key] || await freePort()]));
  probePorts = Object.fromEntries(ports);
  if (!exitPorts.length && hasCountryExit(store.data)) {
    for (let i = 0; i < 4; i++) {
      let port;
      do { port = await freePort(); } while (exitPorts.includes(port));
      exitPorts.push(port);
    }
  }
}

// ---------- Подключение ----------

function hasCountryExit(data) {
  return effectiveRules(data).some((rule) => rule.action === 'vpn' && rule.vpnExit?.mode === 'country');
}

function validateExitRules(data, settings) {
  const rules = effectiveRules(data).filter((rule) => rule.action === 'vpn' && rule.vpnExit);
  if (rules.some((rule) => rule.killSwitch)) throw new Error('Для отдельного выхода приложения выключите его системный Kill Switch');
  if (rules.length && process.platform === 'win32' && !settings.tun) throw new Error('Для отдельных выходов приложений включите TUN в настройках Halo');
}

async function checkKillSwitchPort(mixedPort) {
  if (mixedPort === KILL_SWITCH_PORT) throw new Error(`Порт ${KILL_SWITCH_PORT} зарезервирован для Kill Switch`);
  try {
    await freePort(KILL_SWITCH_PORT);
  } catch {
    throw new Error(`Порт Kill Switch ${KILL_SWITCH_PORT} занят`);
  }
}

/** TUN доступен: есть служба Halo Service или приложение запущено от администратора. */
async function canTun() {
  if (process.platform === 'win32' && await service.ready()) return true;
  if (await isAdmin()) return true;
  return !process.env.APPIMAGE && await hasLinuxTunCapability(core.binPath);
}

async function needAdminError() {
  if (process.platform === 'win32') {
    const info = await refreshService();
    if (info.outdated) {
      const err = new Error('Halo уже обновлён. Подтвердите обновление службы Windows, чтобы TUN использовал новое ядро');
      err.code = 'NEED_SERVICE_UPDATE';
      return err;
    }
  }
  const err = new Error(process.platform === 'win32'
    ? 'Для TUN-режима установите службу Halo (Настройки → Сеть) или запустите Halo от администратора'
    : 'Для TUN распакуйте Linux-архив и выдайте ядру право: sudo setcap cap_net_admin,cap_net_bind_service+ep resources/core/mihomo');
  err.code = process.platform === 'win32' ? 'NEED_ADMIN' : 'NEED_TUN_PRIVILEGES';
  return err;
}

async function refreshService() {
  serviceInfo = await service.info();
  broadcast();
  return serviceInfo;
}

/**
 * Подключение и отключение идут строго по очереди: кнопка в окне, меню трея, автоподключение
 * и смена настроек могут сработать одновременно, и без очереди ядро запускалось бы дважды.
 */
function serial(task) {
  const result = lifecycle.then(task);
  lifecycle = result.catch(() => {});
  return result;
}

function connect() {
  autoConnectGeneration++;
  crashRecoveryAttempt = 0;
  return serial(connectNow);
}

function disconnect() {
  autoConnectGeneration++;
  return serial(disconnectNow);
}

function retryAfterCoreExit(generation) {
  if (quitting || generation !== autoConnectGeneration || crashRecoveryAttempt >= CRASH_RETRY_DELAYS.length) return;
  const delay = CRASH_RETRY_DELAYS[crashRecoveryAttempt++];
  setTimeout(() => serial(async () => {
    if (quitting || connected || generation !== autoConnectGeneration) return;
    await connectNow();
  }).catch((error) => {
    send('error', { message: error.message });
    retryAfterCoreExit(generation);
  }), delay).unref();
}

async function restoreOwnedSystemProxy() {
  if (!proxySetByUs) return;
  try {
    await setSystemProxy(false);
    proxySetByUs = false;
  } catch (error) {
    throw new Error(`Не удалось восстановить системный прокси: ${error.message}`, { cause: error });
  }
}

async function connectNow() {
  if (quitting) throw new Error('Halo завершает работу');
  if (connected) return;
  if (!store.activeProfile) throw new Error('Сначала добавьте подписку');
  await restoreOwnedSystemProxy();
  // Do not reuse a still-owned core after an unconfirmed previous shutdown.
  if (core.running) await core.stop();
  const s = store.data.settings;
  validateExitRules(store.data, s);
  if (s.tun && !(await canTun())) throw await needAdminError();
  try {
    await freePort(s.mixedPort, s.allowLan ? '0.0.0.0' : '127.0.0.1');
  } catch (error) {
    throw new Error(`Не удалось открыть порт ${s.mixedPort}: ${error.message}`);
  }
  if (s.systemProxy) await recoverOrphanedSystemProxy(s.mixedPort);
  if (process.platform === 'win32' && store.data.appRules.some((rule) => rule.killSwitch)) {
    await checkKillSwitchPort(s.mixedPort);
  }
  await ensureGeo();
  core.controller.port = await freePort();
  await assignProbePorts();
  await refreshAppNetwork();
  // connectNow already holds the lifecycle queue. Detect the adapter
  // before the initial config instead of joining a queued background read.
  await conflictsBeforeConnect(s.mixedPort).catch(() => {});
  await applyConfig();
  await startConnection(core, async () => {
    const protectedPort = appliedConfig?.listeners?.find(({ name }) => name === 'halo-kill-switch')?.port;
    const ports = [...(s.systemProxy ? [s.mixedPort] : []), ...(protectedPort ? [protectedPort] : [])];
    await waitForLocalListeners(core, ports);
    if (!s.systemProxy) return;
    if (!core.running) throw new Error('Ядро остановилось при подключении');
    proxySetByUs = true;
    try {
      await setSystemProxy(true, s.mixedPort);
    } catch (error) {
      throw new Error(`Не удалось включить системный прокси: ${error.message}`);
    }
  }, async () => {
    const selected = selectedNodeFor(store.activeProfile);
    if (!selected || selected === AUTO) {
      // The core already starts with its automatic group; refreshing its choice is best effort.
      await applySelectedNode().catch(() => {});
      return;
    }
    try { await applySelectedNode(); }
    catch (error) {
      throw new Error(`Не удалось подключиться через выбранный сервер «${selected}»: ${error.message}`, { cause: error });
    }
  }, () => {
    connected = true;
    connectedAt = Date.now();
  }, () => shutdownConnection(restoreOwnedSystemProxy, () => core.stop(), () => { resetSession(); broadcast(); }));
  broadcast();
  refreshCountryExits();
  if (store.activeProfile?.id === MERGED) scanSubscriptions().catch(() => {});
}

/** Сбрасывает всё, что относится к текущему подключению. */
function resetSession() {
  connectionRead = null;
  activeObservations.clear();
  activeGameConnections = [];
  appObservations.clear();
  trafficBaseline.clear();
  if (trafficDirty) {
    try { store.save(); trafficDirty = false; } catch { /* сохраним позже */ }
  }
  health = {};
  exitCatalog = null;
  vpnExit = null;
  currentNode = null;
  connected = false;
  connectedAt = 0;
}

async function disconnectNow() {
  connected = false;
  const owned = proxySetByUs;
  const port = store.data.settings.mixedPort;
  await shutdownConnection(restoreOwnedSystemProxy, async () => {
    await core.stop();
    if (owned) await recoverOrphanedSystemProxy(port);
  }, () => { resetSession(); broadcast(); });
}

async function userDisconnect() {
  await disconnect();
  appUpdates.onDisconnect().catch((error) => notify(APP_NAME, error.message));
}

async function toggle() {
  try {
    if (connected) await userDisconnect();
    else await connect();
  } catch (e) {
    send('error', { message: e.message, code: e.code });
  }
}

function notify(title, message, kind = 'error') {
  if (quitting || process.env.HALO_SNAP) return;
  const notice = { title, message, kind };
  if (visibleWindow()) send('notice', notice);
  else desktopNotice(notice, showWindow).catch(() => send('notice', notice));
}

// ---------- Подписки ----------

function probeSession() {
  const ses = session.fromPartition('halo-probe');
  return ses;
}

async function subFetch(url) {
  if (connected && store.data.settings.updateViaProxy) {
    const ses = probeSession();
    await ses.setProxy({ proxyRules: `127.0.0.1:${store.data.settings.mixedPort}` });
    return fetchSubscription(url, (u, o) => ses.fetch(u, o));
  }
  return fetchSubscription(url);
}

async function addProfile(input, name) {
  const url = validate.subscriptionUrl(input);
  if (!url) throw new Error('Введите ссылку на подписку, которая начинается с http:// или https://');
  if (store.data.profiles.some((p) => p.url === url)) throw new Error('Эта подписка уже добавлена');
  const data = await subFetch(url);
  if (store.data.profiles.some((p) => p.url === url)) throw new Error('Эта подписка уже добавлена');
  const profile = {
    id: crypto.randomUUID(),
    name: (String(name || '').trim() || String(data.title || '').trim() || new URL(url).hostname.replace(/^(sub|www)\./, '')).slice(0, 60),
    url,
    format: data.format,
    proxies: uniqueNames(data.proxies),
    usage: data.usage,
    supportUrl: data.supportUrl,
    updatedAt: Date.now(),
  };
  return serial(async () => {
    if (quitting) throw new Error('Halo завершает работу');
    if (store.data.profiles.some((p) => p.url === url)) throw new Error('Эта подписка уже добавлена');
    const before = store.data.activeProfileId;
    store.data.profiles.push(profile);
    if (!before) store.data.activeProfileId = profile.id;
    const needsConfig = store.data.activeProfileId === profile.id || before === MERGED;
    try {
      if (needsConfig) await applyConfig();
      store.save();
    } catch (error) {
      store.data.profiles = store.data.profiles.filter((item) => item.id !== profile.id);
      store.data.activeProfileId = before;
      const failures = [];
      if (needsConfig) {
        try { await applyConfig(); }
        catch (restoreError) { failures.push(restoreError.message); }
      }
      try { store.save(); }
      catch (restoreError) { failures.push(restoreError.message); }
      broadcast();
      const reason = failures.length ? `. Не удалось восстановить: ${failures.join(' / ')}` : '';
      throw new Error(`Подписка не добавлена: ${error.message}${reason}`, { cause: error });
    }
    broadcast();
    return profile.id;
  });
}

/** Выбор подписки — и до подключения, и во время него (тогда конфиг ядра перезагружается). */
async function selectProfile(id) {
  if (id !== MERGED && !store.data.profiles.some((item) => item.id === id)) throw new Error('Подписка не найдена');
  if (id === MERGED && store.data.profiles.length < 2) throw new Error('Добавьте хотя бы две подписки');
  if (store.data.activeProfileId === id) return;
  const previous = store.data.activeProfileId;
  const previousNode = currentNode;
  store.data.activeProfileId = id;
  currentNode = null;
  try {
    await applyConfig();
    await applySelectedNode();
    store.save();
  } catch (error) {
    store.data.activeProfileId = previous;
    currentNode = previousNode;
    try {
      await applyConfig();
      await applySelectedNode();
      store.save();
    } catch (restoreError) {
      currentNode = null;
      broadcast();
      throw new Error(`Не удалось переключить подписку: ${error.message}. Ошибка восстановления: ${restoreError.message}`, { cause: error });
    }
    broadcast();
    throw new Error(`Не удалось переключить подписку: ${error.message}`, { cause: error });
  }
  broadcast();
  if (connected && id === MERGED) scanSubscriptions().catch(() => {});
}

const profileUpdates = new Map();

async function updateProfile(id, enqueue = (task) => task()) {
  const profile = store.data.profiles.find((x) => x.id === id);
  if (!profile) return;
  const { url } = profile;
  const pending = profileUpdates.get(id);
  if (pending?.url === url) return pending.promise;
  const run = { url };
  run.promise = (async () => {
    const data = await subFetch(url);
    return enqueue(async () => {
      // A routing transaction can replace the stored objects while the request is in flight.
      const current = store.data.profiles.find((x) => x.id === id && x.url === url);
      if (!current || profileUpdates.get(id) !== run) return;
      const patch = {
        proxies: uniqueNames(data.proxies), usage: data.usage, format: data.format,
        supportUrl: data.supportUrl, updatedAt: Date.now(),
      };
      const previous = Object.fromEntries(Object.keys(patch).map((field) => [field, current[field]]));
      const affectsLive = () => store.data.activeProfileId === id || store.data.activeProfileId === MERGED;
      let persisted = false;
      let reloading = false;
      Object.assign(current, patch);
      try {
        store.save();
        persisted = true;
        if (affectsLive()) {
          reloading = true;
          await applyConfig();
        }
      } catch (error) {
        const latest = store.data.profiles.find((item) => item.id === id && item.url === url);
        const failures = [];
        if (latest?.updatedAt === patch.updatedAt && profileUpdates.get(id) === run) {
          Object.assign(latest, previous);
          if (persisted) {
            try { store.save(); } catch (restoreError) { failures.push(restoreError.message); }
          }
          if (reloading && affectsLive()) {
            try { await applyConfig(); } catch (restoreError) { failures.push(restoreError.message); }
          }
        }
        broadcast();
        const reason = failures.length ? `. Не удалось восстановить: ${failures.join(' / ')}` : '';
        throw new Error(`Обновление подписки не применено: ${error.message}${reason}`, { cause: error });
      }
      broadcast();
    });
  })().finally(() => {
    if (profileUpdates.get(id) === run) profileUpdates.delete(id);
  });
  profileUpdates.set(id, run);
  return run.promise;
}

let autoProfilesRun = null;
function refreshProfile(id) {
  return updateProfile(id, (task) => serial(() => {
    if (quitting) throw new Error('Halo завершает работу');
    return task();
  }));
}

async function autoUpdateProfiles() {
  if (autoProfilesRun) return autoProfilesRun;
  autoProfilesRun = (async () => {
    for (const { id } of [...store.data.profiles]) {
      const hours = store.data.settings.updateSubsHours;
      if (quitting || !hours) break;
      const profile = store.data.profiles.find((p) => p.id === id);
      if (profile && Date.now() - (profile.updatedAt || 0) >= hours * 3600e3) {
        await refreshProfile(id).catch(() => {});
      }
    }
  })().finally(() => { autoProfilesRun = null; });
  return autoProfilesRun;
}

/** Обновляет все подписки; одна недоступная не мешает обновить остальные. */
async function updateAllProfiles() {
  const failed = [];
  for (const p of [...store.data.profiles]) {
    try {
      await refreshProfile(p.id);
    } catch (error) {
      failed.push(`«${p.name}»: ${error.message}`);
    }
  }
  if (failed.length) throw new Error(`Не все подписки обновлены. ${failed.join('; ')}`);
}

// ---------- Проверки ----------

const SERVICES = [
  { id: 'youtube', name: 'YouTube', url: 'https://www.youtube.com/generate_204' },
  { id: 'chatgpt', name: 'ChatGPT', url: 'https://chatgpt.com/' },
  { id: 'discord', name: 'Discord', url: 'https://discord.com/api/v9/gateway' },
  { id: 'instagram', name: 'Instagram', url: 'https://www.instagram.com/' },
  { id: 'telegram', name: 'Telegram', url: 'https://web.telegram.org/' },
  { id: 'gosuslugi', name: 'Госуслуги', url: 'https://www.gosuslugi.ru/' },
];

const prepareDiagnosticSession = createDiagnosticSession(() => session.fromPartition('halo-diagnostics', { cache: false }));

async function diagnosticScope() {
  if (!connected || !core.running) throw new Error('Подключитесь, чтобы выполнить проверку');
  const sessionId = connectedAt;
  const port = store.data.settings.mixedPort;
  const config = appliedConfig;
  const nodeRevision = proxySelectionRevision;
  const isCurrent = () => connected && core.running && sessionId === connectedAt && appliedConfig === config
    && store.data.settings.mixedPort === port && proxySelectionRevision === nodeRevision;
  const ses = await prepareDiagnosticSession({ key: JSON.stringify([sessionId, port]), port, isCurrent });
  return {
    isCurrent,
    fetcher: (url, options) => {
      if (!isCurrent()) throw new Error('Подключение изменилось во время проверки');
      return ses.fetch(url, options);
    },
    readConnections: (signal) => core.api('GET', '/connections', undefined, signal),
    observe: (connection) => observedRoute(connection, config),
  };
}

async function checkServices() {
  const scope = await diagnosticScope();
  const targets = SERVICES.map(({ url }) => ({ url, host: new URL(url).hostname }));
  const results = await diagnoseHosts(targets, scope);
  return SERVICES.map((service, i) => ({ ...service, ...results[i] }));
}

async function speedTest() {
  const scope = await diagnosticScope();
  const expected = 20000000;
  try {
    return await measureDownload((options) => scope.fetcher(`https://speed.cloudflare.com/__down?bytes=${expected}`, options), expected, scope.isCurrent);
  } catch (error) {
    throw new Error(`Тест скорости не удался: ${error.name === 'TimeoutError' ? 'нет ответа за 60 с' : error.message}`);
  }
}

/** Какой IP получают диагностические адреса при текущих маршрутах. */
async function checkIp() {
  const scope = await diagnosticScope();
  const [direct, vpn] = await Promise.all([
    probeIp(scope.fetcher, `https://${IP_CHECK.direct}/?lang=ru`, (j) => ({ ip: j.ip, country: j.country, city: j.city, code: j.country_code })),
    probeIp(scope.fetcher, `https://${IP_CHECK.vpn}/json`, (j) => ({ ip: j.ip, country: j.country, city: j.city, code: j.country })),
  ]);
  if (!scope.isCurrent()) throw new Error('Маршрут изменился во время проверки. Повторите её');
  return { direct, vpn };
}

async function checkSite(input) {
  const target = parseProbeTarget(input);
  const scope = await diagnosticScope();
  const [result] = await diagnoseHosts([target], { ...scope, timeout: 8000 });
  return { host: target.host, ...result };
}

/**
 * When another VPN's adapter is active, bind Halo to the real interface
 * before connecting. Conflict reporting and proxy repair are independent.
 */
async function scanConflicts(port) {
  const reported = await detectConflicts(port);
  const bind = reported.some(({ kind }) => kind === 'tun') ? await physicalInterface() : null;
  return { reported, bind };
}

async function conflictsBeforeConnect(port) {
  const result = await scanConflicts(port);
  conflicts = result.reported;
  bindInterface = result.bind;
}

const refreshConflicts = createConflictRefresh({
  readContext: () => quitting ? null : {
    key: JSON.stringify([connectedAt, store.data.settings.mixedPort]),
    port: store.data.settings.mixedPort,
  },
  scan: scanConflicts,
  queued: serial,
  commit: async ({ reported, bind }) => {
    const reportChanged = JSON.stringify(conflicts) !== JSON.stringify(reported);
    conflicts = reported;
    if (bind === bindInterface) {
      if (reportChanged) broadcast();
      return;
    }
    const before = bindInterface;
    bindInterface = bind;
    if (connected) {
      try {
        await applyConfig();
      } catch (error) {
        bindInterface = before;
        if (reportChanged) broadcast();
        throw error;
      }
    }
    broadcast();
  },
});

const guardProxy = createProxyGuard({
  queued: serial,
  context: () => quitting || process.platform !== 'win32' ? null : {
    connected,
    owned: proxySetByUs,
    enabled: store.data.settings.systemProxy,
    ready: core.running,
    port: store.data.settings.mixedPort,
    session: connectedAt,
  },
  inspect: foreignProxy,
  waitForPort: (port) => waitForLocalListeners(core, [port]),
  restore: restoreOwnedSystemProxy,
  claim: () => { proxySetByUs = true; },
  write: (port) => setSystemProxy(true, port),
});

/** Предупреждения о подписке: срок < 3 дней, трафика < 10%. Не чаще раза в сутки. */
function checkSubscriptionAlerts() {
  const now = Date.now();
  for (const p of store.data.profiles) {
    const u = p.usage;
    if (!u) continue;
    const alerts = [];
    if (u.expire && u.expire > now && u.expire - now < 3 * 864e5) {
      alerts.push(['expire', `«${p.name}» закончится ${new Date(u.expire).toLocaleDateString('ru-RU')}`]);
    }
    if (u.total && u.total - u.upload - u.download < u.total * 0.1) {
      alerts.push(['quota', `В «${p.name}» осталось меньше 10% трафика`]);
    }
    for (const [reason, message] of alerts) {
      const key = `${p.id}:${reason}`;
      const last = notified.get(key);
      if (last === undefined || now - last >= 864e5) {
        notified.set(key, now);
        notify('Подписка', message, 'info');
      }
    }
  }
}

// halo://install-config?url=<ссылка>&name=<имя> — кнопка «Добавить в Halo» у провайдера.
async function handleDeepLink(argv) {
  const link = argv.find((a) => /^halo:\/\//i.test(a));
  if (!link) return;
  try {
    const u = new URL(link);
    const sub = validate.subscriptionUrl(u.searchParams.get('url'));
    if (!sub) return;
    showWindow();
    if (store.data.profiles.some((p) => p.url === sub)) return;
    // Ссылку halo:// может открыть любой сайт, поэтому подписку добавляем только с согласия пользователя.
    const name = (u.searchParams.get('name') || '').trim().slice(0, 60);
    const accepted = await ask(win, {
      kind: 'link', title: 'Halo VPN · Подписки', accept: 'Добавить', cancel: 'Отмена',
      message: 'Добавить подписку?',
      detail: `${name ? `${name}\n` : ''}${new URL(sub).host}\n\nДобавляйте только подписки от провайдера, которому доверяете.`,
    });
    if (!accepted) return;
    await addProfile(sub, name || undefined);
    notify(APP_NAME, 'Подписка добавлена', 'success');
  } catch (e) {
    send('error', { message: e.message });
  }
}

// ---------- Окно и трей ----------

function createWindow() {
  win = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 1040,
    minHeight: 680,
    frame: false,
    title: APP_NAME,
    backgroundColor: '#15161b',
    icon: nativeImage.createFromBuffer(circlePng(64)),
    show: false,
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, sandbox: false },
  });
  win.once('ready-to-show', () => {
    // «Запускать свёрнутым в трей»: окно не показываем, Halo работает из трея.
    // Без подписки окно всё же показываем — иначе новый пользователь не увидит программу.
    if (!store.data.settings.startHidden || !store.activeProfile || process.env.HALO_SNAP) win.show();
    if (process.env.HALO_SNAP) snapshots(process.env.HALO_SNAP);
  });
  // Окно показывает только интерфейс Halo: внешние ссылки — в браузере, новых окон и переходов нет.
  win.webContents.setWindowOpenHandler(({ url }) => {
    const safe = validate.externalUrl(url);
    if (safe) shell.openExternal(safe);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event, url) => {
    if (url !== win.webContents.getURL()) event.preventDefault();
  });
  // В Electron нет контекстного меню по умолчанию — без него «Вставить» мышкой не работает.
  win.webContents.on('context-menu', (_e, p) => {
    if (!p.isEditable && !p.selectionText) return;
    Menu.buildFromTemplate([
      { label: 'Вырезать', role: 'cut', enabled: p.isEditable && !!p.selectionText },
      { label: 'Копировать', role: 'copy', enabled: !!p.selectionText },
      { label: 'Вставить', role: 'paste', enabled: p.isEditable },
      { type: 'separator' },
      { label: 'Выделить всё', role: 'selectAll' },
    ]).popup({ window: win });
  });
  win.on('close', (e) => {
    if (!quitting) {
      e.preventDefault();
      win.hide();
    }
  });
  if (isDev) win.loadURL('http://localhost:5173');
  else win.loadFile(path.join(__dirname, '..', 'dist', 'index.html'));
}

// Отладка: HALO_SNAP=<папка> — пройти по всем экранам и сохранить скриншоты окна (npm run snap).
async function snapshots(dir) {
  const fs = require('node:fs');
  fs.mkdirSync(dir, { recursive: true });
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  await wait(1500);
  let count = 0;
  let skipped = false;
  for (let attempt = 0; attempt < 50 && !count; attempt++) {
    if (!skipped && await win.webContents.executeJavaScript('Boolean(document.querySelector(".welcome-skip"))')) {
      fs.writeFileSync(path.join(dir, 'welcome.png'), (await win.webContents.capturePage()).toPNG());
      await win.webContents.executeJavaScript('document.querySelector(".welcome-skip").click()');
      skipped = true;
    }
    await wait(100);
    count = await win.webContents.executeJavaScript('document.querySelectorAll(".nav-item").length');
  }
  if (!count) throw new Error('В окне Halo не появилось меню навигации');

  for (let i = 0; i < count; i++) {
    await win.webContents.executeJavaScript(`document.querySelectorAll('.nav-item')[${i}].click()`);
    await wait(1200);
    const info = await win.webContents.executeJavaScript(
      `JSON.stringify({ h1: document.querySelector('.page h1')?.textContent, pageOpacity: getComputedStyle(document.querySelector('.page')).opacity, hidden: [...document.querySelectorAll('.page *')].filter((e) => getComputedStyle(e).opacity === '0').length })`,
    );
    fs.writeFileSync(path.join(dir, `${i}.png`), (await win.webContents.capturePage()).toPNG());
    console.log('snap', i, info);
  }
  quitting = true;
  app.quit();
}

function showWindow() {
  if (!win) createWindow();
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function updateTray() {
  if (!tray) return;
  tray.setImage(nativeImage.createFromBuffer(circlePng(32, connected)).resize({ width: 16, height: 16 }));
  tray.setToolTip(`${APP_NAME} — ${connected ? 'подключено' : 'отключено'}`);
  const s = store.data.settings;
  const traySettings = (settings) => setSettings(settings).catch((error) => {
    broadcast();
    notify(APP_NAME, error.message);
  });
  const setMode = (mode) => traySettings({ mode });
  const noGeo = geoUnavailable();
  const noGeoSuffix = noGeo ? ' (нужны геобазы)' : '';
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: connected ? 'Отключить' : 'Подключить', click: toggle },
      { type: 'separator' },
      { label: 'Только заблокированное' + noGeoSuffix, type: 'radio', enabled: !noGeo, checked: !noGeo && s.mode === 'blocked', click: () => setMode('blocked') },
      { label: 'Всё, кроме РФ' + noGeoSuffix, type: 'radio', enabled: !noGeo, checked: !noGeo && s.mode === 'except-ru', click: () => setMode('except-ru') },
      { label: noGeo && connected ? 'Весь трафик (без геобаз)' : 'Весь трафик', type: 'radio', checked: (noGeo && connected) || s.mode === 'global', click: () => setMode('global') },
      { type: 'separator' },
      {
        label: 'Сервер',
        enabled: !!store.activeProfile,
        submenu: [AUTO, ...(store.activeProfile?.proxies || []).slice(0, 20).map((p) => p.name)].map((name) => ({
          label: name,
          type: 'radio',
          checked: name === (selectedNodeFor(store.activeProfile) || AUTO),
          click: () => selectNode(name).catch((e) => notify(APP_NAME, e.message)),
        })),
      },
      {
        label: 'Подписка',
        enabled: store.data.profiles.length > 1,
        submenu: [...store.data.profiles, ...(store.data.profiles.length > 1 ? [{ id: MERGED, name: 'Все подписки' }] : [])].map((p) => ({
          label: p.name,
          type: 'radio',
          checked: p.id === store.data.activeProfileId,
          click: () => serial(() => selectProfile(p.id)).catch((e) => notify(APP_NAME, e.message)),
        })),
      },
      { type: 'separator' },
      { label: 'Системный прокси', type: 'checkbox', checked: s.systemProxy, click: (i) => traySettings({ systemProxy: i.checked }) },
      { label: 'TUN-режим', type: 'checkbox', checked: s.tun, click: (i) => traySettings({ tun: i.checked }) },
      { type: 'separator' },
      ...updateTrayItems(),
      { label: 'Открыть Halo', click: showWindow },
      { label: 'Выход', click: () => app.quit() },
    ]),
  );
}

function updateTrayItems() {
  const u = updater?.state;
  if (u?.status === 'ready' && u.canInstall) return [{ label: u.preparingRecovery ? 'Готовим копию для восстановления…' : `Установить обновление ${u.latest}`,
    enabled: !u.preparingRecovery, click: () => installUpdate().catch((e) => notify(APP_NAME, e.message)) }];
  if (u?.status === 'available') {
    return [{ label: `Доступна версия ${u.latest}`, click: () => (u.canInstall ? updater.download().catch((e) => notify(APP_NAME, e.message)) : openUpdatePage()) }];
  }
  return [];
}

function setSettings(input) {
  return serial(() => setSettingsNow(input));
}

async function setSettingsNow(input) {
  const partial = validate.settingsPatch(input, Object.keys(CATEGORIES));
  const before = store.data.settings;
  const discordChanged = partial.discordPresence !== undefined;
  if (Object.keys(partial).every(key => ['autoUpdateApp', 'discordPresence'].includes(key))) {
    store.data.settings = { ...before, ...partial };
    try { store.save(); } catch (error) { store.data.settings = before; throw error; }
    broadcast();
    if (discordChanged) discord.sync(store.data.settings);
    if (partial.autoUpdateApp && !before.autoUpdateApp) scheduledUpdateCheck();
    return publicState();
  }
  const next = { ...before, ...partial, categories: { ...before.categories, ...(partial.categories || {}) } };
  if (connected || partial.tun === false) validateExitRules(store.data, next);
  if (process.platform === 'win32' && next.mixedPort === KILL_SWITCH_PORT && store.data.appRules.some((rule) => rule.killSwitch)) {
    throw new Error(`Порт ${KILL_SWITCH_PORT} зарезервирован для Kill Switch`);
  }
  const wasConnected = connected;
  const enableTun = next.tun && !before.tun;
  if (wasConnected && enableTun && !(await canTun())) throw await needAdminError();
  const restart = wasConnected && (before.mixedPort !== next.mixedPort || (enableTun && !core.viaService));
  const changeProxy = wasConnected && before.systemProxy !== next.systemProxy;
  let proxyAttempted = false;
  let loginAttempted = false;
  const applyLiveProxy = async (enabled, port) => {
    if (enabled) {
      await waitForLocalListeners(core, [port]);
      if (!core.running) throw new Error('Ядро остановилось при включении системного прокси');
    }
    proxyAttempted = true;
    if (!enabled) return restoreOwnedSystemProxy();
    // A Windows proxy write can fail after changing just part of the registry.
    // Record ownership before writing so normal cleanup can retry a failed restore.
    proxySetByUs = true;
    await setSystemProxy(true, port);
  };
  try {
    if (restart) await disconnectNow();
    store.data.settings = next;
    if (restart) await connectNow();
    else {
      await applyConfig();
      if (changeProxy) await applyLiveProxy(next.systemProxy, next.mixedPort);
    }
    if (partial.launchAtLogin !== undefined && before.launchAtLogin !== next.launchAtLogin) {
      loginAttempted = true;
      syncLoginItem(next.launchAtLogin);
    }
    store.save();
  } catch (error) {
    store.data.settings = before;
    let loginRestoreError;
    if (loginAttempted) {
      try { syncLoginItem(before.launchAtLogin); }
      catch (restoreError) { loginRestoreError = restoreError; }
    }
    try {
      if (restart) {
        if (core.running || proxySetByUs) await disconnectNow();
        await connectNow();
      } else {
        const failures = [];
        if (changeProxy && proxyAttempted) {
          try { await applyLiveProxy(before.systemProxy, before.mixedPort); }
          catch (restoreError) { failures.push(restoreError.message); }
        }
        try { await applyConfig(); }
        catch (configError) { failures.push(configError.message); }
        if (failures.length) throw new Error(failures.join(' / '));
      }
    } catch (rollbackError) {
      broadcast();
      const loginHint = loginRestoreError ? `. Автозапуск: ${loginRestoreError.message}` : '';
      throw new Error(`${error.message}. Не удалось восстановить подключение: ${rollbackError.message}${loginHint}`, { cause: error });
    }
    broadcast();
    if (loginRestoreError) throw new Error(`${error.message}. Не удалось восстановить автозапуск: ${loginRestoreError.message}`, { cause: error });
    throw error;
  }
  if (discordChanged) discord.sync(store.data.settings);
  if (partial.autoUpdateApp === true && !before.autoUpdateApp) scheduledUpdateCheck();
  if (partial.autoUpdateLists === true && !before.autoUpdateLists) scheduledGeoUpdate();
  broadcast();
  return publicState();
}

/** Автозапуск с Windows: в собранной версии запускаем сам Halo VPN.exe, в разработке — electron с папкой проекта. */
function syncLoginItem(on) {
  if (process.env.HALO_SNAP) return;
  const args = app.isPackaged ? [] : [path.resolve(__dirname, '..')];
  try {
    if (process.platform === 'linux') {
      // AppImage указывает на постоянный файл, а process.execPath — на точку монтирования.
      setLinuxAutostart(!!on, [process.env.APPIMAGE || process.execPath, ...args]);
    } else {
      app.setLoginItemSettings({ openAtLogin: !!on, path: process.execPath, args });
    }
  } catch (error) {
    throw new Error(`Не удалось настроить автозапуск Halo: ${error.message}`, { cause: error });
  }
}

/**
 * «Подключаться при запуске». Сразу после входа в Windows сети может ещё не быть,
 * поэтому несколько попыток с паузой; о неудаче сообщаем один раз.
 */
async function autoConnect() {
  const s = store.data.settings;
  if (!s.autoConnect || !store.activeProfile || process.env.HALO_SNAP) return;
  const generation = ++autoConnectGeneration;
  for (let attempt = 1; attempt <= 6 && !connected && generation === autoConnectGeneration && !quitting; attempt++) {
    try {
      await serial(() => generation === autoConnectGeneration && !quitting ? connectNow() : undefined);
      return;
    } catch (e) {
      if (generation !== autoConnectGeneration || quitting) return;
      if (e.code === 'NEED_ADMIN' || e.code === 'NEED_SERVICE_UPDATE' || e.code === 'NEED_TUN_PRIVILEGES' || attempt === 6) {
        send('error', { message: `Не удалось подключиться автоматически: ${e.message}`, code: e.code });
        return;
      }
      await new Promise((r) => setTimeout(r, 5000));
    }
  }
}

/** Задержка одного узла в мс; 0 — узел не ответил за DELAY_TIMEOUT (таймаут, а не ошибка). */
async function nodeDelay(name) {
  try {
    const r = await core.api('GET', `/proxies/${encodeURIComponent(name)}/delay?url=${encodeURIComponent(TEST_URL)}&timeout=${DELAY_TIMEOUT}`);
    return Number.isFinite(r?.delay) && r.delay > 0 ? r.delay : 0;
  } catch {
    return 0;
  }
}

/**
 * Пинг всех узлов: { имя: мс }, у не ответивших — 0 (таймаут).
 * Меряем сами, по DELAY_PARALLEL узлов одновременно: запрос группы у ядра дёргает все узлы разом,
 * и на больших подписках (100+ узлов) они не успевают — ядро отвечает «all proxies timeout».
 * Каждый результат сразу уходит в интерфейс, чтобы цифры появлялись по мере проверки.
 */
const DELAY_PARALLEL = 16;
let delayRun = null;

function testAllDelays() {
  if (!connected || !core.running) throw new Error('Подключитесь, чтобы проверить задержку');
  const profileId = store.data.activeProfileId;
  const session = connectedAt;
  const revision = proxyRevision;
  const current = () => core.running && connected && connectedAt === session &&
    store.data.activeProfileId === profileId && proxyRevision === revision;
  if (delayRun?.profileId === profileId && delayRun.session === session && delayRun.revision === revision) return delayRun.promise;
  const run = { profileId, session, revision };
  run.promise = (async () => {
    const names = (store.activeProfile?.proxies || []).map((p) => p.name);
    const result = Object.create(null);
    let next = 0;
    const worker = async () => {
      while (next < names.length && current()) {
        const name = names[next++];
        const delay = await nodeDelay(name);
        if (!current()) return;
        result[name] = delay;
        send('delay', { name, delay, profileId, connectedAt: session, proxyRevision: revision, checkedAt: Date.now() });
      }
    };
    await Promise.all(Array.from({ length: Math.min(DELAY_PARALLEL, names.length) }, worker));
    return current() ? result : null;
  })().finally(() => { if (delayRun === run) delayRun = null; });
  delayRun = run;
  return run.promise;
}

function routingTransaction(change) {
  return serial(async () => {
    const current = store.data;
    const prepared = prepareRoutingChange(current, change, (previous, next) => {
      for (const oldRule of previous.appRules.filter((rule) => rule.killSwitch)) {
        const same = next.appRules.find((rule) => rule.process.toLowerCase() === oldRule.process.toLowerCase()
          && rule.path?.toLowerCase() === oldRule.path?.toLowerCase() && rule.action === 'vpn' && !rule.trustedWifi);
        if (!same) throw new Error('Профиль меняет защищённое приложение. Сначала выключите его Kill Switch');
        same.killSwitch = true;
      }
      if (connected) validateExitRules(next, next.settings);
    });
    if (!prepared) return false;
    const changes = previewChanges(current, prepared.draft);
    for (const item of changes) pendingAppConnections.add(item.process.toLowerCase());
    return commitRoutingChange({
      data: () => store.data,
      prepared,
      apply: async () => {
        if (connected) await assignProbePorts();
        await refreshAppNetwork();
      },
      save: () => store.save(),
      announce: broadcast,
    });
  });
}

function copyRoutingProfile(draft, id, manual) {
  const profile = draft.routingProfiles.find((item) => item.id === id);
  if (!profile) throw new Error('Профиль маршрутизации не найден');
  draft.appRules = structuredClone(profile.rules);
  draft.routingGroups = structuredClone(profile.groups);
  draft.activeRoutingProfile = id;
  draft.routingManual = manual;
}

function applyRoutingProfile(id, manual) {
  return routingTransaction((draft) => copyRoutingProfile(draft, id, manual));
}

async function refreshRoutingAutomation() {
  const temporary = Object.entries(store.data.temporaryRoutes);
  const time = Date.now();
  const untilClose = temporary.filter(([, route]) => !route.until);
  const processes = untilClose.length ? await runningProcesses().catch(() => null) : [];
  const liveNames = processes && new Set(processes.map(({ process }) => process.toLowerCase()));
  const expired = temporary.filter(([process, route]) => route.until ? route.until <= time : liveNames && !liveNames.has(process));
  const suggested = automaticProfile(store.data, uplinks);
  if (!expired.length && !(suggested?.mode === 'auto' && suggested.profileId !== store.data.activeRoutingProfile)) return;
  await routingTransaction((draft) => {
    let changed = false;
    for (const [process, previous] of expired) {
      const current = draft.temporaryRoutes[process];
      // A replacement may look identical (same app and action until it
      // exits). A new instance should never be removed by the old check.
      if (current && (previous.instance ? current.instance === previous.instance
        : !current.instance && current.action === previous.action && current.until === previous.until)) {
        delete draft.temporaryRoutes[process];
        changed = true;
      }
    }
    const match = automaticProfile(draft, uplinks);
    if (match?.mode === 'auto' && match.profileId !== draft.activeRoutingProfile) {
      copyRoutingProfile(draft, match.profileId, false);
      changed = true;
    }
    return changed ? undefined : NO_ROUTE_CHANGE;
  });
}

function scanSubscriptions() {
  if (!core.running || store.data.activeProfileId !== MERGED) throw new Error('Подключите режим «Все подписки»');
  if (subscriptionScan) return subscriptionScan;
  const profiles = shortlist(store.data.profiles, subscriptionScores);
  const checked = new Set(profiles.map(({ id }) => id));
  const selected = store.activeProfile.proxies;
  const nodes = selected.filter((proxy) => checked.has(proxy.sourceProfile));
  const session = connectedAt;
  const revision = proxyRevision;
  const current = () => core.running && connected && connectedAt === session &&
    store.data.activeProfileId === MERGED && proxyRevision === revision;
  subscriptionScan = (async () => {
    let next = 0;
    const delays = Object.create(null);
    const worker = async () => {
      while (current() && next < nodes.length) {
        const { name } = nodes[next++];
        delays[name] = await nodeDelay(name);
        if (current()) send('delay', { name, delay: delays[name], profileId: MERGED, connectedAt: session, proxyRevision: revision, checkedAt: Date.now() });
      }
    };
    await Promise.all(Array.from({ length: Math.min(DELAY_PARALLEL, nodes.length) }, worker));
    if (!current()) return;
    const ranked = rankSubscriptions(profiles, nodes, delays);
    subscriptionScores = { ...subscriptionScores, ...Object.fromEntries(ranked.map((score) => [score.id, { ...score, checkedAt: Date.now() }])) };
    const before = preferredSubscription;
    preferredSubscription = ranked.find(({ working }) => working > 0)?.id || null;
    if (before !== preferredSubscription && (selectedNodeFor(store.activeProfile) || AUTO) === AUTO) {
      try { await applyConfig(); } catch (error) { preferredSubscription = before; throw error; }
    }
  })().finally(() => { subscriptionScan = null; broadcast(); });
  broadcast();
  return subscriptionScan;
}

// ---------- IPC ----------

function handle(channel, fn) {
  ipcMain.handle(channel, async (_e, ...args) => {
    try {
      return { ok: true, data: await fn(...args) };
    } catch (e) {
      return { ok: false, error: e.message, code: e.code };
    }
  });
}

const applicationCatalog = createApplicationCatalog({
  running: runningProcesses,
  installed: installedApps,
  loadIcon: async (file) => {
    const icon = await app.getFileIcon(file, { size: 'normal' });
    return icon.isEmpty() ? undefined : icon.toDataURL();
  },
});

function registerIpc() {
  handle('state:get', () => publicState());
  handle('vpn:toggle', toggle);
  handle('vpn:connect', connect);
  handle('vpn:disconnect', userDisconnect);
  handle('settings:set', setSettings);
  handle('profile:add', (url, name) => addProfile(url, name));
  handle('profile:update', (id) => (id === MERGED ? updateAllProfiles() : refreshProfile(id)));
  handle('profile:updateAll', updateAllProfiles);
  handle('profile:scan', scanSubscriptions);
  handle('profile:remove', async (id) => {
    const target = store.data.profiles.find((profile) => profile.id === id);
    if (!target) return;
    if (!await ask(win, {
      kind: 'danger', title: 'Halo VPN · Подписки', message: 'Удалить подписку?',
      detail: `«${target.name}» исчезнет из Halo. Чтобы добавить подписку снова, понадобится её ссылка.`,
      accept: 'Удалить', cancel: 'Отмена',
    })) return;
    return serial(async () => {
      if (id === MERGED) throw new Error('«Все подписки» исчезнут сами, когда останется одна подписка');
      const index = store.data.profiles.findIndex((profile) => profile.id === id);
      if (index < 0) return;
      const removed = store.data.profiles[index];
      const previous = store.data.activeProfileId;
      const beforePreferred = preferredSubscription;
      const affectsActive = previous === id || previous === MERGED;
      if (core.running && store.data.profiles.length === 1) await disconnectNow();
      store.data.profiles = store.data.profiles.filter((p) => p.id !== id);
      if (previous === id || (previous === MERGED && store.data.profiles.length < 2)) {
        store.data.activeProfileId = store.data.profiles[0]?.id || null;
      }
      if (preferredSubscription === id) preferredSubscription = null;
      try {
        if (affectsActive) {
          await applyConfig();
          await applySelectedNode();
        }
        store.save();
      } catch (error) {
        store.data.profiles.splice(index, 0, removed);
        store.data.activeProfileId = previous;
        preferredSubscription = beforePreferred;
        const failures = [];
        if (affectsActive) {
          try {
            await applyConfig();
            await applySelectedNode();
          } catch (restoreError) {
            failures.push(restoreError.message);
          }
        }
        try { store.save(); } catch (restoreError) { failures.push(restoreError.message); }
        broadcast();
        const reason = failures.length ? `. Не удалось восстановить: ${failures.join(' / ')}` : '';
        throw new Error(`Подписка не удалена: ${error.message}${reason}`, { cause: error });
      }
      delete subscriptionScores[id];
      notified.delete(`${id}:quota`);
      notified.delete(`${id}:expire`);
      broadcast();
    });
  });
  handle('profile:select', (id) => serial(() => selectProfile(id)));
  handle('apps:wifi', async () => (await currentUplinks()).wifi || null);
  handle('apps:adapters', currentAdapters);
  handle('routing:preview', (id) => {
    const data = store.data;
    const profile = data.routingProfiles.find((item) => item.id === id);
    if (!profile) throw new Error('Профиль маршрутизации не найден');
    return previewChanges(data, { ...data, appRules: profile.rules, routingGroups: profile.groups });
  });
  handle('routing:profile', (id, name) => routingTransaction((draft) => {
    if (typeof name !== 'string' || !name.trim() || name.trim().length > 80) throw new Error('Введите имя профиля');
    const previous = draft.routingProfiles.find((item) => item.id === id);
    if (id && !previous) throw new Error('Профиль маршрутизации не найден');
    if (previous) previous.name = name.trim();
    else {
      if (draft.routingProfiles.length >= 50) throw new Error('Можно сохранить до 50 профилей');
      draft.routingProfiles.push({ id: crypto.randomUUID(), name: name.trim(), ...snapshot(draft) });
    }
  }));
  handle('routing:apply', (id) => applyRoutingProfile(id, true));
  handle('routing:copy', (id, name) => routingTransaction((draft) => {
    const profile = draft.routingProfiles.find((item) => item.id === id);
    if (!profile || typeof name !== 'string' || !name.trim() || name.trim().length > 80) throw new Error('Выберите профиль и имя копии');
    if (draft.routingProfiles.length >= 50) throw new Error('Можно сохранить до 50 профилей');
    draft.routingProfiles.push({ ...structuredClone(profile), name: name.trim(), id: crypto.randomUUID() });
  }));
  handle('routing:auto', () => routingTransaction((draft) => { draft.routingManual = false; }));
  handle('routing:bind', ({ networkId, profileId, mode, priority }) => routingTransaction((draft) => {
    const adapter = adapters.find((item) => item.id === networkId && item.ready);
    if (profileId && (!adapter && networkId !== '*' || !draft.routingProfiles.some((item) => item.id === profileId))) throw new Error('Сеть или профиль недоступны');
    draft.routingBindings = draft.routingBindings.filter((item) => item.networkId !== networkId);
    if (profileId) draft.routingBindings.push({
      networkId, name: adapter?.name || adapter?.interfaceName || 'Неизвестная сеть', profileId,
      mode: mode === 'auto' ? 'auto' : 'ask', priority: Math.min(100, Math.max(0, Number(priority) || 0)),
    });
    draft.routingManual = false;
  }));
  handle('routing:group', ({ id, name, action, country, trust }) => routingTransaction((draft) => {
    const previous = draft.routingGroups.find((item) => item.id === id);
    if (name === null) {
      if (draft.appRules.some((rule) => rule.groupId === id)) throw new Error('Сначала переназначьте приложения группы');
      draft.routingGroups = draft.routingGroups.filter((item) => item.id !== id);
      return;
    }
    if (typeof name !== 'string' || !name.trim() || !['wifi', 'ethernet', 'vpn', 'block', 'direct', 'rules'].includes(action)) throw new Error('Укажите имя и маршрут');
    if (country && !/^[A-Z]{2}$/.test(country)) throw new Error('Введите двухбуквенный код страны');
    if (trust && !uplinks.wifi?.id) throw new Error('Доверенная сеть Wi-Fi недоступна');
    const group = { id: previous?.id || crypto.randomUUID(), name: name.trim().slice(0, 80), action, country: country || undefined,
      trustedWifi: trust ? { id: uplinks.wifi.id, name: uplinks.wifi.name } : trust === false ? undefined : previous?.trustedWifi };
    if (previous) Object.assign(previous, group); else draft.routingGroups.push(group);
  }));
  handle('routing:temporary', async ({ process, action, duration }) => {
    if (action !== null && !ROUTES.includes(action)) throw new Error('Выберите временный маршрут');
    if (action && ![15, 30, 60, 'process'].includes(duration)) throw new Error('Недопустимая длительность');
    const key = String(process).toLowerCase();
    if (action && duration === 'process' && !(await runningProcesses()).some((item) => item.process.toLowerCase() === key)) throw new Error('Приложение должно быть запущено');
    return routingTransaction((draft) => {
      if (!draft.appRules.some((item) => item.process.toLowerCase() === key)) throw new Error('Правило не найдено');
      if (action) draft.temporaryRoutes[key] = {
        action, until: duration === 'process' ? null : Date.now() + duration * 60000, instance: crypto.randomUUID(),
      };
      else delete draft.temporaryRoutes[key];
    });
  });
  handle('routing:traffic', ({ from, to }) => {
    const date = /^\d{4}-\d{2}-\d{2}$/;
    const today = localDay(Date.now());
    return trafficTotals(store.data.trafficUsage, date.test(from) ? from : today, date.test(to) ? to : today);
  });
  handle('routing:traffic:reset', () => serial(resetTrafficUsage));
  handle('routing:export', async () => {
    const { filePath, canceled } = await dialog.showSaveDialog(win, { defaultPath: 'halo-routing.json', filters: [{ name: 'Правила Halo', extensions: ['json'] }] });
    if (canceled) return false;
    const data = store.data;
    await fs.writeFile(filePath, JSON.stringify({ format: 'halo-routing', version: 1, ...snapshot(data), profiles: data.routingProfiles }, null, 2), 'utf8');
    return true;
  });
  handle('routing:import:preview', async () => {
    const { filePaths, canceled } = await dialog.showOpenDialog(win, { properties: ['openFile'], filters: [{ name: 'Правила Halo', extensions: ['json'] }] });
    if (canceled || !filePaths[0]) return null;
    const token = importPreviews.begin();
    const file = filePaths[0];
    if ((await fs.stat(file)).size > 2 * 1024 * 1024) throw new Error('Файл маршрутизации слишком большой');
    const data = readExport(JSON.parse(await fs.readFile(file, 'utf8')));
    const localAdapters = await currentAdapters();
    importPreviews.publish(token, data);
    return {
      token, profiles: data.profiles.length, groups: data.groups.length, adapters: localAdapters,
      rules: data.rules.map((rule) => ({ ...rule, pathFound: availableExe(rule.path), adapterFound: localAdapters.some((item) => item.adapterId === rule.adapterId),
        replaces: store.data.appRules.some((item) => item.process.toLowerCase() === rule.process.toLowerCase()) })),
    };
  });
  handle('routing:import:apply', async ({ token, mappings, skipped }) => {
    const preview = importPreviews.open(token);
    const { data } = preview;
    let committed = false;
    try {
      const devices = await currentAdapters();
      const skip = new Set(skipped || []);
      for (const rule of data.rules) {
        if (skip.has(rule.process)) continue;
        const mapping = mappings.find((item) => item.process === rule.process);
        if (mapping?.path) {
          if (!availableExe(mapping.path) || path.win32.basename(mapping.path).toLowerCase() !== rule.process.toLowerCase()) throw new Error('Выберите подходящий файл .exe');
          rule.path = mapping.path;
        } else if (!availableExe(rule.path)) delete rule.path;
        if (mapping?.adapterId) {
          if (!devices.some((item) => item.adapterId === mapping.adapterId && item.kind === rule.action)) throw new Error('Адаптер недоступен');
          rule.adapterId = mapping.adapterId;
        }
      }
      const result = await routingTransaction((draft) => {
        preview.assertCurrent();
        const incoming = data.rules.filter((rule) => !skip.has(rule.process));
        const groupMap = new Map(data.groups.map((group) => [group.id, crypto.randomUUID()]));
        for (const group of data.groups) draft.routingGroups.push({ ...group, id: groupMap.get(group.id) });
        const processes = new Set(incoming.map((rule) => rule.process.toLowerCase()));
        draft.appRules = [...draft.appRules.filter((rule) => !processes.has(rule.process.toLowerCase())),
          ...incoming.map((rule) => ({ ...rule, groupId: groupMap.get(rule.groupId) }))];
        if (draft.routingProfiles.length + data.profiles.length > 50) throw new Error('Слишком много профилей');
        for (const profile of data.profiles) draft.routingProfiles.push({ ...profile, id: crypto.randomUUID() });
      });
      committed = true;
      return result;
    } finally {
      preview.finish(committed);
    }
  });
  handle('apps:firewall:get', (process) => firewallStatus(store.data.appRules.find((rule) => rule.process === process)?.path));
  handle('apps:firewall:set', (appProcess, enable) => serial(async () => {
    if (process.platform !== 'win32') throw new Error('Kill Switch для приложений доступен в Windows');
    const rule = store.data.appRules.find((item) => item.process === appProcess);
    if (!rule?.path) throw new Error('Добавьте приложение выбором файла .exe');
    if (enable === true) {
      if (rule.action !== 'vpn') throw new Error('Для Kill Switch выберите маршрут VPN');
      if (rule.vpnExit) throw new Error('Для системного Kill Switch выберите основной выход Halo');
      if (rule.trustedWifi) throw new Error('Сначала выключите Kill Switch по сети Wi-Fi для этого приложения');
      const own = [process.execPath, core.binPath, service.exePath].map((file) => path.resolve(file).toLowerCase());
      if (own.includes(path.resolve(rule.path).toLowerCase())) throw new Error('Нельзя применять Kill Switch к файлам самого Halo');
      if (!store.data.appRules.some((item) => item.killSwitch)) await checkKillSwitchPort(store.data.settings.mixedPort);
      const before = rule.killSwitch;
      rule.killSwitch = true;
      try {
        if (connected) await applyConfig();
        await configureFirewall(rule.path, true);
      } catch (error) {
        rule.killSwitch = before;
        if (connected) await applyConfig().catch(() => {});
        throw error;
      }
      try { store.save(); } finally { broadcast(); }
      return 'configured';
    }
    if (enable !== false) throw new Error('Некорректное состояние Kill Switch');
    const status = await configureFirewall(rule.path, false);
    rule.killSwitch = false;
    try {
      store.save();
      if (connected) await applyConfig();
    } finally {
      broadcast();
    }
    return status;
  }));
  handle('apps:exit:set', (name, mode, value) => routingTransaction((draft) => {
    if (process.platform !== 'win32') throw new Error('Отдельные выходы приложений доступны в Windows');
    const rule = draft.appRules.find((item) => item.process === name);
    if (!rule) throw new Error('Правило приложения не найдено');
    if (mode === 'main') {
      delete rule.vpnExit;
      return;
    }
    if (rule.killSwitch) throw new Error('Сначала выключите системный Kill Switch для этого приложения');
    if (mode === 'stable') {
      rule.vpnExit = { mode, tolerance: validate.pingTolerance(value ?? 200) };
    } else if (mode === 'country' && typeof value === 'string' && /^[A-Z]{2}$/.test(value)) {
      rule.vpnExit = { mode, country: value };
    } else if (mode === 'node' && store.activeProfile?.proxies.some((proxy) => proxy.name === value)) {
      rule.vpnExit = { mode, name: value, profileId: store.activeProfile.id };
    } else throw new Error('Выберите страну или сервер из списка');
    rule.action = 'vpn';
    rule.inheritRoute = false;
    rule.routeUpdatedAt = Date.now();
  }));
  handle('apps:preview-rule', previewRule);
  handle('apps:primary', async (process) => {
    delete decisions[String(process).toLowerCase()];
    await refreshAppNetwork(process);
  });
  handle('apps:observed', (process) => appObservations.get(String(process).toLowerCase()) || null);
  handle('apps:network-events:clear', () => { store.data.networkEvents = []; store.save(); broadcast(); });
  handle('apps:probe', async (kind) => {
    if (!connected || !Object.hasOwn(CHANNELS, kind)) throw new Error('Подключите Halo, чтобы проверить выход');
    const config = appliedConfig;
    const listener = config?.listeners?.find(({ name }) => name === `halo-probe-${kind}`);
    try {
      const result = await probeExit(listener);
      if (!connected || appliedConfig !== config) throw new Error('Конфигурация изменилась во время проверки');
      const adapter = config.proxies.find(({ name }) => name === CHANNELS[kind])?.['interface-name'];
      return { ...result, route: adapter || 'VPN' };
    } catch (error) {
      throw new Error(listener ? 'Не удалось проверить выход по этому каналу' : error.message);
    }
  });
  handle('apps:rule', (input) => serial(async () => {
    const { process, name, icon, path: exePath, action, trust, expectedWifiId, adapterId, fallback, country, returnMode, groupId, inheritRoute } = input;
    if (typeof process !== 'string' || !/^[^,()\\/\r\n]+\.exe$/i.test(process)) throw new Error('Некорректное имя программы');
    if (action !== null && !['vpn', 'rules', 'direct', 'block', 'wifi', 'ethernet'].includes(action)) throw new Error('Неизвестный маршрут');
    const network = trust ? (await currentUplinks()).wifi : null;
    if (trust && (!network || network.id !== expectedWifiId)) throw new Error('Сеть Wi-Fi изменилась. Откройте настройки правила ещё раз');
    const rules = store.data.appRules;
    const matches = (rule) => rule.process.toLowerCase() === process.toLowerCase();
    const previous = rules.find(matches);
    const nextPath = exePath ?? previous?.path;
    if (previous?.killSwitch && (action !== 'vpn' || nextPath?.toLowerCase() !== previous.path?.toLowerCase() || trust)) {
      throw new Error('Выключите Kill Switch перед сменой маршрута, файла приложения или доверенной сети');
    }
    if (action === null && previous?.path && ['configured', 'partial'].includes(await firewallStatus(previous.path))) {
      throw new Error('Сначала снимите системную блокировку этого приложения');
    }
    if (adapterId != null && !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(adapterId)) throw new Error('Некорректный идентификатор адаптера');
    const next = { process, name, icon, path: nextPath, action, killSwitch: previous?.killSwitch, routeUpdatedAt: Date.now() };
    if (action === 'vpn' && previous?.vpnExit) next.vpnExit = previous.vpnExit;
    next.groupId = groupId === undefined ? previous?.groupId : store.data.routingGroups.find((group) => group.id === groupId)?.id;
    next.inheritRoute = next.groupId && (inheritRoute ?? (action === previous?.action && previous?.inheritRoute));
    next.adapterId = adapterId === undefined && previous?.action === action ? previous.adapterId : adapterId || undefined;
    if (ROUTES.includes(action)) {
      const backup = fallback === undefined ? previous?.fallback : fallback;
      const policyCountry = country === undefined ? previous?.country : country;
      if (backup && !['block', ...ROUTES.filter((route) => route !== action)].includes(backup)) {
        if (fallback !== undefined) throw new Error('Выберите другой резервный маршрут');
      } else if (backup) next.fallback = backup;
      if (policyCountry && !/^[A-Z]{2}$/.test(policyCountry)) throw new Error('Введите двухбуквенный код страны');
      if (policyCountry) next.country = policyCountry;
      next.returnMode = (returnMode || previous?.returnMode) === 'manual' ? 'manual' : 'automatic';
    }
    if (trust) next.trustedWifi = { id: network.id, name: network.name };
    else if (trust === undefined && previous?.trustedWifi) next.trustedWifi = previous.trustedWifi;
    store.data.appRules = action === null ? rules.filter((rule) => !matches(rule))
      : previous ? rules.map((rule) => matches(rule) ? next : rule) : [...rules, next];
    let attempted = false;
    try {
      if (connected) await assignProbePorts();
      attempted = true;
      await refreshAppNetwork(process);
      store.save();
    } catch (error) {
      store.data.appRules = rules;
      const recovery = [];
      if (connected) {
        try { await assignProbePorts(); }
        catch (restoreError) { recovery.push(restoreError.message); }
      }
      if (attempted) {
        try { await refreshAppNetwork(process); }
        catch (restoreError) { recovery.push(restoreError.message); }
      }
      try { store.save(); }
      catch (restoreError) { recovery.push(restoreError.message); }
      const reason = recovery.length ? `. Не удалось восстановить: ${recovery.join(' / ')}` : '';
      throw new Error(`Правило приложения не применено: ${error.message}${reason}`, { cause: error });
    } finally {
      broadcast();
    }
    return true;
  }));
  handle('sites:set', async (sites) => {
    store.data.userSites = validate.userSites(sites);
    store.save();
    await applyConfig().catch(() => {});
    broadcast();
  });
  handle('sites:change', ({ domain: rawDomain, action }) => serial(async () => {
    const domain = validate.siteDomain(rawDomain);
    if (!domain || ![null, 'vpn', 'direct'].includes(action)) throw new Error('Введите корректный адрес сайта');
    const sites = store.data.userSites.filter((entry) => entry.domain !== domain);
    if (action) sites.push({ domain, action });
    const previous = store.data.userSites;
    store.data.userSites = sites;
    try {
      store.save();
    } catch (error) {
      store.data.userSites = previous;
      throw error;
    }
    try {
      await applyConfig();
    } catch (error) {
      store.data.userSites = previous;
      try {
        store.save();
        await applyConfig();
      } catch (rollback) {
        throw new Error(`${error.message}; не удалось восстановить правила: ${rollback.message}`, { cause: error });
      }
      throw error;
    } finally {
      broadcast();
    }
    return true;
  }));
  handle('apps:running', () => applicationCatalog('running'));
  handle('apps:pickExe', async () => {
    const r = await dialog.showOpenDialog(win, { filters: [{ name: 'Программы', extensions: ['exe'] }], properties: ['openFile'] });
    if (r.canceled || !r.filePaths[0]) return null;
    const p = r.filePaths[0];
    let icon;
    try {
      icon = (await app.getFileIcon(p, { size: 'normal' })).toDataURL();
    } catch {
      /* без иконки */
    }
    return { process: path.basename(p), name: path.basename(p, '.exe'), path: p, icon };
  });
  handle('proxies:get', readProxySnapshot);
  handle('proxy:select', (name) => selectNode(String(name)));
  handle('proxy:testAll', testAllDelays);
  handle('proxy:test', async (name) => {
    if (!connected || !core.running) throw new Error('Подключитесь, чтобы проверить задержку');
    const session = connectedAt;
    const profileId = store.data.activeProfileId;
    const revision = proxyRevision;
    if (typeof name !== 'string' || !store.activeProfile?.proxies.some((proxy) => proxy.name === name)) {
      throw new Error('Этот сервер больше не входит в активную подписку');
    }
    const delay = await nodeDelay(name);
    if (!connected || !core.running || connectedAt !== session || store.data.activeProfileId !== profileId ||
        proxyRevision !== revision) return null;
    send('delay', { name, delay, profileId, connectedAt: session, proxyRevision: revision, checkedAt: Date.now() });
    return delay;
  });
  handle('check:ip', checkIp);
  handle('check:site', checkSite);
  handle('conflicts:refresh', async () => {
    await refreshConflicts();
    return conflicts;
  });
  handle('apps:installed', () => applicationCatalog('installed'));
  handle('profile:rename', (id, name) => serial(() => {
    const profile = store.data.profiles.find((item) => item.id === id);
    if (!profile) throw new Error('Подписка не найдена');
    const next = String(name ?? '').trim().slice(0, 60);
    if (!next) throw new Error('Введите имя подписки');
    if (profile.name === next) return true;
    const previous = profile.name;
    profile.name = next;
    try {
      store.save();
    } catch (error) {
      profile.name = previous;
      throw new Error(`Не удалось переименовать подписку: ${error.message}`, { cause: error });
    }
    broadcast();
    return true;
  }));
  handle('connections:get', readConnections);
  handle('connections:close', (session, id) => serial(() => closeConnection(session, id)));
  handle('check:services', checkServices);
  handle('check:speed', speedTest);
  handle('core:logs', () => core.logs);
  handle('core:api-rules', () => core.api('GET', '/rules'));
  handle('admin:relaunch', async () => {
    if (process.platform !== 'win32') throw new Error('В Linux запустите Halo через sudo или выдайте ядру право CAP_NET_ADMIN');
    if (await isAdmin()) return;
    const args = [...(isDev ? [`"${path.join(__dirname, '..')}"`] : []), `--halo-relaunch-from=${process.pid}`];
    if (connected) args.push('--halo-reconnect');
    await relaunchAsAdmin(process.execPath, args);
    if (connected || proxySetByUs) await disconnect();
    quitting = true;
    app.quit();
  });
  handle('service:info', refreshService);
  const serviceActions = createServiceActions({
    queue: serial,
    assertWindows: () => {
      if (process.platform !== 'win32') throw new Error('Служба Halo доступна в Windows');
    },
    cancelReconnect: () => { autoConnectGeneration++; crashRecoveryAttempt = 0; },
    connected: () => connected,
    viaService: () => core.viaService,
    disconnect: disconnectNow,
    connect: connectNow,
    readInfo: () => service.info(),
    install: () => service.install(),
    uninstall: () => service.uninstall(),
    refresh: refreshService,
    setTun: () => setSettingsNow({ tun: true }),
  });
  handle('service:install', serviceActions.install);
  handle('service:enable-tun', serviceActions.enableTun);
  handle('service:uninstall', serviceActions.uninstall);
  handle('open:external', (url) => {
    const safe = validate.externalUrl(url);
    if (!safe) throw new Error('Эту ссылку нельзя открыть');
    return shell.openExternal(safe);
  });
  handle('update:check', () => recoveryRun ? updater.state : updater.check());
  handle('geo:update', refreshGeo);
  handle('update:download', () => {
    if (recoveryRun) throw new Error('Дождитесь сохранения комплекта восстановления.');
    return updater.download();
  });
  handle('update:install', installUpdate);
  handle('update:page', openUpdatePage);
  handle('update:recovery', openUpdateRecovery);
  handle('update:recovery:prepare', prepareFirstRecovery);
  handle('clipboard:read', () => clipboard.readText());
  handle('clipboard:write', (text) => clipboard.writeText(String(text)));
  handle('win:minimize', () => win.minimize());
  handle('win:maximize', () => (win.isMaximized() ? win.unmaximize() : win.maximize()));
  handle('win:close', () => win.hide());
}

// ---------- Обновление Halo ----------

function createUpdater() {
  updater = new Updater({
    currentVersion: app.getVersion(),
    repo: repoFromPackage(pkg),
    downloadDir: path.join(app.getPath('userData'), 'updates'),
    getFetch: networkFetch,
    canInstall: app.isPackaged && process.platform === 'win32',
    offline: bundledGeo(),
    officialAssets: true,
  });
  appUpdates = createAppUpdates({
    updater,
    enabled: () => store.data.settings.autoUpdateApp && !quitting && !process.env.HALO_SNAP,
    session: () => connected ? connectedAt : null,
    confirm: (version, automatic) => ask(win, {
      kind: 'update', title: 'Halo VPN · Обновление',
      message: `Перезапустить Halo VPN для обновления до версии ${version}?`,
      detail: 'Соединение прервётся на время установки. После перезапуска Halo попробует подключиться снова.',
      accept: 'Перезапустить и обновить', cancel: automatic ? 'При отключении' : 'Отмена',
    }),
    prepare: () => stageRecovery(updater.state.current),
    commit: installUpdateNow,
  });
  // 2.0.9 is the supported fallback on the first 2.1 release, before users
  // have ever run the new updater. Downloading it is always opt-in.
  if (updater.canInstall && app.getVersion() === '2.1.0') updater.set({ recoveryFallback: '2.0.9' });
  let lastStatus = updater.state.status;
  let preparing = false;
  updater.on('state', (state) => {
    if (state.status === lastStatus && !!state.preparingRecovery === preparing) {
      send('update', state); // прогресс загрузки — без пересылки всего состояния
      return;
    }
    const statusChanged = lastStatus !== state.status;
    lastStatus = state.status;
    preparing = !!state.preparingRecovery;
    if (statusChanged && state.status === 'available' && !(appUpdates.checking && state.canInstall) && store.data.updateNotified !== state.latest) {
      store.data.updateNotified = state.latest;
      try { store.save(); } catch { /* the notification cache doesn't invalidate the release */ }
      try { notify(APP_NAME, `Доступна новая версия ${state.latest}. Обновить можно в настройках.`, 'update'); }
      catch { /* the release is still shown in Settings */ }
    }
    if (statusChanged && state.status === 'ready' && !appUpdates.checking) {
      try { notify(APP_NAME, `Обновление ${state.latest} скачано. Установите его из настроек или меню в трее.`, 'update'); }
      catch { /* a notification error must not turn a verified installer into a download error */ }
    }
    broadcast();
  });
  updater.cleanup();
  if (updater.canInstall) {
    recoveryInfo(updater.downloadDir, updater.state.current, updater.offline).then(async (kit) => {
      if (!kit || !(await matchesInstaller(path.join(kit.directory, kit.file), kit.sha256))) return;
      updater.set({ recoveryVersion: kit.version });
      await pruneRecovery(updater.downloadDir, kit.version, updater.offline);
    }).catch(() => {});
  }
}

async function openUpdateRecovery() {
  const kit = await recoveryInfo(updater.downloadDir, updater.state.current, updater.offline);
  if (!kit || !(await matchesInstaller(path.join(kit.directory, kit.file), kit.sha256))) {
    updater.set({ recoveryVersion: undefined });
    throw new Error('Предыдущий установщик недоступен или изменился. Возьмите его со страницы релизов GitHub.');
  }
  const problem = await shell.openPath(kit.directory);
  if (problem) throw new Error('Не удалось открыть папку восстановления Halo.');
  return true;
}

function scheduledUpdateCheck() {
  if (!store.data.settings.autoUpdateApp || process.env.HALO_SNAP || recoveryRun) return;
  appUpdates.check().catch((error) => {
    if (updater.state.status === 'ready' && !quitting) notify(APP_NAME, error.message);
  });
}

function openUpdatePage() {
  const page = validate.externalUrl(updater.state.page) || (updater.repo ? `https://github.com/${updater.repo}/releases/latest` : null);
  if (!page) throw new Error('Страница релизов не указана');
  return shell.openExternal(page);
}

/** Restore the system proxy before passing control to the requested installer. */
function installUpdate() {
  return appUpdates.install();
}

// Preparing a fallback or installing an update touches the same local kit.
let recoveryRun = null;
function stageRecovery(version) {
  if (recoveryRun?.version === version) return recoveryRun.promise;
  if (recoveryRun) return Promise.reject(new Error('Дождитесь сохранения другого установщика.'));
  const task = { version };
  recoveryRun = task;
  updater.set({ preparingRecovery: true, recoveryProgress: undefined, error: undefined, diagnostic: undefined });
  task.promise = prepareUpdateRecovery({
    root: updater.downloadDir, repo: updater.repo, current: version, offline: updater.offline,
    getFetch: networkFetch,
    progress: (recoveryProgress) => updater.set({ recoveryProgress }),
    saveSettings: (file) => serial(async () => {
      if (quitting) throw new Error('Halo уже закрывается');
      await fs.writeFile(file, JSON.stringify(store.data, null, 2), { mode: 0o600, flag: 'wx', flush: true });
    }),
  }).catch((error) => {
    const suffix = typeof error?.safeMessage === 'string' ? ` ${error.safeMessage}` : '';
    const message = `Не удалось сохранить прежний установщик и копию настроек. VPN не отключён.${suffix}`;
    updater.set({ error: message, diagnostic: { phase: 'launch', code: 'RECOVERY_PREP_FAILED' } });
    throw new Error(message);
  }).finally(() => {
    if (recoveryRun === task) recoveryRun = null;
    updater.set({ preparingRecovery: false, recoveryProgress: undefined });
  });
  return task.promise;
}

async function prepareFirstRecovery() {
  const version = updater.state.recoveryFallback;
  if (!updater.canInstall || !version || quitting || appUpdates.installing || updater.downloading || updater.checking) {
    throw new Error('Комплект восстановления сейчас недоступен.');
  }
  const kit = await stageRecovery(version);
  updater.set({ recoveryVersion: kit.version });
  return true;
}

async function installUpdateNow(allowed) {
  let wasConnected = false;
  let disconnected = false;
  let generation;
  try {
    const started = await serial(async () => {
      if (quitting) throw new Error('Halo уже закрывается');
      if (!allowed()) return false;
      wasConnected = connected;
      quitting = true;
      generation = ++autoConnectGeneration;
      await disconnectNow();
      disconnected = true;
      if (wasConnected) {
        store.data.updateReconnect = { version: updater.state.latest, at: Date.now() };
        store.save();
      }
      return true;
    });
    if (!started) return 'retry';
    await updater.launchInstaller();
  } catch (error) {
    if (generation === undefined) throw error;
    quitting = false;
    if (store.data.updateReconnect) {
      delete store.data.updateReconnect;
      try { store.save(); } catch { /* the marker cannot match the old version */ }
    }
    if (wasConnected && disconnected && generation === autoConnectGeneration) {
      try { await connect(); }
      catch (reconnectError) {
        throw new Error(`${error.message}. Не удалось восстановить VPN: ${reconnectError.message}`, { cause: error });
      }
    }
    throw error;
  }
  app.quit();
}

let startupReady = false;
let launchQueue = Promise.resolve();
const pendingLaunches = [];

function acceptLaunch(argv, raiseWindow = false) {
  if (!startupReady) {
    // OS launches can arrive while abandoned proxy recovery is still reading settings.
    if (pendingLaunches.length < 8) pendingLaunches.push({ argv, raiseWindow });
    return;
  }
  if (quitting) return;
  if (raiseWindow) showWindow();
  launchQueue = launchQueue.then(() => {
    if (!quitting) return handleDeepLink(argv);
  }).catch((error) => send('error', { message: error.message }));
}

app.on('second-instance', (_e, argv) => acceptLaunch(argv, true));

// Имя в уведомлениях Windows берётся у ярлыка с этим AppUserModelId (appId из сборки).
app.setAppUserModelId('app.halo.vpn');

app.whenReady().then(async () => {
  await waitForHandoff(handoffPid);
  if (!app.requestSingleInstanceLock()) {
    app.quit();
    return;
  }
  const userData = app.getPath('userData');
  let proxyRecoveryError;
  try {
    await recoverWindowsProxy(userData);
  } catch (error) {
    proxySetByUs = true; // Allow the normal cleanup loop and connect retry to try again.
    proxyRecoveryError = error.message;
  }
  store = new Store(userData);
  if (!proxyRecoveryError && store.data.settings.systemProxy) {
    try { await recoverOrphanedSystemProxy(store.data.settings.mixedPort); }
    catch (error) {
      proxyRecoveryError = error.message;
      proxySetByUs = true;
    }
  }
  const resumeAfterUpdate = takeUpdateReconnect(store, app.getVersion());
  if (store.recovered) {
    setTimeout(() => notify(APP_NAME, `Файл настроек был повреждён и сброшен. Копия сохранена: ${store.recovered}`), 3000);
  }
  service = new ServiceClient({
    exePath: resource('service', 'halo-service.exe'),
    corePath: coreBin(),
    secretFile: path.join(app.getPath('userData'), 'service.key'),
  });
  core = new Core({ binPath: coreBin(), workDir: path.join(app.getPath('userData'), 'core'), service: process.platform === 'win32' ? service : null });
  selectGeo(geoRoot()).then((selected) => {
    if (!installedGeo && selected) { installedGeo = selected; broadcast(); }
  }).catch(() => {});
  core.on('traffic', (t) => { if (connected) send('traffic', t); });
  core.on('log', (l) => send('log', l));
  core.on('exit', ({ reason }) => {
    if (connected) {
      const generation = autoConnectGeneration;
      if (Date.now() - connectedAt >= 60000) crashRecoveryAttempt = 0;
      resetSession();
      send('error', { message: reason ? `Ядро остановилось: ${reason}` : 'Ядро остановилось' });
      broadcast();
      serial(async () => {
        const owned = proxySetByUs;
        try {
          await restoreOwnedSystemProxy();
          if (owned) await recoverOrphanedSystemProxy(store.data.settings.mixedPort);
        } catch (error) { send('error', { message: error.message }); }
        retryAfterCoreExit(generation);
      });
    }
  });
  createUpdater();

  registerIpc();
  createWindow();
  if (proxyRecoveryError) notify(APP_NAME, `Не удалось восстановить системный прокси: ${proxyRecoveryError}`);
  tray = new Tray(nativeImage.createFromBuffer(circlePng(32, false)).resize({ width: 16, height: 16 }));
  tray.on('click', showWindow);
  updateTray();

  discord.sync(store.data.settings);
  try { syncLoginItem(store.data.settings.launchAtLogin); }
  catch (error) { notify(APP_NAME, error.message); }
  refreshService()
    .catch(() => {})
    .then(() => resumeAfterUpdate || process.argv.includes('--halo-reconnect') ? connect().catch((error) => notify(APP_NAME, error.message)) : autoConnect());
  autoUpdateProfiles().then(checkSubscriptionAlerts);
  setInterval(() => autoUpdateProfiles().then(checkSubscriptionAlerts), 3600e3);
  refreshConflicts().catch(() => {});
  setInterval(() => refreshConflicts().catch(() => {}), 30000);
  // During first-run setup, discover releases without interrupting import or TUN with a restart.
  if (store.firstLaunch && !process.env.HALO_SNAP) {
    updater.check().catch(() => { /* first-run setup remains usable offline */ });
  } else {
    setTimeout(scheduledUpdateCheck, 20000);
  }
  // Списки блокировок: первая проверка через минуту (после автоподключения — уже через VPN), затем раз в час.
  setTimeout(scheduledGeoUpdate, 60000);
  setInterval(scheduledGeoUpdate, 3600e3);
  setInterval(scheduledUpdateCheck, UPDATE_CHECK_INTERVAL);
  // Другой клиент может перебить системный прокси — возвращаем его, пока подключены.
  setInterval(() => guardProxy().catch(() => {}), 4000);
  setInterval(refreshCountryExits, 3000);
  setInterval(() => {
    if (connected && store.data.activeProfileId === MERGED) scanSubscriptions().catch(() => {});
  }, 15 * 60 * 1000);
  let checkingWifi = false;
  setInterval(async () => {
    if (!connected || checkingWifi) return;
    checkingWifi = true;
    try {
      await refreshAppNetwork();
      await refreshRoutingAutomation();
      await refreshChannelHealth();
      if (Object.keys(health).length) await refreshAppNetwork();
    } catch (error) {
      send('error', { message: `Не удалось применить правила Wi-Fi: ${error.message}` });
    } finally {
      checkingWifi = false;
    }
  }, 3000);
  setInterval(async () => {
    if (!connected || connectionRead) return;
    try { await readConnections(); } catch { /* ядро может переподключаться */ }
  }, 1000);
  // Статистика трафика: файл состояния целиком (со всеми подписками) пишем не чаще раза в 5 минут;
  // при отключении и выходе она сохраняется сразу.
  setInterval(() => {
    if (trafficDirty) {
      try { store.save(); trafficDirty = false; } catch { /* повторим на следующем интервале */ }
    }
  }, 300000);

  if (isDev) app.setAsDefaultProtocolClient('halo', process.execPath, [path.resolve(__dirname, '..')]);
  else app.setAsDefaultProtocolClient('halo');
  startupReady = true;
  acceptLaunch(process.argv);
  for (const { argv, raiseWindow } of pendingLaunches.splice(0)) acceptLaunch(argv, raiseWindow);
}).catch(async (error) => {
  const message = 'Halo VPN не запустился';
  const detail = error?.message || String(error);
  try { await ask(null, { kind: 'error', title: APP_NAME, message, detail, accept: 'Закрыть' }); }
  catch { dialog.showErrorBox(message, detail); }
  app.quit();
});

app.on('before-quit', (e) => {
  discord.stop();
  if (quitting) return;
  quitting = true;
  if (core) {
    e.preventDefault();
    // Не даём зависшему ядру или службе держать Halo открытым бесконечно.
    const timeout = new Promise((resolve) => setTimeout(resolve, 8000));
    Promise.race([disconnect().catch(() => {}), timeout]).finally(() => app.quit());
  }
});

app.on('window-all-closed', () => {
  /* живём в трее */
});

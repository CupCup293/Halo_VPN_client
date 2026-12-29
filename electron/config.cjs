// Сборка итогового конфига mihomo из подписки, настроек и правил приложений.
const yaml = require('js-yaml');
const { createHash } = require('node:crypto');
const { gameCompatibilityRules } = require('./game-compatibility.cjs');

const VPN = 'VPN';
const AUTO = 'Авто · лучший';
const STABLE = 'HALO-APP-STABLE-';
const stableTolerance = (rule) => {
  const ms = rule.vpnExit?.tolerance;
  return Number.isInteger(ms) && ms >= 0 && ms <= 500 && ms % 10 === 0 ? ms : 200;
};
const MAIN_RESERVE = 'HALO-MAIN-RESERVE';
const KILL_SWITCH_PORT = 17893;
const UPLINKS = { wifi: 'HALO-DIRECT-WIFI', ethernet: 'HALO-DIRECT-ETHERNET' };
const { CHANNELS } = require('./network-diagnostics.cjs');
const { PROBE_GROUP_PREFIX } = require('./exit-routing.cjs');
const VERIFIED_PREFIX = 'HALO-VERIFIED-';
const verifiedGroup = (node) => VERIFIED_PREFIX + createHash('sha256').update(node).digest('hex').slice(0, 24);
// Адрес замера пинга. gstatic через многие VPN-узлы не открывается (таймаут у всех), Cloudflare отвечает стабильно.
const TEST_URL = 'https://cp.cloudflare.com/generate_204';

// Гео-базы с российскими категориями (ru-blocked, ru-available-only-inside) поверх v2fly.
const GEOX = {
  geoip: 'https://github.com/runetfreedom/russia-v2ray-rules-dat/releases/latest/download/geoip.dat',
  geosite: 'https://github.com/runetfreedom/russia-v2ray-rules-dat/releases/latest/download/geosite.dat',
  mmdb: 'https://github.com/MetaCubeX/meta-rules-dat/releases/download/latest/country.mmdb',
};

// Категории обхода блокировок: id → правила-совпадения (без действия).
const CATEGORIES = {
  rkn: { title: 'Реестр РКН', matchers: ['GEOSITE,ru-blocked', 'GEOIP,ru-blocked,no-resolve'] },
  youtube: { title: 'YouTube', matchers: ['GEOSITE,youtube'] },
  meta: { title: 'Instagram · Facebook', matchers: ['GEOSITE,instagram', 'GEOSITE,facebook'] },
  twitter: { title: 'X (Twitter)', matchers: ['GEOSITE,twitter'] },
  ai: { title: 'AI-сервисы', matchers: ['GEOSITE,category-ai-!cn'] },
  discord: { title: 'Discord', matchers: ['GEOSITE,discord'] },
  telegram: { title: 'Telegram', matchers: ['GEOSITE,telegram', 'GEOIP,telegram,no-resolve'] },
  geoblock: {
    title: 'Ушли из РФ / геоблок',
    matchers: ['netflix', 'disney', 'notion', 'figma', 'canva', 'jetbrains', 'docker', 'intel', 'nvidia', 'autodesk', 'soundcloud', 'patreon', 'medium', 'tiktok'].map((g) => `GEOSITE,${g}`),
  },
  spotify: { title: 'Spotify', matchers: ['GEOSITE,spotify'] },
  torrents: { title: 'Торрент-трекеры', matchers: ['GEOSITE,category-public-tracker'] },
};

const DEFAULT_CATEGORIES = { rkn: true, youtube: true, meta: true, twitter: true, ai: true, discord: true, telegram: true, geoblock: true, spotify: true, torrents: false };

const DEFAULT_SETTINGS = {
  mode: 'blocked', // blocked | except-ru | global | direct
  tun: false,
  gameCompatibility: false, // opt-in automatic direct routes for known games
  systemProxy: true,
  mixedPort: 7890,
  allowLan: false,
  dnsMode: 'fake-ip',
  doh: 'https://1.1.1.1/dns-query',
  categories: DEFAULT_CATEGORIES,
  otherApps: 'rules', // rules | direct
  adblock: false,
  autoUpdateLists: true,
  launchAtLogin: false,
  autoConnect: false, // подключаться сразу после запуска
  smartReserve: true,
  autoTolerance: 30,
  startHidden: false, // запускаться свёрнутым в трей
  updateSubsHours: 12,
  updateViaProxy: false,
  discordPresence: false,
  autoUpdateApp: true, // проверять релизы и автоматически обновлять установленный клиент Windows
};

const ACTION = { vpn: VPN, direct: 'DIRECT', block: 'REJECT' };

// Сервисы проверки IP для главного экрана: один всегда напрямую, другой всегда через VPN.
const IP_CHECK = { direct: 'ipwho.is', vpn: 'ipinfo.io' };

// Российские сервисы на нерусских доменах — напрямую в любом режиме, кроме «Весь трафик».
const RU_SERVICES = ['2ip.io', '2ip.me', 'gosuslugi.ru', 'sberbank.com', 'tbank-online.com', 'vk.company', 'ozone.ru', 'wb.ru'];

function withAction(matcher, action) {
  // no-resolve должен идти после действия: GEOIP,ru-blocked,VPN,no-resolve
  const parts = matcher.split(',');
  if (parts[parts.length - 1] === 'no-resolve') {
    parts.pop();
    return `${parts.join(',')},${action},no-resolve`;
  }
  return `${matcher},${action}`;
}

function vpnMatchRules(matcher, processName) {
  // A VPN target without UDP support is skipped by mihomo. A matching
  // policy must not accidentally continue into an unrelated direct route.
  const conditions = processName
    ? [`PROCESS-NAME,${processName}`, matcher.replace(/,no-resolve$/, '')]
    : [matcher];
  const and = (parts, action) => `AND,(${parts.map((part) => `(${part})`).join(',')}),${action}`;
  const primary = processName ? and(conditions, VPN) : withAction(matcher, VPN);
  return [primary, and(['NETWORK,UDP', ...conditions], 'REJECT')];
}

const vpnDefaultRules = () => [`NETWORK,UDP,${VPN}`, 'NETWORK,UDP,REJECT', `MATCH,${VPN}`];

function uniqueNames(proxies) {
  const used = new Set([VPN, AUTO, MAIN_RESERVE, STABLE, ...Object.values(UPLINKS), 'DIRECT', 'REJECT', 'REJECT-DROP', 'PASS', 'COMPATIBLE']);
  return proxies.map((p) => {
    const label = String(p.name || `${p.server}:${p.port}`).trim();
    const base = /^(HALO-APP-STABLE-|HALO-VERIFIED-|HALO-ADAPTER-|HALO-EXIT-PROBE-)/i.test(label) ? `Подписка ${label}` : label;
    let name = base;
    for (let suffix = 2; used.has(name); suffix++) name = `${base} (${suffix})`;
    used.add(name);
    return { ...p, name };
  });
}

/** Правила маршрутизации в порядке приоритета (первое совпадение выигрывает). */
function adapterFor(rule, uplinks, adapters) {
  if (!rule.adapterId) return uplinks[rule.action];
  return adapters.find((adapter) => adapter.kind === rule.action && adapter.ready && adapter.adapterId === rule.adapterId);
}

function adapterOutbound(rule) {
  return rule.adapterId ? `HALO-ADAPTER-${rule.adapterId}` : UPLINKS[rule.action];
}

function appVpnRules(processName, target = VPN) {
  // mihomo skips a UDP rule if its outbound cannot carry UDP. Keep the
  // explicit app policy fail-closed instead of reaching a later DIRECT rule.
  return [`PROCESS-NAME,${processName},${target}`, `AND,((PROCESS-NAME,${processName}),(NETWORK,UDP)),REJECT`];
}

function buildRules({ settings, appRules = [], protectedAppRules = appRules, userSites = [], uplinks = {}, adapters = [] }) {
  const s = { ...DEFAULT_SETTINGS, ...settings, categories: { ...DEFAULT_CATEGORIES, ...(settings?.categories || {}) } };
  const rules = [];

  for (const rule of appRules) {
    if (rule.action === 'block' || rule.policyBlocked || (rule.trustedWifi && rule.trustedWifi.id !== uplinks.wifi?.id)) {
      rules.push(`PROCESS-NAME,${rule.process},REJECT`);
    } else if (Object.hasOwn(UPLINKS, rule.action)) {
      rules.push(`PROCESS-NAME,${rule.process},${adapterFor(rule, uplinks, adapters)?.interfaceName ? adapterOutbound(rule) : 'REJECT'}`);
    } else if (rule.action === 'vpn' && rule.vpnExit?.mode === 'stable') {
      rules.push(...appVpnRules(rule.process, STABLE + stableTolerance(rule)));
    } else if (rule.action === 'vpn' && (rule.vpnNode || rule.fallback || rule.country)) {
      rules.push(...appVpnRules(rule.process, rule.vpnNode ? verifiedGroup(rule.vpnNode) : VPN));
    }
  }

  // 1. Локальные сети — напрямую, кроме явно заблокированных приложений.
  rules.push('GEOIP,private,DIRECT,no-resolve', 'DOMAIN-SUFFIX,local,DIRECT');
  rules.push(`DOMAIN,${IP_CHECK.direct},DIRECT`, `DOMAIN,${IP_CHECK.vpn},${VPN}`);

  // 2. Правила приложений.
  for (const r of appRules) {
    if (r.action === 'vpn' && r.vpnExit?.mode === 'stable') continue;
    if (r.action === 'vpn') rules.push(...appVpnRules(r.process));
    else if (r.action && r.action !== 'rules' && r.action !== 'block' && ACTION[r.action]) rules.push(`PROCESS-NAME,${r.process},${ACTION[r.action]}`);
  }

  // 3. Личные исключения по сайтам.
  for (const site of userSites) {
    if (site.action === 'vpn') rules.push(...vpnMatchRules(`DOMAIN-SUFFIX,${site.domain}`));
    else if (ACTION[site.action]) rules.push(`DOMAIN-SUFFIX,${site.domain},${ACTION[site.action]}`);
  }

  // 4. Блокировка рекламы.
  if (s.adblock) rules.push('GEOSITE,category-ads-all,REJECT');

  // Transparent per-flow direct rules only after explicit app/site policy and adblock.
  rules.push(...gameCompatibilityRules(s, appRules, protectedAppRules));

  // 5. Режим.
  const ruleApps = appRules.filter((r) => r.action === 'rules').map((r) => r.process);
  const routeToVpn = (matcher) => {
    if (s.otherApps === 'direct') {
      for (const app of ruleApps) rules.push(...vpnMatchRules(matcher, app));
    } else {
      rules.push(...vpnMatchRules(matcher));
    }
  };

  const ruServices = () => RU_SERVICES.forEach((d) => rules.push(`DOMAIN-SUFFIX,${d},DIRECT`));

  if (s.mode === 'blocked') {
    rules.push('GEOSITE,ru-available-only-inside,DIRECT');
    ruServices();
    for (const [id, cat] of Object.entries(CATEGORIES)) {
      if (s.categories[id]) cat.matchers.forEach(routeToVpn);
    }
    rules.push('MATCH,DIRECT');
  } else if (s.mode === 'except-ru') {
    // Заблокированное в РФ — в VPN даже на русских доменах, потом всё российское напрямую.
    rules.push(...vpnMatchRules('GEOSITE,ru-blocked'), 'GEOSITE,ru-available-only-inside,DIRECT');
    ruServices();
    rules.push('GEOSITE,category-ru,DIRECT', 'DOMAIN-SUFFIX,ru,DIRECT', 'DOMAIN-SUFFIX,su,DIRECT', 'DOMAIN-SUFFIX,xn--p1ai,DIRECT', 'GEOIP,RU,DIRECT');
    if (s.otherApps === 'direct') {
      for (const app of ruleApps) rules.push(...appVpnRules(app));
      rules.push('MATCH,DIRECT');
    } else {
      rules.push(...vpnDefaultRules());
    }
  } else if (s.mode === 'global') {
    rules.push(...vpnDefaultRules());
  } else {
    rules.push('MATCH,DIRECT');
  }
  return rules;
}

// Узлы с выходом в России (флаг RU, «Россия», «через РФ»): пинг у них лучший, но заблокированное через них не откроется.
const RU_EXIT = /\u{1F1F7}\u{1F1FA}|росси|(^|[^а-яё])рф([^а-яё]|$)|russia|moscow|москв/iu;
const isRuExit = (name) => RU_EXIT.test(name);

/** Возвращает объект конфига mihomo. */
function buildConfig({ proxies, preferredSubscription, selectedNode, settings, appRules = [], routingRules = appRules, userSites = [], controller, bindInterface, uplinks = {}, adapters = [], probePorts = {}, exitPorts = [], killSwitch = false }) {
  const s = { ...DEFAULT_SETTINGS, ...settings, categories: { ...DEFAULT_CATEGORIES, ...(settings?.categories || {}) } };
  const bindings = new Map();
  for (const [kind, name] of Object.entries(UPLINKS)) {
    if (uplinks[kind]?.interfaceName && (probePorts[kind] || routingRules.some((rule) => rule.action === kind && !rule.adapterId))) {
      bindings.set(name, uplinks[kind]);
    }
  }
  // Effective routes need their named adapters, and the raw primary route
  // must remain probeable while an application is using its reserve route.
  for (const rule of [...appRules, ...routingRules]) {
    if (!Object.hasOwn(UPLINKS, rule.action) || !rule.adapterId) continue;
    const adapter = adapterFor(rule, uplinks, adapters);
    if (adapter?.interfaceName) bindings.set(adapterOutbound(rule), adapter);
  }
  const list = uniqueNames(proxies || []);
  const names = list.map((p) => p.name);
  const verifiedNodes = [...new Set(routingRules.map((rule) => rule.vpnNode).filter((node) => names.includes(node)))];
  const autoNames = list.filter((proxy) => !isRuExit(proxy.sourceName || proxy.name)).map((proxy) => proxy.name);
  const eligible = autoNames.length ? autoNames : names;
  const preferred = new Set(list.filter((proxy) => preferredSubscription && proxy.sourceProfile === preferredSubscription).map(({ name }) => name));
  const autoPool = [...eligible.filter((name) => preferred.has(name)), ...eligible.filter((name) => !preferred.has(name))];
  const reserve = s.smartReserve && names.includes(selectedNode) && autoPool.some((name) => name !== selectedNode);
  const main = reserve ? MAIN_RESERVE : names.includes(selectedNode) ? selectedNode : AUTO;
  const mainChoices = [main, ...[AUTO, ...names].filter((name) => name !== main)];
  const directUplinks = [...bindings].map(([name, adapter]) => ({
    name, type: 'direct', udp: true, 'ip-version': 'ipv4', 'interface-name': adapter.interfaceName,
  }));

  const blockedSites = ['ru-blocked'];
  for (const [id, cat] of Object.entries(CATEGORIES)) {
    if (id !== 'rkn' && s.categories[id]) for (const m of cat.matchers) if (m.startsWith('GEOSITE,')) blockedSites.push(m.split(',')[1]);
  }

  const cfg = {
    'mixed-port': s.mixedPort,
    'allow-lan': s.allowLan,
    'bind-address': s.allowLan ? '*' : '127.0.0.1',
    // «Разрешить LAN» — только для локальных сетей: прокси без пароля не должен открыться в интернет.
    ...(s.allowLan ? { 'lan-allowed-ips': ['127.0.0.0/8', '10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '169.254.0.0/16', '100.64.0.0/10', '::1/128', 'fc00::/7', 'fe80::/10'] } : {}),
    mode: 'rule',
    'log-level': 'info',
    ipv6: false,
    'unified-delay': true,
    'tcp-concurrent': true,
    'find-process-mode': 'always',
    'external-controller': `127.0.0.1:${controller.port}`,
    secret: controller.secret,
    'geodata-mode': true,
    // Базы обновляет сам Halo (electron/geo-update.cjs): через VPN и с запасными зеркалами.
    'geo-auto-update': false,
    'geo-update-interval': 24,
    'geox-url': GEOX,
    profile: { 'store-selected': false, 'store-fake-ip': true },
    sniffer: {
      enable: true,
      'parse-pure-ip': true,
      sniff: { HTTP: { ports: [80, '8080-8880'] }, TLS: { ports: [443, 8443] }, QUIC: { ports: [443, 8443] } },
    },
    dns: {
      enable: true,
      ipv6: false,
      'enhanced-mode': s.dnsMode,
      'fake-ip-range': '198.18.0.1/16',
      'fake-ip-filter': ['*.lan', '*.local', 'localhost.ptlogin2.qq.com', '+.msftconnecttest.com', '+.msftncsi.com'],
      'default-nameserver': ['77.88.8.8', '8.8.8.8'],
      nameserver: ['https://77.88.8.8/dns-query'],
      // Адреса VPN-серверов — только через DoH. Обычный DNS по UDP перехватывает чужой TUN (Clash Verge и т. п.)
      // и подсовывает свой fake-ip 198.18.x.x — тогда ни один сервер не отвечает. DNS Яндекса не знает часть доменов (.dev).
      'proxy-server-nameserver': ['https://1.1.1.1/dns-query', 'https://8.8.8.8/dns-query', 'https://77.88.8.8/dns-query'],
      // Заблокированные домены резолвим через DoH внутри туннеля — провайдер не подменит ответ.
      'nameserver-policy': { [`geosite:${blockedSites.join(',')}`]: [`${s.doh}#${VPN}`] },
    },
    proxies: [...list.map(({ sourceProfile, sourceName, ...proxy }) => proxy), ...directUplinks],
    'proxy-groups': [
      { name: VPN, type: 'select', proxies: mainChoices },
      ...verifiedNodes.map((node) => ({ name: verifiedGroup(node), type: 'select', proxies: [node] })),
      // Автовыбор — без российских узлов (вручную их можно выбрать в группе VPN).
      { name: AUTO, type: 'url-test', proxies: autoPool.length ? autoPool : ['REJECT'], url: TEST_URL, interval: s.smartReserve ? 15 : 30,
        tolerance: s.autoTolerance, lazy: reserve, ...(s.smartReserve ? { timeout: 3500, 'max-failed-times': 2 } : {}) },
    ],
    rules: buildRules({
      settings: s,
      appRules: routingRules.map((rule) => rule.vpnNode && !names.includes(rule.vpnNode)
        ? { ...rule, vpnNode: undefined, policyBlocked: true } : rule),
      protectedAppRules: appRules,
      userSites, uplinks, adapters,
    }),
  };
  // This pool never includes the main selector, its reserve or its preferred subscription order.
  const tolerances = new Set(routingRules.filter((rule) => rule.action === 'vpn' && rule.vpnExit?.mode === 'stable').map(stableTolerance));
  for (const tolerance of tolerances) {
    cfg['proxy-groups'].push({
      name: STABLE + tolerance, type: 'url-test', proxies: eligible.length ? eligible : ['REJECT'],
      url: TEST_URL, interval: 30, tolerance, timeout: 5000, 'max-failed-times': 2, lazy: false,
    });
  }
  if (reserve) cfg['proxy-groups'].push({
    name: MAIN_RESERVE, type: 'fallback', proxies: [selectedNode, ...autoPool.filter((name) => name !== selectedNode)],
    url: TEST_URL, interval: 15, timeout: 3500, 'max-failed-times': 2, lazy: false,
  });
  if (Object.keys(probePorts).length) {
    cfg.listeners = Object.entries(probePorts)
      .map(([key, port]) => [key, port, key.includes(':') ? `HALO-ADAPTER-${key.split(':')[1]}` : CHANNELS[key]])
      .filter(([key, , proxy]) => key === 'vpn' ? names.length : bindings.has(proxy))
      .map(([key, port, proxy]) => ({
        name: `halo-probe-${key.replace(':', '-')}`, type: 'http', listen: '127.0.0.1', port, proxy,
        users: [{ username: 'halo-check', password: controller.secret }],
      }));
  }
  if (killSwitch) {
    cfg.listeners ??= [];
    cfg.listeners.push({ name: 'halo-kill-switch', type: 'mixed', listen: '127.0.0.1', port: KILL_SWITCH_PORT, proxy: VPN });
  }
  if (names.length && exitPorts.length) {
    cfg.listeners ??= [];
    for (const [index, port] of exitPorts.entries()) {
      const group = `${PROBE_GROUP_PREFIX}${index + 1}`;
      cfg['proxy-groups'].push({ name: group, type: 'select', proxies: names, hidden: true });
      cfg.listeners.push({ name: group, type: 'http', listen: '127.0.0.1', port, proxy: group,
        users: [{ username: 'halo-check', password: controller.secret }] });
    }
  }

  // Рядом работает чужой TUN: выпускаем трафик прямо через сетевую карту, иначе «напрямую» уйдёт в чужой VPN.
  if (bindInterface) cfg['interface-name'] = bindInterface;

  if (s.tun) {
    cfg.tun = {
      enable: true,
      device: 'Halo',
      stack: 'mixed',
      'auto-route': true,
      'auto-detect-interface': true,
      'strict-route': false,
      'dns-hijack': ['any:53'],
    };
  }
  return cfg;
}

function toYaml(cfg) {
  // mihomo 1.19.34 URLTest.fast checks membership only in proxies[1:].
  // Repeat the first reference at the end so tolerance also protects that node.
  // Leave the subscription and the UI's unique proxy lists untouched.
  const groups = cfg['proxy-groups']?.map((group) => {
    if (group.type !== 'url-test' || !group.tolerance || group.proxies?.length < 2 ||
        !(group.name === AUTO || group.name.startsWith(STABLE))) return group;
    return { ...group, proxies: [...group.proxies, group.proxies[0]] };
  });
  return yaml.dump(groups ? { ...cfg, 'proxy-groups': groups } : cfg, { lineWidth: -1, noRefs: true, quotingType: '"' });
}

module.exports = { buildConfig, buildRules, toYaml, uniqueNames, CATEGORIES, DEFAULT_SETTINGS, DEFAULT_CATEGORIES, VPN, AUTO, STABLE, MAIN_RESERVE, KILL_SWITCH_PORT, IP_CHECK, TEST_URL, isRuExit, adapterFor };

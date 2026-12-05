// Build a usable config with no dependencies on GeoIP.dat or GeoSite.dat.
const { buildConfig, VPN } = require('./config.cjs');
const { ruleCategories } = require('./geodata.cjs');

const LOCAL_NETWORKS = [
  '0.0.0.0/8', '10.0.0.0/8', '100.64.0.0/10', '127.0.0.0/8', '169.254.0.0/16', '172.16.0.0/12', '192.168.0.0/16',
  '::1/128', 'fc00::/7', 'fe80::/10',
];

function buildBasicConfig(options) {
  const s = options.settings;
  if (s.adblock) throw new Error('Для включённой блокировки рекламы нужны геобазы. Загрузите их в настройках или явно выключите блокировку рекламы.');
  if ((s.mode === 'blocked' || s.mode === 'except-ru') && s.otherApps === 'direct') {
    throw new Error('Для выбранного раздельного маршрута нужны геобазы. Загрузите их в настройках или выберите «Весь трафик».');
  }
  if (s.mode === 'direct') throw new Error('Без геобаз для подключения VPN выберите режим «Весь трафик».');
  if (!options.proxies.length) throw new Error('В подписке нет доступного узла для обычного VPN.');
  const config = buildConfig({ ...options, settings: { ...s, mode: 'global' } });
  // Keep literal local-network exemptions without consulting GeoIP.
  config.rules = config.rules.flatMap((rule) => rule === 'GEOIP,private,DIRECT,no-resolve'
    ? LOCAL_NETWORKS.map((cidr) => `${cidr.includes(':') ? 'IP-CIDR6' : 'IP-CIDR'},${cidr},DIRECT,no-resolve`)
    : [rule]);
  config.dns['nameserver-policy'] = Object.fromEntries(Object.entries(config.dns['nameserver-policy'] || {})
    .filter(([key]) => !/^geosite:/i.test(key)));
  if (config.rules.some((rule) => ruleCategories(rule).length) || config.rules.at(-1) !== `MATCH,${VPN}`) {
    throw new Error('Не удалось подготовить безопасный маршрут VPN без геобаз.');
  }
  return config;
}

module.exports = { buildBasicConfig };

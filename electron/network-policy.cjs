const ROUTES = ['wifi', 'ethernet', 'vpn'];
const RETURN_DELAY = 15000;
const COUNTRY_TTL = 30000;
const { chooseCountryExit, freshExit } = require('./exit-routing.cjs');

function routeKey(action, adapterId) {
  return adapterId && action !== 'vpn' ? `${action}:${adapterId}` : action;
}

function evaluateRule(rule, context, previous, now = Date.now()) {
  if (rule.policyBlocked) return { action: 'block', reason: 'Ограничения профиля и приложения несовместимы' };
  if (rule.trustedWifi && rule.trustedWifi.id !== context.trustedWifiId) {
    return { action: 'block', reason: 'Доверенная сеть недоступна' };
  }
  if (rule.vpnExit && rule.action === 'vpn') {
    const nodes = context.vpnNodes || new Set();
    if (rule.vpnExit.mode === 'stable') {
      return nodes.size ? { action: 'vpn' } : { action: 'block', reason: 'В подписке нет серверов' };
    }
    if (rule.vpnExit.mode === 'node') {
      if (rule.vpnExit.profileId !== context.profileId || !nodes.has(rule.vpnExit.name)) {
        return { action: 'block', reason: 'Выбранный сервер недоступен в текущей подписке' };
      }
      return { action: 'vpn', vpnNode: rule.vpnExit.name };
    }
    if (rule.vpnExit.mode === 'country') {
      const { country } = rule.vpnExit;
      const name = chooseCountryExit(nodes, context.exits, country, previous?.vpnNode, now);
      if (!name) {
        const checkedAll = nodes.size > 0 && [...nodes].every((node) => context.exits?.has(node));
        return { action: 'block', country, reason: checkedAll ? 'Подтверждённого выхода в этой стране пока нет' : 'Ищем сервер с подтверждённой страной выхода' };
      }
      const { ip, checkedAt } = freshExit(context.exits, name, country, now);
      return { action: 'vpn', vpnNode: name, country, ip, checkedAt };
    }
  }
  if (!rule.fallback && !rule.country) {
    if ((rule.action === 'wifi' || rule.action === 'ethernet') && !context.available.has(routeKey(rule.action, rule.adapterId))) {
      return { action: 'block', reason: 'Выбранный адаптер недоступен' };
    }
    return { action: rule.action, adapterId: rule.adapterId };
  }

  const primary = { action: rule.action, adapterId: rule.adapterId };
  const reserve = rule.fallback && rule.fallback !== 'block' ? { action: rule.fallback } : null;
  const check = (route) => {
    const key = routeKey(route.action, route.adapterId);
    if (!context.available.has(key)) return { reason: 'Канал недоступен' };
    const evidence = context.health[key];
    if (!evidence?.checkedAt || now - evidence.checkedAt > COUNTRY_TTL) return { reason: 'Ожидаем подтверждения канала' };
    if (!evidence.ok) return { reason: 'Канал не прошёл проверку интернета' };
    if (rule.country && evidence.country !== rule.country) {
      return { reason: evidence.country ? `Страна выхода ${evidence.country}, требуется ${rule.country}` : 'Страна выхода неизвестна' };
    }
    return { since: evidence.healthySince || now, vpnNode: rule.country && route.action === 'vpn' ? evidence.vpnNode : undefined };
  };
  const main = check(primary);
  const backup = reserve && check(reserve);
  const stayingOnReserve = previous?.reserve && backup?.since && (
    rule.returnMode === 'manual' || (main.since && now - main.since < RETURN_DELAY)
  );
  if (main.since && !stayingOnReserve) return { ...primary, vpnNode: main.vpnNode };
  if (backup?.since) return { ...reserve, vpnNode: backup.vpnNode, reserve: true, reason: main.reason || 'Ожидание возврата на основной канал' };
  return { action: 'block', reason: main.reason || backup?.reason || 'Разрешённые каналы недоступны' };
}

function previewRule(rule) {
  const now = 60000;
  const keys = [...new Set([...ROUTES, routeKey(rule.action, rule.adapterId)])];
  const good = Object.fromEntries(keys.map((key) => [key, { ok: true, country: rule.country, checkedAt: now, healthySince: 1 }]));
  const trust = rule.trustedWifi?.id;
  const scenarios = [
    ['Все каналы доступны', keys, trust],
    ['Wi-Fi пропал', keys.filter((key) => !key.startsWith('wifi')), undefined],
    ['VPN недоступен', keys.filter((key) => key !== 'vpn'), trust],
    ['Подключена другая сеть', keys, undefined],
  ];
  if (rule.country) scenarios.push(['Страна выхода неизвестна', keys, trust]);
  return scenarios.map(([title, available, trustedWifiId]) => {
    const health = title === 'Страна выхода неизвестна'
      ? Object.fromEntries(keys.map((key) => [key, { ...good[key], country: null }])) : good;
    return { title, ...evaluateRule(rule, { available: new Set(available), health, trustedWifiId }, null, now) };
  });
}

module.exports = { ROUTES, routeKey, evaluateRule, previewRule };

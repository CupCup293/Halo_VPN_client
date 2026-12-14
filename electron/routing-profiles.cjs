const { statSync } = require('node:fs');
const path = require('node:path');
const { pingTolerance } = require('./validate.cjs');
const { ROUTES } = require('./network-policy.cjs');

const APP = /^[^,()\\/\r\n]+\.exe$/i;
const ADAPTER = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
const ACTIONS = [...ROUTES, 'direct', 'rules', 'block'];

function effectiveRules(data, now = Date.now()) {
  const groups = new Map(data.routingGroups.map((group) => [group.id, group]));
  return data.appRules.map((rule) => {
    const group = groups.get(rule.groupId);
    const temporary = data.temporaryRoutes[rule.process.toLowerCase()];
    const useTemporary = temporary && (!temporary.until || temporary.until > now);
    const action = useTemporary ? temporary.action : group && rule.inheritRoute ? group.action : rule.action;
    const conflict = group?.trustedWifi && rule.trustedWifi && group.trustedWifi.id !== rule.trustedWifi.id
      || group?.country && rule.country && group.country !== rule.country;
    const country = rule.country || group?.country;
    return {
      ...rule, action, adapterId: action === rule.action && !useTemporary ? rule.adapterId : undefined,
      fallback: action === rule.action && !useTemporary ? rule.fallback : undefined,
      country, trustedWifi: rule.trustedWifi || group?.trustedWifi,
      policyBlocked: Boolean(conflict || country && !ROUTES.includes(action)),
    };
  });
}

function automaticProfile(data, uplinks) {
  if (data.routingManual) return null;
  const ids = [uplinks.wifi?.id, uplinks.ethernet?.id].filter(Boolean);
  if (!ids.length) return null;
  const candidates = data.routingBindings.filter((item) => item.networkId && ids.includes(item.networkId))
    .sort((a, b) => b.priority - a.priority || a.networkId.localeCompare(b.networkId));
  return (candidates[0] || data.routingBindings.find((item) => item.networkId === '*')) || null;
}

// Compare effective policy, not display metadata or property insertion order.
// Saved profiles intentionally omit app icons and transient route timestamps.
function routeFingerprint(rule) {
  if (!rule) return null;
  const exit = rule.vpnExit;
  return JSON.stringify([
    rule.action, rule.adapterId, rule.fallback, rule.returnMode || 'automatic',
    rule.country, rule.trustedWifi?.id, Boolean(rule.policyBlocked),
    Boolean(rule.killSwitch), rule.killSwitch ? rule.path?.toLowerCase() : undefined,
    rule.action === 'vpn' && exit ? [exit.mode, exit.country, exit.name, exit.profileId, exit.tolerance] : null,
  ]);
}

function previewChanges(before, after) {
  const old = new Map(effectiveRules(before).map((rule) => [rule.process.toLowerCase(), rule]));
  const next = new Map(effectiveRules(after).map((rule) => [rule.process.toLowerCase(), rule]));
  return [...new Set([...old.keys(), ...next.keys()])].flatMap((key) => {
    const from = old.get(key);
    const to = next.get(key);
    return routeFingerprint(from) === routeFingerprint(to) ? [] : [{ process: to?.process || from?.process, from: from?.action || null, to: to?.action || null }];
  });
}

function policy(item) {
  if (!item || typeof item.name !== 'string' || !item.name.trim() || item.name.length > 250 || !ACTIONS.includes(item.action)) throw new Error('Некорректное правило в файле');
  if (item.country && (typeof item.country !== 'string' || !/^[A-Z]{2}$/.test(item.country))) throw new Error('Некорректный код страны');
  return {
    name: item.name,
    action: item.action,
    country: item.country || undefined,
    trustedWifi: item.trustedWifi ? { id: 'import-needs-confirmation', name: String(item.trustedWifi.name || 'Импортированная сеть').slice(0, 250) } : undefined,
  };
}

function readSnapshot(raw) {
  if (!Array.isArray(raw?.rules) || !Array.isArray(raw?.groups) || raw.rules.length > 1000 || raw.groups.length > 100) throw new Error('Некорректный размер конфигурации');
  const groupIds = new Set();
  const groups = raw.groups.map((item) => {
    if (!item?.id || typeof item.id !== 'string' || item.id.length > 100 || groupIds.has(item.id)) throw new Error('Некорректная группа');
    groupIds.add(item.id);
    return { ...policy(item), id: item.id };
  });
  const processNames = new Set();
  const rules = raw.rules.map((item) => {
    if (typeof item?.process !== 'string' || !APP.test(item.process) || processNames.has(item.process.toLowerCase())) throw new Error('Некорректное имя приложения');
    processNames.add(item.process.toLowerCase());
    if (item.adapterId && (typeof item.adapterId !== 'string' || !ADAPTER.test(item.adapterId))) throw new Error('Некорректный адаптер');
    const exePath = typeof item.path === 'string' && /^[a-z]:\\[^"\r\n]+\.exe$/i.test(item.path)
      && path.win32.basename(item.path).toLowerCase() === item.process.toLowerCase() ? item.path : undefined;
    let vpnExit;
    if (item.vpnExit?.mode === 'stable') {
      vpnExit = { mode: 'stable', tolerance: pingTolerance(item.vpnExit.tolerance ?? 200) };
    } else if (item.vpnExit?.mode === 'country' && /^[A-Z]{2}$/.test(item.vpnExit.country)) {
      vpnExit = { mode: 'country', country: item.vpnExit.country };
    } else if (item.vpnExit?.mode === 'node' && typeof item.vpnExit.name === 'string' && item.vpnExit.name.length <= 500
      && typeof item.vpnExit.profileId === 'string' && item.vpnExit.profileId.length <= 100) {
      vpnExit = { mode: 'node', name: item.vpnExit.name, profileId: item.vpnExit.profileId };
    } else if (item.vpnExit) throw new Error('Некорректный выход VPN');
    return {
      ...policy(item), process: item.process, path: exePath,
      vpnExit,
      adapterId: item.adapterId || undefined,
      fallback: (item.fallback === 'block' || ROUTES.includes(item.fallback)) && item.fallback !== item.action ? item.fallback : undefined,
      returnMode: item.returnMode === 'manual' ? 'manual' : 'automatic',
      groupId: groupIds.has(item.groupId) ? item.groupId : undefined, inheritRoute: item.inheritRoute === true,
    };
  });
  return { rules, groups };
}

function snapshot(data) {
  const rules = data.appRules.map(({ icon, routeUpdatedAt, ...rule }) => rule);
  return { rules, groups: data.routingGroups };
}

function readExport(raw) {
  if (raw?.format !== 'halo-routing' || raw.version !== 1 || !Array.isArray(raw.profiles) || raw.profiles.length > 50) throw new Error('Версия файла маршрутизации не поддерживается');
  return {
    ...readSnapshot(raw),
    profiles: raw.profiles.map((profile) => {
      if (typeof profile?.name !== 'string' || !profile.name.trim() || profile.name.length > 80) throw new Error('Некорректное имя профиля');
      return { ...readSnapshot(profile), name: profile.name };
    }),
  };
}

function availableExe(value) {
  try { return Boolean(value && statSync(value).isFile()); } catch { return false; }
}

module.exports = { effectiveRules, automaticProfile, previewChanges, snapshot, readExport, availableExe };

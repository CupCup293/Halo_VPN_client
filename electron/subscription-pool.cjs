const MERGED = 'halo-all-subscriptions';
const mergedCache = new WeakMap();

/** Остаток по всем подпискам: трафик складывается; если хоть одна безлимитная — безлимит. Срок — до последней. */
function mergedUsage(profiles) {
  const usages = profiles.map((p) => p.usage).filter(Boolean);
  if (!usages.length) return null;
  const unlimited = usages.length < profiles.length || usages.some((u) => !u.total);
  const forever = usages.length < profiles.length || usages.some((u) => !u.expire);
  return {
    upload: unlimited ? 0 : usages.reduce((sum, u) => sum + (u.upload || 0), 0),
    download: unlimited ? 0 : usages.reduce((sum, u) => sum + (u.download || 0), 0),
    total: unlimited ? 0 : usages.reduce((sum, u) => sum + u.total, 0),
    expire: forever ? 0 : Math.max(...usages.map((u) => u.expire)),
  };
}

/** «Все подписки» — отдельная подписка со всеми серверами. Появляется, когда подписок две и больше. */
function mergedSubscription(profiles) {
  if (profiles.length < 2) return null;
  const cached = mergedCache.get(profiles);
  if (cached?.inputs.length === profiles.length && profiles.every((profile, index) => {
    const input = cached.inputs[index];
    return input.id === profile.id && input.name === profile.name && input.proxies === profile.proxies &&
      input.usage === profile.usage && input.updatedAt === profile.updatedAt;
  })) return cached.result;
  const used = new Set();
  const nextSuffix = new Map();
  const proxies = profiles.flatMap((profile) => profile.proxies.map((proxy) => {
    const nodeName = String(proxy.name || `${proxy.server}:${proxy.port}`).trim();
    const base = `${nodeName.startsWith('HALO-VERIFIED-') ? 'Узел ' : ''}${nodeName} · ${profile.name}`;
    let name = base;
    if (used.has(base)) {
      let suffix = nextSuffix.get(base) || 2;
      do { name = `${base} (${suffix++})`; } while (used.has(name));
      nextSuffix.set(base, suffix);
    }
    used.add(name);
    return { ...proxy, name, sourceProfile: profile.id, sourceName: nodeName };
  }));
  const result = {
    id: MERGED, name: 'Все подписки', url: '', proxies, merged: true, sources: profiles.length,
    updatedAt: Math.max(...profiles.map((p) => p.updatedAt || 0)), usage: mergedUsage(profiles), format: `Объединено подписок: ${profiles.length}`,
    usageIncomplete: profiles.some((profile) => !profile.usage),
  };
  mergedCache.set(profiles, { inputs: profiles.map(({ id, name, proxies, usage, updatedAt }) => ({ id, name, proxies, usage, updatedAt })), result });
  return result;
}

function shortlist(profiles, previous) {
  const eligible = profiles.filter(({ proxies }) => proxies.length);
  const best = [...eligible]
    .sort((a, b) => (previous[b.id]?.working ?? b.proxies.length) - (previous[a.id]?.working ?? a.proxies.length))
    .slice(0, 2);
  const next = eligible.filter((profile) => !best.includes(profile))
    .sort((a, b) => (previous[a.id]?.checkedAt ?? 0) - (previous[b.id]?.checkedAt ?? 0))[0];
  return next ? [...best, next] : best;
}

function rankSubscriptions(profiles, proxies, delays) {
  const groups = new Map(profiles.map(({ id }) => [id, { total: 0, healthy: [] }]));
  for (const proxy of proxies) {
    const group = groups.get(proxy.sourceProfile);
    if (!group) continue;
    group.total++;
    const delay = delays[proxy.name];
    if (Number.isFinite(delay) && delay > 0) group.healthy.push(delay);
  }
  return profiles.map(({ id, name }) => {
    const { total, healthy } = groups.get(id);
    healthy.sort((a, b) => a - b);
    const working = healthy.length;
    const middle = Math.floor(working / 2);
    const median = !working ? null : working % 2 ? healthy[middle] : (healthy[middle - 1] + healthy[middle]) / 2;
    return { id, name, working, total, median };
  }).sort((a, b) => b.working - a.working || (a.median ?? Infinity) - (b.median ?? Infinity));
}

module.exports = { MERGED, mergedSubscription, shortlist, rankSubscriptions };

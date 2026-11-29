const MERGED = 'halo-all-subscriptions';

function mergedSubscription(profiles) {
  if (!profiles.length) return null;
  const used = new Set();
  const proxies = profiles.flatMap((profile) => profile.proxies.map((proxy) => {
    const nodeName = String(proxy.name || `${proxy.server}:${proxy.port}`).trim();
    const base = `${nodeName.startsWith('HALO-VERIFIED-') ? 'Узел ' : ''}${nodeName} · ${profile.name}`;
    let name = base;
    for (let suffix = 2; used.has(name); suffix++) name = `${base} (${suffix})`;
    used.add(name);
    return { ...proxy, name, sourceProfile: profile.id, sourceName: nodeName };
  }));
  return { id: MERGED, name: 'Все подписки', proxies, updatedAt: Math.max(...profiles.map((p) => p.updatedAt || 0)), usage: null, format: 'Объединённая' };
}

function shortlist(profiles, previous) {
  return [...profiles].filter(({ proxies }) => proxies.length)
    .sort((a, b) => (previous[b.id]?.working ?? b.proxies.length) - (previous[a.id]?.working ?? a.proxies.length))
    .slice(0, 3);
}

function rankSubscriptions(profiles, proxies, delays) {
  return profiles.map(({ id, name }) => {
    const nodes = proxies.filter((proxy) => proxy.sourceProfile === id);
    const healthy = nodes.map((proxy) => delays[proxy.name]).filter((delay) => delay > 0).sort((a, b) => a - b);
    return { id, name, working: healthy.length, total: nodes.length, median: healthy[Math.floor(healthy.length / 2)] || null };
  }).sort((a, b) => b.working - a.working || (a.median || Infinity) - (b.median || Infinity));
}

module.exports = { MERGED, mergedSubscription, shortlist, rankSubscriptions };

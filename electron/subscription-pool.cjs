const MERGED = 'halo-all-subscriptions';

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
  const used = new Set();
  const proxies = profiles.flatMap((profile) => profile.proxies.map((proxy) => {
    const nodeName = String(proxy.name || `${proxy.server}:${proxy.port}`).trim();
    const base = `${nodeName.startsWith('HALO-VERIFIED-') ? 'Узел ' : ''}${nodeName} · ${profile.name}`;
    let name = base;
    for (let suffix = 2; used.has(name); suffix++) name = `${base} (${suffix})`;
    used.add(name);
    return { ...proxy, name, sourceProfile: profile.id, sourceName: nodeName };
  }));
  return {
    id: MERGED, name: 'Все подписки', url: '', proxies, merged: true, sources: profiles.length,
    updatedAt: Math.max(...profiles.map((p) => p.updatedAt || 0)), usage: mergedUsage(profiles), format: `Объединено подписок: ${profiles.length}`,
  };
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
  return profiles.map(({ id, name }) => {
    const nodes = proxies.filter((proxy) => proxy.sourceProfile === id);
    const healthy = nodes.map((proxy) => delays[proxy.name]).filter((delay) => delay > 0).sort((a, b) => a - b);
    return { id, name, working: healthy.length, total: nodes.length, median: healthy[Math.floor(healthy.length / 2)] || null };
  }).sort((a, b) => b.working - a.working || (a.median || Infinity) - (b.median || Infinity));
}

module.exports = { MERGED, mergedSubscription, shortlist, rankSubscriptions };

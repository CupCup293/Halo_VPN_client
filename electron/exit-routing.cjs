const VERIFIED_FOR = 60000;
const REFRESH_AFTER = 27000;
const RETRY_AFTER = 90000;
const PROBE_GROUP_PREFIX = 'HALO-EXIT-PROBE-';

function mainSelection(proxies) {
  let name = 'VPN';
  const seen = new Set();
  while (proxies[name]?.now && !seen.has(name)) {
    seen.add(name);
    name = proxies[name].now;
  }
  return name === 'VPN' || seen.has(name) || ['REJECT', 'REJECT-DROP', 'DIRECT', 'COMPATIBLE'].includes(name) ? null : name;
}

function freshExit(evidence, name, country, now = Date.now()) {
  const hit = evidence?.get(name);
  return hit?.ip && hit.country === country && now - hit.checkedAt < VERIFIED_FOR ? hit : null;
}

function chooseCountryExit(names, evidence, country, previous, now = Date.now()) {
  if (names.has(previous) && freshExit(evidence, previous, country, now)) return previous;
  return [...names].filter((name) => freshExit(evidence, name, country, now))
    .sort((a, b) => evidence.get(a).delay - evidence.get(b).delay)[0];
}

function probeQueue(nodes, countries, evidence, priorities, now = Date.now()) {
  const countryNames = [...countries].flatMap((country) => {
    const flag = [...country].map((letter) => String.fromCodePoint(0x1f1e6 + letter.charCodeAt(0) - 65)).join('');
    const ru = new Intl.DisplayNames('ru', { type: 'region' }).of(country);
    const en = new Intl.DisplayNames('en', { type: 'region' }).of(country);
    return [flag, ru, en].filter((label) => label && label !== country).map((label) => label.toLowerCase());
  });
  const rank = (node) => {
    const hit = evidence.get(node.name);
    const age = hit ? now - hit.checkedAt : Infinity;
    if (priorities.has(node.name)) return age >= REFRESH_AFTER ? 0 : Infinity;
    if (hit && age < RETRY_AFTER) return Infinity;
    if (hit && countries.has(hit.country)) return 1;
    if (!hit && countryNames.some((label) => (node.sourceName || node.name).toLowerCase().includes(label))) return 2;
    return hit ? 4 : 3;
  };
  return nodes.map((node) => [node.name, rank(node)]).filter(([, value]) => Number.isFinite(value))
    .sort((a, b) => a[1] - b[1]).map(([name]) => name);
}

module.exports = { PROBE_GROUP_PREFIX, mainSelection, chooseCountryExit, freshExit, probeQueue };

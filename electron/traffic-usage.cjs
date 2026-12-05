const MAX_DAYS = 90;

function localDay(now) {
  const date = new Date(now);
  const part = (value) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${part(date.getMonth() + 1)}-${part(date.getDate())}`;
}

const counter = (value) => Number.isSafeInteger(value) && value >= 0;
function restoreTrafficDays(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const valid = Object.entries(value).filter(([day, entries]) => /^\d{4}-\d{2}-\d{2}$/.test(day) && Array.isArray(entries));
  return Object.fromEntries(valid.map(([day, entries]) => [day, entries.filter((entry) =>
    typeof entry?.process === 'string' && typeof entry.route === 'string' && counter(entry.up) && counter(entry.down))]));
}

function sampleTraffic(days, baseline, connections, now = Date.now()) {
  const day = localDay(now);
  const totals = new Map((days[day] || []).map((entry) => [JSON.stringify([entry.process, entry.route]), entry]));
  const next = new Map();
  let changed = false;
  for (const connection of connections) {
    const { id, process, observation, upload, download } = connection;
    const previous = baseline.get(id);
    if (!process || !counter(upload) || !counter(download)) {
      if (previous) next.set(id, previous);
      continue;
    }
    const route = observation?.kind === 'adapter' ? observation.adapter || 'Адаптер'
      : { vpn: 'VPN', direct: 'Напрямую', block: 'Блокировка', unknown: 'Неизвестно' }[observation?.kind] || 'Неизвестно';
    next.set(id, { upload, download });
    const delta = (value, old) => old === undefined || value < old ? value : value - old;
    const up = delta(upload, previous?.upload);
    const down = delta(download, previous?.download);
    if (!up && !down) continue;
    const key = JSON.stringify([process, route]);
    const total = totals.get(key) || { process, route, up: 0, down: 0 };
    if (!totals.has(key) && totals.size >= 2000) continue;
    totals.set(key, { ...total, up: total.up + up, down: total.down + down });
    changed = true;
  }
  if (!changed) return { days, baseline: next };
  const updated = { ...days, [day]: [...totals.values()] };
  const last = Object.keys(updated).sort().slice(-MAX_DAYS);
  return { days: Object.fromEntries(last.map((key) => [key, updated[key]])), baseline: next };
}

function trafficTotals(days, from, to) {
  const totals = new Map();
  for (const [day, entries] of Object.entries(days)) {
    if (day < from || day > to) continue;
    for (const entry of entries) {
      const key = JSON.stringify([entry.process, entry.route]);
      const previous = totals.get(key);
      totals.set(key, { ...entry, up: entry.up + (previous?.up || 0), down: entry.down + (previous?.down || 0) });
    }
  }
  return [...totals.values()].sort((a, b) => (b.up + b.down) - (a.up + a.down));
}

module.exports = { localDay, sampleTraffic, trafficTotals, restoreTrafficDays };

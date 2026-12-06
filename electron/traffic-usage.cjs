const MAX_DAYS = 90;

function localDay(now) {
  const date = new Date(now);
  const part = (value) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${part(date.getMonth() + 1)}-${part(date.getDate())}`;
}

const counter = (value) => Number.isSafeInteger(value) && value >= 0;
function restoreTrafficDays(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const valid = Object.keys(value).filter((day) => /^\d{4}-\d{2}-\d{2}$/.test(day) && Array.isArray(value[day]))
    .sort().slice(-MAX_DAYS).map((day) => [day, value[day]]);
  return Object.fromEntries(valid.map(([day, entries]) => [day, entries.filter((entry) =>
    typeof entry?.process === 'string' && typeof entry.route === 'string' && counter(entry.up) && counter(entry.down))]));
}

function summarizeDeltas(baseline, connections) {
  const next = new Map();
  const deltas = new Map();
  for (const { id, process, observation, upload, download } of connections) {
    const previous = baseline.get(id);
    if (!process || !counter(upload) || !counter(download)) {
      if (previous) next.set(id, previous);
      continue;
    }
    const up = previous && upload >= previous.upload ? upload - previous.upload : upload;
    const down = previous && download >= previous.download ? download - previous.download : download;
    next.set(id, previous?.upload === upload && previous.download === download ? previous : { upload, download });
    if (!up && !down) continue;
    const route = observation?.kind === 'adapter' ? observation.adapter || 'Адаптер'
      : { vpn: 'VPN', direct: 'Напрямую', block: 'Блокировка', unknown: 'Неизвестно' }[observation?.kind] || 'Неизвестно';
    const key = JSON.stringify([process, route]);
    const delta = deltas.get(key);
    if (delta) {
      delta.up += up;
      delta.down += down;
    } else {
      deltas.set(key, { process, route, up, down });
    }
  }
  return { next, deltas };
}

function sampleTraffic(days, baseline, connections, now = Date.now()) {
  const { next, deltas } = summarizeDeltas(baseline, connections);
  // A quiet poll shouldn't rebuild or sort any of the persisted daily data.
  if (!deltas.size) return { days, baseline: next };
  const day = localDay(now);
  const totals = new Map((days[day] || []).map((entry) => [JSON.stringify([entry.process, entry.route]), entry]));
  let changed = false;
  for (const [key, delta] of deltas) {
    const previous = totals.get(key);
    if (!previous && totals.size >= 2000) continue;
    totals.set(key, previous ? { ...previous, up: previous.up + delta.up, down: previous.down + delta.down } : delta);
    changed = true;
  }
  if (!changed) return { days, baseline: next };
  const updated = { ...days, [day]: [...totals.values()] };
  if (Object.hasOwn(days, day)) return { days: updated, baseline: next };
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

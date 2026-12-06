const MAX_DAYS = 90;

function localDay(now) {
  const date = new Date(now);
  const part = (value) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${part(date.getMonth() + 1)}-${part(date.getDate())}`;
}

const counter = (value) => Number.isSafeInteger(value) && value >= 0;
const add = (a, b) => Math.min(Number.MAX_SAFE_INTEGER, a + b);
const entryKey = ({ process, route }) => JSON.stringify([process, route]);

function validDay(day) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
  const date = new Date(`${day}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === day;
}

function accumulate(totals, entry, cap = Infinity) {
  const key = entryKey(entry);
  const old = totals.get(key);
  if (!old) {
    if (totals.size >= cap) return false;
    totals.set(key, entry);
  } else {
    totals.set(key, { ...old, up: add(old.up, entry.up), down: add(old.down, entry.down) });
  }
  return true;
}

function restoreTrafficDays(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const valid = Object.keys(value).filter((day) => validDay(day) && Array.isArray(value[day])).sort().slice(-MAX_DAYS);
  return Object.fromEntries(valid.map((day) => {
    const totals = new Map();
    for (const entry of value[day]) {
      if (typeof entry?.process !== 'string' || !entry.process.trim() ||
          typeof entry.route !== 'string' || !entry.route.trim() || !counter(entry.up) || !counter(entry.down)) continue;
      const { process, route, up, down } = entry;
      accumulate(totals, { process, route, up, down }, 2000);
    }
    return [day, [...totals.values()]];
  }));
}

function summarizeDeltas(baseline, connections) {
  const next = new Map();
  const deltas = new Map();
  for (const { id, process, start, observation, upload, download } of connections) {
    const prior = baseline.get(id);
    const previous = prior && start && prior.start && start !== prior.start ? undefined : prior;
    if (!process) {
      // Keep the last attribution baseline through a temporary missing process name.
      if (previous) next.set(id, previous);
      continue;
    }
    const net = (value, last) => counter(value) ? (value >= last ? value - last : value) : 0;
    const up = net(upload, previous?.upload ?? 0);
    const down = net(download, previous?.download ?? 0);
    const savedUp = counter(upload) ? upload : previous?.upload;
    const savedDown = counter(download) ? download : previous?.download;
    next.set(id, { start: start || previous?.start, upload: savedUp, download: savedDown });
    if (!up && !down) continue;
    const route = observation?.kind === 'adapter' ? observation.adapter || 'Адаптер'
      : { vpn: 'VPN', direct: 'Напрямую', block: 'Блокировка', unknown: 'Неизвестно' }[observation?.kind] || 'Неизвестно';
    accumulate(deltas, { process, route, up, down });
  }
  return { next, deltas };
}

function sampleTraffic(days, baseline, connections, now = Date.now()) {
  const { next, deltas } = summarizeDeltas(baseline, connections);
  // A quiet poll shouldn't rebuild or sort any of the persisted daily data.
  if (!deltas.size) return { days, baseline: next };
  const day = localDay(now);
  const totals = new Map();
  for (const entry of days[day] || []) accumulate(totals, entry);
  let changed = false;
  for (const delta of deltas.values()) if (accumulate(totals, delta, 2000)) changed = true;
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
    for (const entry of entries) accumulate(totals, entry);
  }
  return [...totals.values()].sort((a, b) => (b.up + b.down) - (a.up + a.down));
}

module.exports = { localDay, sampleTraffic, trafficTotals, restoreTrafficDays };

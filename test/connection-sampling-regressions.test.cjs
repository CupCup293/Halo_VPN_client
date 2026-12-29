const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { sampleTraffic, trafficTotals, localDay } = require('../electron/traffic-usage.cjs');
const { activeGameNames, gameCompatibilityRules } = require('../electron/game-compatibility.cjs');

const source = fs.readFileSync(require.resolve('../electron/main.cjs'), 'utf8');
function fixture(gameCompatibility = false) {
  const reading = source.slice(source.indexOf('function readConnections()'), source.indexOf('function refreshAppNetwork('));
  const reset = source.slice(source.indexOf('function resetSession()'), source.indexOf('async function disconnectNow('));
  const requests = [];
  const core = { running: true, api: () => new Promise((resolve) => requests.push(resolve)) };
  return new Function('core', 'requests', 'sampleTraffic', 'gameCompatibility', 'activeGameNames', 'gameCompatibilityRules', 'process', `
    let connectionRead = null, connected = true, connectedAt = 1, trafficDirty = false;
    let trafficBaseline = new Map(), activeObservations = new Map(), activeGameConnections = [];
    let health, exitCatalog, vpnExit, currentNode;
    const appObservations = new Map();
    const store = { data: { trafficUsage: {}, settings: { tun: true, gameCompatibility }, appRules: [] }, save() {} };
    const effectiveRules = () => [];
    const appliedConfig = { rules: gameCompatibilityRules(store.data.settings) };
    const broadcast = () => {};
    const connectionProcess = ({ process }) => process;
    const observedRoute = (c) => ({ kind: c.chains?.[0] === 'DIRECT' ? 'direct' : 'vpn', rule: c.rule, rulePayload: c.rulePayload, observedAt: Date.now() });
    ${reading}
    ${reset}
    return {
      read: readConnections, requests, reset: resetSession,
      connect() { connected = true; connectedAt += 1; },
      disconnecting() { connected = false; },
      days: () => store.data.trafficUsage,
      observations: () => [...activeObservations.keys()],
      games: () => activeGameConnections,
    };
  `)(core, requests, sampleTraffic, gameCompatibility, activeGameNames, gameCompatibilityRules, {platform:'win32'});
}

const response = (id, upload) => ({ connections: [{ id, process: 'browser.exe', upload, download: 0 }] });

test('a new VPN session starts a distinct sample and ignores the old session response', async () => {
  const f = fixture();
  const old = f.read();
  assert.equal(f.read(), old, 'concurrent readers still share a poll within one session');
  f.reset();
  f.connect();
  const current = f.read();
  assert.notEqual(current, old);
  f.requests[0](response('old', 500));
  assert.deepEqual(await old, { connections: [] });
  assert.equal(f.read(), current, 'the old poll must not clear the new in-flight request');
  f.requests[1](response('new', 25));
  assert.equal((await current).connections[0].id, 'new');
  assert.deepEqual(f.observations(), ['new']);
  const today = localDay(Date.now());
  assert.equal(trafficTotals(f.days(), today, today)[0].up, 25);
});

test('a result arriving during disconnect cannot restore observations or add traffic', async () => {
  const f = fixture();
  const old = f.read();
  f.disconnecting();
  f.requests[0](response('old', 500));
  assert.deepEqual(await old, { connections: [] });
  assert.deepEqual(f.observations(), []);
  assert.deepEqual(f.days(), {});
});

test('game activity follows existing native connection observations and never leaks across an old session', async()=>{
  const f=fixture(true);
  const game={connections:[{id:'game',process:'cs2.exe',rule:'ProcessName',rulePayload:'cs2.exe',chains:['DIRECT'],upload:1,download:0}]};
  let current=f.read();f.requests[0](game);await current;assert.deepEqual(f.games(),['Counter-Strike 2']);
  const old=f.read();f.reset();f.connect();assert.deepEqual(f.games(),[]);
  current=f.read();f.requests[1](game);assert.deepEqual(await old,{connections:[]});assert.deepEqual(f.games(),[]);
  f.requests[2](response('browser',2));await current;assert.deepEqual(f.games(),[]);
});
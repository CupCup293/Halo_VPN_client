const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { buildRules, buildConfig, toYaml, VPN } = require('../electron/config.cjs');

const other = 'direct-app.exe';
const voice = 'voice-app.exe';
const reject = (process) => 'AND,((PROCESS-NAME,' + process + '),(NETWORK,UDP)),REJECT';
const settings = { mode: 'blocked', categories: Object.fromEntries(
  ['rkn', 'youtube', 'meta', 'twitter', 'ai', 'discord', 'telegram', 'geoblock', 'spotify', 'torrents'].map((id) => [id, false])
) };

// Faithfully model the pinned mihomo tunnel.match behavior for this fixture:
// matching a rule whose outbound lacks UDP capability skips to the next rule.
// The fixture uses an unrelated public test destination so no GEO/local rule matches.
function route(rules, process, network, udpSupport = {}) {
  for (const rule of rules) {
    const proc = rule.match(/^PROCESS-NAME,([^,]+),([^,]+)$/);
    const udpGuard = rule.match(/^AND,\(\(PROCESS-NAME,([^,]+)\),\(NETWORK,UDP\)\),REJECT$/);
    const fallback = rule.match(/^MATCH,([^,]+)$/);
    const adapter = proc?.[1] === process ? proc[2]
      : udpGuard?.[1] === process && network === 'udp' ? 'REJECT'
      : fallback?.[1];
    if (!adapter || (network === 'udp' && udpSupport[adapter] === false)) continue;
    return adapter;
  }
}

test('explicit app VPN refuses UDP when the selected VPN cannot carry it', () => {
  const rules = buildRules({ settings, appRules: [{ process: voice, action: 'vpn' }] });
  const first = rules.indexOf('PROCESS-NAME,' + voice + ',' + VPN);
  assert.equal(rules[first + 1], reject(voice));
  assert.equal(rules.at(-1), 'MATCH,DIRECT');
  assert.equal(route(rules, voice, 'udp', { VPN: false }), 'REJECT');
  assert.equal(route(rules, voice, 'udp', { VPN: true }), VPN);
  assert.equal(route(rules, voice, 'tcp', { VPN: false }), VPN);
  // The pre-fix rules skipped the app's VPN and matched the normal direct default.
  assert.equal(route(rules.filter((rule) => rule !== reject(voice)), voice, 'udp', { VPN: false }), 'DIRECT');
});

test('an explicit Direct app and unassigned apps still use their original routing', () => {
  const rules = buildRules({ settings, appRules: [
    { process: voice, action: 'vpn' }, { process: other, action: 'direct' },
  ] });
  assert.ok(!rules.includes(reject(other)));
  for (const network of ['udp', 'tcp']) {
    assert.equal(route(rules, other, network, { VPN: false }), 'DIRECT');
    assert.equal(route(rules, 'unassigned.exe', network, { VPN: false }), 'DIRECT');
  }
});

test('a pinned app exit stays pinned: unsupported UDP cannot fall back to the main VPN', () => {
  const rules = buildRules({ settings, appRules: [{ process: voice, action: 'vpn', vpnNode: 'Pinned' }] });
  const pinned = rules.find((rule) => rule.startsWith('PROCESS-NAME,' + voice + ',HALO-VERIFIED-')).split(',')[2];
  assert.equal(rules[rules.indexOf('PROCESS-NAME,' + voice + ',' + pinned) + 1], reject(voice));
  assert.equal(route(rules, voice, 'udp', { [pinned]: false, VPN: true }), 'REJECT');
  assert.equal(route(rules, voice, 'udp', { [pinned]: true, VPN: true }), pinned);
  assert.equal(route(rules, voice, 'tcp', { [pinned]: false, VPN: true }), pinned);
});

test('an app policy blocked by a route restriction stays ahead of the UDP guard', () => {
  const rules = buildRules({ settings, appRules: [{ process: voice, action: 'vpn', policyBlocked: true }] });
  assert.equal(rules[0], 'PROCESS-NAME,' + voice + ',REJECT');
  assert.equal(route(rules, voice, 'tcp', { VPN: true }), 'REJECT');
  assert.equal(route(rules, voice, 'udp', { VPN: true }), 'REJECT');
});

const bin = path.resolve(__dirname, '..', 'resources', process.platform === 'win32' ? 'core/mihomo.exe' : 'core-linux/mihomo');
test('the bundled mihomo parser accepts the app PROCESS-NAME + NETWORK UDP guard', {
  skip: !fs.existsSync(bin) && 'bundled mihomo unavailable', timeout: 10000,
}, (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'halo-udp-rule-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const config = buildConfig({
    settings: { mode: 'global', mixedPort: 0 }, controller: { port: 9097, secret: 'test' },
    appRules: [{ process: voice, action: 'vpn' }],
  });
  config.rules = config.rules.filter((rule) => !rule.startsWith('GEOIP,'));
  config.dns = { enable: false };
  const file = path.join(dir, 'config.yaml');
  fs.writeFileSync(file, toYaml(config));
  execFileSync(bin, ['-t', '-d', dir, '-f', file], { timeout: 8000, stdio: 'pipe' });
});

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { SERVICE_VERSION, ServiceClient } = require('../electron/service.cjs');
const { createServiceActions } = require('../electron/service-actions.cjs');
const { statusScript } = require('../electron/firewall.cjs');

test('Windows service readiness rejects an outdated mihomo even when protocol matches', async () => {
  const service = new ServiceClient({ exePath: 'unused', corePath: 'unused', secretFile: 'unused' });
  service.coreHash = 'current-bundled-hash';
  service.installed = async () => true;
  service.request = async () => ({ version: SERVICE_VERSION, coreHash: 'old-installed-hash' });
  assert.equal(await service.ready(), false);
  assert.deepEqual(await service.info(), { installed: true, running: true, outdated: true });
  service.request = async () => ({ version: SERVICE_VERSION, coreHash: 'current-bundled-hash' });
  assert.equal(await service.ready(), true);
  assert.deepEqual(await service.info(), { installed: true, running: true, outdated: false });
  service.request = async () => ({ version: 'older protocol', coreHash: 'current-bundled-hash' });
  assert.equal(await service.ready(), false);
});

function maintenanceFixture() {
  let queued = Promise.resolve();
  const queue = (task) => {
    const result = queued.then(task);
    queued = result.catch(() => {});
    return result;
  };
  const events = [];
  let connected = true;
  let installed = true;
  let releaseBlock;
  const block = new Promise((resolve) => { releaseBlock = resolve; });
  const actions = createServiceActions({
    queue, assertWindows() {}, cancelReconnect() {},
    connected: () => connected, viaService: () => installed,
    disconnect: async () => { events.push('disconnect'); connected = false; },
    connect: async () => { events.push('restart'); connected = true; },
    readInfo: async () => ({ running: installed, outdated: true }),
    install: async () => { events.push('install-begin'); await block; installed = true; events.push('install-end'); },
    uninstall: async () => { events.push('uninstall-begin'); await block; installed = false; events.push('uninstall-end'); },
    refresh: async () => { events.push('refresh'); },
    setTun: async () => { events.push('tun'); },
  });
  return { actions, queue, events, releaseBlock };
}

test('elevated install, TUN setup and uninstall all hold the same lifecycle queue', async () => {
  for (const operation of ['install', 'enableTun', 'uninstall']) {
    const f = maintenanceFixture();
    const pending = f.actions[operation]();
    const unrelatedConnect = f.queue(async () => f.events.push('user-connect'));
    await new Promise((resolve) => setImmediate(resolve));
    assert.ok(f.events.includes('disconnect'));
    assert.ok(!f.events.includes('user-connect'));
    f.releaseBlock();
    await Promise.all([pending, unrelatedConnect]);
    assert.equal(f.events.at(-1), 'user-connect');
    if (operation === 'enableTun') assert.ok(f.events.indexOf('install-end') < f.events.indexOf('tun'));
    if (operation === 'uninstall') assert.ok(f.events.indexOf('disconnect') < f.events.indexOf('uninstall-begin'));
  }
});

const executable = 'C:\\Apps\\voice.exe';
test('Kill Switch verification covers protocol, ports, local address, interfaces and service scope', () => {
  const script = statusScript(executable);
  for (const property of ['port.Protocol', 'port.LocalPort', 'port.RemotePort', 'address.LocalAddress',
    'interface.InterfaceAlias', 'interfaceType.InterfaceType', 'service.Service']) {
    assert.ok(script.includes('@($' + property + ').Count -eq 1'));
  }
  assert.match(script, /Get-NetFirewallPortFilter/);
  assert.match(script, /Get-NetFirewallAddressFilter/);
  assert.match(script, /Get-NetFirewallServiceFilter/);
});

test('Windows PowerShell reports a narrowed firewall rule as partial, never configured', {
  skip: process.platform !== 'win32',
}, () => {
  const name = 'HaloVPN-App-' + createHash('sha256').update(executable.toLowerCase()).digest('hex').slice(0, 32);
  // Load the stubs once; leave automatic module loading disabled so a missing
  // stub fails immediately rather than querying the runner's real firewall.
  const program = [
    '$ErrorActionPreference = "Stop"',
    '$PSModuleAutoLoadingPreference = "None"',
    'function Get-NetFirewallRule { param([string]$PolicyStore) [pscustomobject]@{ Name="' + name + '"; Group="Halo VPN Application Protection"; Action="Block"; Direction="Outbound"; Enabled="True"; Profile="Any" } }',
    'function Get-NetFirewallProfile { param([string]$PolicyStore) [pscustomobject]@{ Enabled="True"; AllowLocalFirewallRules="True" } }',
    'function Get-NetFirewallApplicationFilter { param([Parameter(ValueFromPipeline=$true)]$item) process { [pscustomobject]@{ Program="' + executable + '" } } }',
    'function Get-NetFirewallAddressFilter { param([Parameter(ValueFromPipeline=$true)]$item) process { [pscustomobject]@{ LocalAddress="Any"; RemoteAddress=@("0.0.0.0-126.255.255.255","128.0.0.0-255.255.255.255","::/0") } } }',
    'function Get-NetFirewallPortFilter { param([Parameter(ValueFromPipeline=$true)]$item) process { [pscustomobject]@{ Protocol=$script:fixture.Protocol; LocalPort=$script:fixture.LocalPort; RemotePort="Any" } } }',
    'function Get-NetFirewallInterfaceFilter { param([Parameter(ValueFromPipeline=$true)]$item) process { [pscustomobject]@{ InterfaceAlias=$script:fixture.InterfaceAlias } } }',
    'function Get-NetFirewallInterfaceTypeFilter { param([Parameter(ValueFromPipeline=$true)]$item) process { [pscustomobject]@{ InterfaceType="Any" } } }',
    'function Get-NetFirewallServiceFilter { param([Parameter(ValueFromPipeline=$true)]$item) process { [pscustomobject]@{ Service=$script:fixture.Service } } }',
    'foreach ($command in @("Get-NetFirewallRule","Get-NetFirewallProfile","Get-NetFirewallApplicationFilter","Get-NetFirewallAddressFilter","Get-NetFirewallPortFilter","Get-NetFirewallInterfaceFilter","Get-NetFirewallInterfaceTypeFilter","Get-NetFirewallServiceFilter")) {',
    '  if ((Get-Command $command).CommandType -ne "Function") { throw "Missing firewall stub: $command" }',
    '}',
    'function Test-FixtureStatus {',
    statusScript(executable),
    '}',
    '$cases = @(',
    '  @{ Name="unrestricted"; Protocol="Any"; LocalPort="Any"; InterfaceAlias="Any"; Service="Any" }',
    '  @{ Name="protocol"; Protocol="TCP"; LocalPort="Any"; InterfaceAlias="Any"; Service="Any" }',
    '  @{ Name="port"; Protocol="Any"; LocalPort="443"; InterfaceAlias="Any"; Service="Any" }',
    '  @{ Name="interface"; Protocol="Any"; LocalPort="Any"; InterfaceAlias="Ethernet"; Service="Any" }',
    '  @{ Name="service"; Protocol="Any"; LocalPort="Any"; InterfaceAlias="Any"; Service="Dnscache" }',
    ')',
    'foreach ($case in $cases) {',
    '  $script:fixture = $case',
    '  "{0}={1}" -f $case.Name, (Test-FixtureStatus)',
    '}',
  ].join('\n');
  const output = execFileSync('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(program, 'utf16le').toString('base64')], {
    encoding: 'utf8', windowsHide: true, timeout: 30000, stdio: ['ignore', 'pipe', 'pipe'],
  }).trim().split(/\r?\n/);
  assert.deepEqual(output, [
    'unrestricted=configured',
    'protocol=partial',
    'port=partial',
    'interface=partial',
    'service=partial',
  ]);
});

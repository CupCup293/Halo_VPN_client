const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { createHash } = require('node:crypto');
const path = require('node:path');
const { stat } = require('node:fs/promises');

const exec = promisify(execFile);
const GROUP = 'Halo VPN Application Protection';
const REMOTE = ['0.0.0.0-126.255.255.255', '128.0.0.0-255.255.255.255', '::/0'];
const quote = (value) => "'" + value.replaceAll("'", "''") + "'";
const encoded = (script) => Buffer.from(script, 'utf16le').toString('base64');
const powershell = () => path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const args = (script) => ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded(script)];
const ruleName = (exePath) => 'HaloVPN-App-' + createHash('sha256').update(exePath.toLowerCase()).digest('hex').slice(0, 32);
const unavailableProfiles = 'Where-Object { $_.Enabled -ne "True" -or $_.AllowLocalFirewallRules -eq "False" }';

const fullFilterChecks = [
  ['port', 'Protocol', ['Any', '256']],
  ['port', 'LocalPort', ['Any']],
  ['port', 'RemotePort', ['Any']],
  ['address', 'LocalAddress', ['Any']],
  ['interface', 'InterfaceAlias', ['Any']],
  ['interfaceType', 'InterfaceType', ['Any']],
  ['service', 'Service', ['Any']],
];

function fullFilterPredicate() {
  return fullFilterChecks.map(([group, property, values]) => {
    const ref = `$${group}.${property}`;
    return `(@(${ref}).Count -eq 1 -and ([string](${ref}) -in @(${values.map(quote).join(',')})))`;
  }).join(' -and ');
}

function statusScript(exePath) {
  return [
    `$rule = Get-NetFirewallRule -PolicyStore ActiveStore | Where-Object Name -eq ${quote(ruleName(exePath))}`,
    'if (!$rule) { return "absent" }',
    'if (@($rule).Count -ne 1) { return "partial" }',
    '$profiles = Get-NetFirewallProfile -PolicyStore ActiveStore',
    '$program = ($rule | Get-NetFirewallApplicationFilter).Program',
    '$address = $rule | Get-NetFirewallAddressFilter',
    '$addresses = $address.RemoteAddress',
    '$port = $rule | Get-NetFirewallPortFilter',
    '$interface = $rule | Get-NetFirewallInterfaceFilter',
    '$interfaceType = $rule | Get-NetFirewallInterfaceTypeFilter',
    '$service = $rule | Get-NetFirewallServiceFilter',
    `if ($rule.Group -eq ${quote(GROUP)} -and $rule.Action -eq "Block" -and $rule.Direction -eq "Outbound" -and $rule.Enabled -eq "True" -and $rule.Profile -eq "Any" -and $program -eq ${quote(exePath)} -and !($profiles | ${unavailableProfiles}) -and $addresses.Count -eq 3 -and !( (${REMOTE.map(quote).join(',')}) | Where-Object { $_ -notin $addresses }) -and ${fullFilterPredicate()}) { return "configured" }; return "partial"`,
  ].join('\n');
}

async function firewallStatus(exePath) {
  if (process.platform !== 'win32' || !exePath) return 'unknown';
  const script = [
    '$ErrorActionPreference = "Stop"',
    statusScript(exePath),
  ].join('\n');
  try {
    const { stdout } = await exec(powershell(), args(script), { windowsHide: true, timeout: 5000 });
    const status = stdout.trim();
    return ['absent', 'configured', 'partial'].includes(status) ? status : 'unknown';
  } catch { return 'unknown'; }
}

async function configureFirewall(exePath, enabled) {
  if (process.platform !== 'win32' || typeof exePath !== 'string' || !/^[a-z]:\\[^"\r\n]+\.exe$/i.test(exePath)) {
    throw new Error('Выберите установленный .exe на локальном диске');
  }
  if (enabled && !(await stat(exePath)).isFile()) throw new Error('Файл приложения недоступен');
  const name = quote(ruleName(exePath));
  const group = quote(GROUP);
  const script = [
    '$ErrorActionPreference = "Stop"',
    '$marker = "HKLM:\\SOFTWARE\\Halo VPN\\Application Protection"',
    `$rule = Get-NetFirewallRule -Name ${name} -PolicyStore PersistentStore -ErrorAction SilentlyContinue`,
    `if ($rule -and $rule.Group -ne ${group}) { exit 3 }`,
    enabled
      ? [
          `if (Get-NetFirewallProfile -PolicyStore ActiveStore | ${unavailableProfiles}) { exit 4 }`,
          'New-Item $marker -Force | Out-Null',
          '$created = !$rule',
          `if ($created) { New-NetFirewallRule -Name ${name} -DisplayName "Halo VPN · Kill Switch" -Group ${group} -Program ${quote(exePath)} -Direction Outbound -Action Block -Profile Any -Protocol Any -RemoteAddress ${REMOTE.map(quote).join(',')} | Out-Null }`,
          `$status = & { ${statusScript(exePath)} }`,
          `if ($status -ne "configured") { if ($created) { Remove-NetFirewallRule -Name ${name} -PolicyStore PersistentStore }; if (!(Get-NetFirewallRule -Group ${group} -PolicyStore PersistentStore -ErrorAction SilentlyContinue)) { Remove-Item $marker -ErrorAction SilentlyContinue }; exit 4 }`,
        ].join('\n')
      : `if ($rule) { $rule | Remove-NetFirewallRule }; if (!(Get-NetFirewallRule -Group ${group} -PolicyStore PersistentStore -ErrorAction SilentlyContinue)) { Remove-Item $marker -ErrorAction SilentlyContinue }`,
  ].join('\n');
  const elevated = [
    'try {',
    `  $process = Start-Process -FilePath ${quote(powershell())} -ArgumentList ${quote(args(script).join(' '))} -Verb RunAs -WindowStyle Hidden -Wait -PassThru -ErrorAction Stop`,
    '  exit $process.ExitCode',
    '} catch { exit 1223 }',
  ].join('\n');
  try {
    await exec(powershell(), args(elevated), { windowsHide: true });
  } catch (error) {
    if (error.code === 1223) throw new Error('Windows не получила разрешение администратора');
    if (error.code === 4) throw new Error('Windows не применила Kill Switch. Проверьте, что брандмауэр включён для всех профилей');
    throw new Error('Не удалось изменить правило брандмауэра Windows');
  }
  return enabled ? 'configured' : 'absent';
}

module.exports = { configureFirewall, firewallStatus, statusScript };

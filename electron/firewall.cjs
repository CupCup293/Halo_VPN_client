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

async function firewallStatus(exePath) {
  if (process.platform !== 'win32' || !exePath) return 'unknown';
  const script = [
    '$ErrorActionPreference = "Stop"',
    `$rule = Get-NetFirewallRule -PolicyStore ActiveStore | Where-Object Name -eq ${quote(ruleName(exePath))}`,
    'if (!$rule) { "absent"; exit }',
    '$profiles = Get-NetFirewallProfile -PolicyStore ActiveStore',
    '$program = ($rule | Get-NetFirewallApplicationFilter).Program',
    '$addresses = ($rule | Get-NetFirewallAddressFilter).RemoteAddress',
    `if ($rule.Group -eq ${quote(GROUP)} -and $rule.Action -eq "Block" -and $rule.Direction -eq "Outbound" -and $rule.Enabled -eq "True" -and $rule.Profile -eq "Any" -and $program -eq ${quote(exePath)} -and !($profiles | Where-Object Enabled -ne "True") -and $addresses.Count -eq 3 -and !((${REMOTE.map(quote).join(',')}) | Where-Object { $_ -notin $addresses })) { "configured" } else { "partial" }`,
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
      ? `New-Item $marker -Force | Out-Null; if (!$rule) { New-NetFirewallRule -Name ${name} -DisplayName "Halo VPN · блокировка прямого выхода" -Group ${group} -Program ${quote(exePath)} -Direction Outbound -Action Block -Profile Any -Protocol Any -RemoteAddress ${REMOTE.map(quote).join(',')} | Out-Null }`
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
    throw new Error(error.code === 1223 ? 'Windows не получила разрешение администратора' : 'Не удалось изменить правило брандмауэра Windows');
  }
  return firewallStatus(exePath);
}

module.exports = { configureFirewall, firewallStatus };

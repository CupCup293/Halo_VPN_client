// Системные вещи: системный прокси, права администратора, список процессов (Windows), прокси и автозапуск (Linux).
const { execFile } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const INET_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings';
const BYPASS = 'localhost;127.*;10.*;172.16.*;172.17.*;172.18.*;172.19.*;172.2*;172.30.*;172.31.*;192.168.*;<local>';

function run(cmd, args, timeout) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { windowsHide: true, timeout }, (err, stdout) => (err ? reject(err) : resolve(String(stdout))));
  });
}

/**
 * Linux: прокси GNOME (gsettings) и KDE (kwriteconfig5/6). Окружения без них прокси не поддерживают —
 * тогда приложения можно направить на 127.0.0.1:<порт> вручную или включить TUN.
 */
async function setLinuxProxy(enabled, port) {
  const tries = [];
  const gs = (...args) => run('gsettings', ['set', ...args], 5000);
  if (enabled) {
    tries.push((async () => {
      for (const kind of ['http', 'https', 'socks']) {
        await gs(`org.gnome.system.proxy.${kind}`, 'host', '127.0.0.1');
        await gs(`org.gnome.system.proxy.${kind}`, 'port', String(port));
      }
      await gs('org.gnome.system.proxy', 'ignore-hosts', "['localhost', '127.0.0.0/8', '10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '::1']");
      await gs('org.gnome.system.proxy', 'mode', 'manual');
    })());
  } else {
    tries.push(gs('org.gnome.system.proxy', 'mode', 'none'));
  }
  if (/kde/i.test(process.env.XDG_CURRENT_DESKTOP || '')) {
    const kwrite = (bin) => (key, value) => run(bin, ['--file', 'kioslaverc', '--group', 'Proxy Settings', '--key', key, value], 5000);
    for (const bin of ['kwriteconfig6', 'kwriteconfig5']) {
      const w = kwrite(bin);
      tries.push(enabled
        ? (async () => {
            await w('httpProxy', `http://127.0.0.1 ${port}`);
            await w('httpsProxy', `http://127.0.0.1 ${port}`);
            await w('socksProxy', `socks://127.0.0.1 ${port}`);
            await w('ProxyType', '1');
          })()
        : w('ProxyType', '0'));
    }
  }
  const results = await Promise.allSettled(tries);
  if (results.every((r) => r.status === 'rejected')) throw new Error('В этом окружении рабочего стола системный прокси не поддерживается');
}

/** Автозапуск в Linux: ярлык в ~/.config/autostart (app.setLoginItemSettings в Linux не работает). */
function setLinuxAutostart(on, command) {
  const dir = path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'autostart');
  const file = path.join(dir, 'halo-vpn.desktop');
  if (!on) {
    fs.rmSync(file, { force: true });
    return;
  }
  const exec = command.map((part) => (/[\s"'\\$`]/.test(part) ? `"${part.replace(/(["\\$`])/g, '\\$1')}"` : part)).join(' ');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(file, `[Desktop Entry]\nType=Application\nName=Halo VPN\nExec=${exec}\nTerminal=false\nX-GNOME-Autostart-enabled=true\n`, 'utf8');
}

async function setSystemProxy(enabled, port) {
  if (process.platform === 'linux') return setLinuxProxy(enabled, port);
  if (process.platform !== 'win32') return;
  if (enabled) {
    await run('reg', ['add', INET_KEY, '/v', 'ProxyServer', '/t', 'REG_SZ', '/d', `127.0.0.1:${port}`, '/f']);
    await run('reg', ['add', INET_KEY, '/v', 'ProxyOverride', '/t', 'REG_SZ', '/d', BYPASS, '/f']);
    await run('reg', ['add', INET_KEY, '/v', 'ProxyEnable', '/t', 'REG_DWORD', '/d', '1', '/f']);
  } else {
    await run('reg', ['add', INET_KEY, '/v', 'ProxyEnable', '/t', 'REG_DWORD', '/d', '0', '/f']);
  }
}

async function isAdmin() {
  if (process.platform !== 'win32') return process.getuid?.() === 0;
  try {
    await run('net', ['session']);
    return true;
  } catch {
    return false;
  }
}

async function hasLinuxTunCapability(executable) {
  if (process.platform !== 'linux') return false;
  try {
    const output = await run('getcap', [executable], 3000);
    return output.trim().slice(executable.length).trim().split(/\s+/).some((entry) => {
      const match = /^([a-z_,]+)=([eip]+)$/.exec(entry);
      return match && match[1].split(',').includes('cap_net_admin') && match[2].includes('e') && match[2].includes('p');
    });
  } catch {
    return false;
  }
}

function relaunchAsAdmin(exePath, args) {
  const argList = args.length ? `-ArgumentList '${args.join(' ').replaceAll("'", "''")}'` : '';
  return run('powershell', ['-NoProfile', '-NonInteractive', '-Command', `Start-Process -FilePath '${exePath.replace(/'/g, "''")}' ${argList} -Verb RunAs -WindowStyle Hidden -ErrorAction Stop`]);
}

/** Запущенные процессы с окнами/сетью: [{ name, path }] без дублей. */
async function runningProcesses() {
  if (process.platform !== 'win32') return [];
  const out = await run('powershell', [
    '-NoProfile',
    '-Command',
    'Get-Process | Where-Object { $_.Path } | Select-Object -Property ProcessName,Path | ConvertTo-Json -Compress',
  ]);
  let list = [];
  try {
    list = JSON.parse(out);
  } catch {
    return [];
  }
  if (!Array.isArray(list)) list = [list];
  const seen = new Map();
  for (const p of list) {
    const file = p.Path.split('\\').pop();
    if (/^(svchost|conhost|RuntimeBroker|dllhost|sihost|ctfmon|smartscreen)\.exe$/i.test(file)) continue;
    if (/\\Windows\\(System32|SysWOW64)\\/i.test(p.Path)) continue;
    if (!seen.has(file.toLowerCase())) seen.set(file.toLowerCase(), { name: p.ProcessName, process: file, path: p.Path });
  }
  return [...seen.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** Установленные программы из разделов Uninstall реестра: [{ name, process, path }]. */
async function installedApps() {
  if (process.platform !== 'win32') return [];
  const script = [
    "$keys = 'HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*','HKLM:\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*','HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*'",
    'Get-ItemProperty $keys -ErrorAction SilentlyContinue | Where-Object { $_.DisplayName -and $_.DisplayIcon -and -not $_.SystemComponent } | Select-Object DisplayName,DisplayIcon | ConvertTo-Json -Compress',
  ].join('; ');
  let list = [];
  try {
    list = JSON.parse(await run('powershell', ['-NoProfile', '-Command', script]));
  } catch {
    return [];
  }
  if (!Array.isArray(list)) list = [list];
  const seen = new Map();
  for (const p of list) {
    const exe = String(p.DisplayIcon).replace(/"/g, '').replace(/,\s*-?\d+$/, '').trim();
    if (!/\.exe$/i.test(exe) || /unins\w*\.exe$|uninstall|setup|installer|install |vc_redist|update|service\.exe$|helper/i.test(exe)) continue;
    const file = exe.split('\\').pop();
    if (!seen.has(file.toLowerCase())) seen.set(file.toLowerCase(), { name: String(p.DisplayName).replace(/\s+\(?(x64|64-bit|x86)\)?$/i, ''), process: file, path: exe });
  }
  return [...seen.values()].sort((a, b) => a.name.localeCompare(b.name));
}

// Другие VPN/прокси-клиенты: если они работают, они перехватывают трафик мимо Halo.
const KNOWN_CLIENTS = [
  [/^(clash-verge|verge-mihomo|clash-verge-service)$/i, 'Clash Verge Rev'],
  [/^(clash for windows|clash-win64|cfw)$/i, 'Clash for Windows'],
  [/^v2rayn$/i, 'v2rayN'],
  [/^(hiddify|hiddifycli|hiddify-service)$/i, 'Hiddify'],
  [/^nekoray|^nekobox$/i, 'NekoRay'],
  [/^(amneziavpn|amneziavpn-service)$/i, 'AmneziaVPN'],
  [/^happ$/i, 'Happ'],
  [/^(flclash|flclashcore)$/i, 'FlClash'],
  [/^(karing|karingservice)$/i, 'Karing'],
  [/^outline/i, 'Outline'],
];

/**
 * Ищет конфликты: чужие клиенты, чужие TUN-адаптеры и системный прокси не на нашем порту.
 * ownPort — порт Halo, ownProxyOn — включал ли прокси сам Halo.
 */
async function detectConflicts(ownPort) {
  if (process.platform !== 'win32') return [];
  const script = [
    '$p = (Get-Process | Select-Object -ExpandProperty ProcessName) -join ","',
    "$a = (Get-NetAdapter -ErrorAction SilentlyContinue | Where-Object { $_.Status -eq 'Up' -and $_.Name -ne 'Halo' -and ($_.InterfaceDescription -match 'Wintun|WireGuard|sing-tun|Meta Tunnel' -or $_.Name -match 'Mihomo|Meta|Clash|sing|tun|wg') } | Select-Object -ExpandProperty Name) -join ','",
    '"$p|$a"',
  ].join('; ');
  const out = [];
  try {
    const [procs, adapters] = (await run('powershell', ['-NoProfile', '-Command', script])).trim().split('|');
    const names = new Set();
    for (const proc of procs.split(',')) for (const [re, title] of KNOWN_CLIENTS) if (re.test(proc.trim())) names.add(title);
    for (const title of names) out.push({ kind: 'client', title });
    for (const a of adapters.split(',').filter(Boolean)) out.push({ kind: 'tun', title: a });
  } catch {
    /* PowerShell недоступен */
  }
  const proxy = await foreignProxy(ownPort);
  if (proxy) out.push({ kind: 'proxy', title: proxy });
  return out;
}

/** Адрес чужого системного прокси или null, если прокси выключен или указывает на Halo. Дёшево — только реестр. */
async function foreignProxy(ownPort) {
  if (process.platform !== 'win32') return null;
  try {
    const reg = await run('reg', ['query', INET_KEY]);
    const enabled = /ProxyEnable\s+REG_DWORD\s+0x1/.test(reg);
    const server = (reg.match(/ProxyServer\s+REG_SZ\s+(\S+)/) || [])[1] || '';
    return enabled && server && server !== `127.0.0.1:${ownPort}` ? server : null;
  } catch {
    return null;
  }
}

/**
 * Настоящая сетевая карта (Wi-Fi/Ethernet), через которую идёт интернет, — без чужих TUN-адаптеров.
 * К ней Halo привязывает исходящий трафик, чтобы «напрямую» не уходило в TUN другого клиента.
 */
async function physicalInterface() {
  if (process.platform !== 'win32') return null;
  const script =
    "Get-NetRoute -DestinationPrefix '0.0.0.0/0' -ErrorAction SilentlyContinue | Where-Object { $_.NextHop -notlike '198.18.*' -and $_.InterfaceAlias -notmatch 'Mihomo|Meta|Clash|sing|tun|wg|Halo|WireGuard' } | Sort-Object { $_.RouteMetric + $_.InterfaceMetric } | Select-Object -First 1 -ExpandProperty InterfaceAlias";
  try {
    return (await run('powershell', ['-NoProfile', '-Command', script])).trim() || null;
  } catch {
    return null;
  }
}

async function currentAdapters() {
  if (process.platform !== 'win32') return [];
  const script = [
    '$ErrorActionPreference = "Stop"',
    '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
    '$profiles = @(Get-NetConnectionProfile)',
    '$routes = @(Get-NetRoute -DestinationPrefix "0.0.0.0/0" -ErrorAction SilentlyContinue | Where-Object NextHop -ne "0.0.0.0" | Sort-Object { $_.RouteMetric + $_.InterfaceMetric })',
    '$result = @(foreach ($adapter in Get-NetAdapter -Physical) {',
    '  $medium = [int]$adapter.NdisPhysicalMedium',
    '  $kind = if ($medium -in 1,9) { "wifi" } elseif ($medium -eq 14) { "ethernet" } else { continue }',
    '  $route = $routes | Where-Object InterfaceIndex -eq $adapter.ifIndex | Select-Object -First 1',
    '  $profile = $profiles | Where-Object InterfaceIndex -eq $adapter.ifIndex | Select-Object -First 1',
    '  @{ kind = $kind; adapterId = ([guid]$adapter.InterfaceGuid).ToString(); id = $profile.InstanceID; name = $profile.Name; interfaceName = $adapter.Name; up = ($adapter.Status -eq "Up"); ready = ($adapter.Status -eq "Up" -and $null -ne $route); metric = if ($route) { $route.RouteMetric + $route.InterfaceMetric } else { 2147483647 } }',
    '})',
    'ConvertTo-Json -InputObject $result -Compress',
  ].join('\n');
  try {
    const output = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], 5000);
    return JSON.parse(output).map((adapter) => ({ ...adapter, id: adapter.id?.replace(/[{}]/g, '').toLowerCase() || null }));
  } catch {
    return [];
  }
}

function bestUplinks(adapters) {
  const ready = adapters.filter((adapter) => adapter.ready).sort((a, b) => a.metric - b.metric);
  return Object.fromEntries(['wifi', 'ethernet'].map((kind) => [kind, ready.find((adapter) => adapter.kind === kind)]));
}

async function currentUplinks() {
  return bestUplinks(await currentAdapters());
}

module.exports = { setLinuxAutostart, setSystemProxy, isAdmin, hasLinuxTunCapability, relaunchAsAdmin, runningProcesses, installedApps, detectConflicts, foreignProxy, physicalInterface, currentUplinks, currentAdapters, bestUplinks };

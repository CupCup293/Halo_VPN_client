// WindowsPrincipal reflects the effective, UAC-filtered token. net session
// instead needs the unrelated Server service (LanmanServer) to be running.
async function windowsTokenIsElevated(run) {
  const command = "$identity = [Security.Principal.WindowsIdentity]::GetCurrent(); " +
    "$principal = [Security.Principal.WindowsPrincipal]::new($identity); " +
    "if ($principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {'1'} else {'0'}";
  try {
    return (await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], 5000)).trim() === '1';
  } catch {
    return false;
  }
}

module.exports = { windowsTokenIsElevated };

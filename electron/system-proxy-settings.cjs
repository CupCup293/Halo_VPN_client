const windowsProxyBypass = [
  'localhost', '127.*', '10.*',
  ...Array.from({ length: 16 }, (_, i) => `172.${16 + i}.*`),
  '192.168.*', '<local>',
].join(';');

async function linuxProxySettings(run, enabled, port, env = process.env) {
  if (/kde|plasma/i.test(env.XDG_CURRENT_DESKTOP || '')) {
    const major = env.KDE_SESSION_VERSION === '5' ? 5 : 6;
    let lastError;
    // Try the alternate plasma tool only if the expected binary isn't installed.
    for (const bin of [`kwriteconfig${major}`, `kwriteconfig${major === 5 ? 6 : 5}`]) {
      const write = (key, value) => run(bin, ['--file', 'kioslaverc', '--group', 'Proxy Settings', '--key', key, value], 5000);
      try {
        if (enabled) {
          await write('httpProxy', `http://127.0.0.1 ${port}`);
          await write('httpsProxy', `http://127.0.0.1 ${port}`);
          await write('socksProxy', `socks://127.0.0.1 ${port}`);
        }
        await write('ProxyType', enabled ? '1' : '0');
        return;
      } catch (error) {
        lastError = error;
        if (error.code !== 'ENOENT') break;
      }
    }
    throw new Error('Не удалось настроить системный прокси KDE Plasma', { cause: lastError });
  }

  const gs = (...args) => run('gsettings', ['set', ...args], 5000);
  try {
    if (enabled) {
      for (const kind of ['http', 'https', 'socks']) {
        await gs(`org.gnome.system.proxy.${kind}`, 'host', '127.0.0.1');
        await gs(`org.gnome.system.proxy.${kind}`, 'port', String(port));
      }
      await gs('org.gnome.system.proxy', 'ignore-hosts', "['localhost', '127.0.0.0/8', '10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '::1']");
    }
    await gs('org.gnome.system.proxy', 'mode', enabled ? 'manual' : 'none');
  } catch (error) {
    throw new Error('В этом окружении рабочего стола системный прокси не поддерживается', { cause: error });
  }
}

module.exports = { windowsProxyBypass, linuxProxySettings };

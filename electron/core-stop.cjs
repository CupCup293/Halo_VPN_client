function waitForChildClose(closed, timeout) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => resolve(false), timeout);
    closed.then(() => { clearTimeout(timer); resolve(true); }, (error) => { clearTimeout(timer); reject(error); });
  });
}

async function stopLocalChild(proc, closed, { grace = 2000, forceWait = 1200 } = {}) {
  proc.kill('SIGTERM');
  if (await waitForChildClose(closed, grace)) return;
  // A stuck process must not hold the connect/disconnect queue indefinitely.
  proc.kill('SIGKILL');
  if (!await waitForChildClose(closed, forceWait)) throw new Error('Не удалось остановить процесс ядра Halo');
}

module.exports = { stopLocalChild };

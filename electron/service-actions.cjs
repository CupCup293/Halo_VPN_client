// Keep elevated SCM mutations in the same queue as starting/stopping mihomo.
function createServiceActions({ queue, assertWindows, cancelReconnect, connected, viaService,
  disconnect, connect, readInfo, install, uninstall, refresh, setTun }) {
  const run = (task) => {
    assertWindows();
    cancelReconnect();
    return queue(task);
  };
  return {
    install: () => run(async () => {
      const restart = connected();
      if (restart && viaService()) await disconnect();
      try {
        await install();
      } finally {
        await refresh();
      }
      if (restart && !connected()) await connect();
    }),
    enableTun: () => run(async () => {
      const restart = connected();
      try {
        const info = await readInfo();
        if (!info.running || info.outdated) {
          if (restart && viaService()) await disconnect();
          await install();
        }
        if (connected()) await disconnect();
        await setTun();
        if (restart) await connect();
      } finally { await refresh(); }
    }),
    uninstall: () => run(async () => {
      if (connected() && viaService()) await disconnect();
      try {
        await uninstall();
      } finally {
        await refresh();
      }
    }),
  };
}

module.exports = { createServiceActions };

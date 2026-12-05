// Publish a connection only while the core that just started is still running.
async function startConnection(core, configureProxy, selectNode, ready, cleanup) {
  try {
    await core.start();
    if (!core.running) throw new Error('Ядро остановилось при подключении');
    await configureProxy();
    await selectNode();
    if (!core.running) throw new Error('Ядро остановилось при подключении');
    ready();
  } catch (error) {
    await cleanup();
    throw error;
  }
}

module.exports = { startConnection };

const net = require('node:net');
const { setTimeout: wait } = require('node:timers/promises');

function probeLocalPort(port, signal) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host: '127.0.0.1', port, signal });
    socket.once('connect', () => { socket.destroy(); resolve(); });
    socket.once('error', reject);
  });
}

// Mihomo exposes /version before its configured proxy listeners finish opening.
async function waitForLocalListeners(core, ports, { timeout = 3000, probe = probeLocalPort } = {}) {
  if (!ports.length) return;
  const signal = AbortSignal.timeout(timeout);
  await Promise.all([...new Set(ports)].map(async (port) => {
    try {
      while (core.running) {
        signal.throwIfAborted();
        try {
          await probe(port, signal);
          return;
        } catch (error) {
          if (error.code !== 'ECONNREFUSED') throw error;
          await wait(50, undefined, { signal });
        }
      }
      throw new Error('Ядро остановилось при подключении');
    } catch (error) {
      throw new Error(`Прокси Halo не готов на порту ${port}: ${error.message}`, { cause: error });
    }
  }));
}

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
    try {
      await cleanup();
    } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], `${error.message}. ${cleanupError.message}`);
    }
    throw error;
  }
}

async function shutdownConnection(restoreProxy, stopCore, reset) {
  const errors = [];
  try { await restoreProxy(); } catch (error) { errors.push(error); }
  try { await stopCore(); } catch (error) { errors.push(error); }
  reset();
  if (errors.length === 1) throw errors[0];
  if (errors.length) throw new AggregateError(errors, errors.map(({ message }) => message).join('. '));
}

module.exports = { startConnection, waitForLocalListeners, shutdownConnection };

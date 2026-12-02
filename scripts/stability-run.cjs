const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const { Core } = require('../electron/core.cjs');
const { freePort } = require('../electron/network-diagnostics.cjs');
const { toYaml } = require('../electron/config.cjs');

async function run() {
  const [mode, raw] = process.argv.slice(2);
  const amount = Number(raw);
  if (!['cycles', 'hours'].includes(mode) || !Number.isSafeInteger(amount) || amount < 1) {
    throw new Error('Использование: node scripts/stability-run.cjs cycles 1000 | hours 24');
  }
  const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'halo-stability-'));
  const resources = path.join(__dirname, '..', 'resources');
  const binPath = path.join(resources, process.platform === 'win32' ? 'core/mihomo.exe' : 'core-linux/mihomo');
  const core = new Core({ binPath, workDir });
  const started = Date.now();
  const timed = mode === 'hours';
  const stopAt = timed ? started + amount * 3600000 : Infinity;
  const metrics = { mode, amount, completed: 0, crashesInjected: 0, slowestStartMs: 0, slowestRecoveryMs: 0, minRssBytes: null, maxRssBytes: 0 };
  let stopping = false;
  process.once('SIGINT', () => { stopping = true; });
  try {
    for (const name of ['GeoIP.dat', 'GeoSite.dat']) await fs.copyFile(path.join(resources, 'geo', name), path.join(workDir, name));
    core.controller.port = await freePort();
    core.writeConfig(toYaml({
      'external-controller': `127.0.0.1:${core.controller.port}`,
      secret: core.controller.secret, 'geodata-mode': true, 'geo-auto-update': false,
      rules: ['GEOIP,ru-blocked,REJECT,no-resolve', 'GEOSITE,ru-available-only-inside,REJECT', 'MATCH,REJECT'],
    }));
    if (timed) await core.start();
    while (!stopping && Date.now() < stopAt && (timed || metrics.completed < amount)) {
      const before = Date.now();
      if (!timed) {
        await core.start();
        metrics.slowestStartMs = Math.max(metrics.slowestStartMs, Date.now() - before);
      }
      if (timed) {
        await delay(Math.min(30000, Math.max(0, stopAt - Date.now())));
        await core.api('GET', '/version');
      }
      if ((metrics.completed + 1) % (timed ? 60 : 25) === 0) {
        const exited = once(core, 'exit', { signal: AbortSignal.timeout(10000) });
        const failed = Date.now();
        core.proc.kill();
        await exited;
        metrics.crashesInjected++;
        await core.start();
        metrics.slowestRecoveryMs = Math.max(metrics.slowestRecoveryMs, Date.now() - failed);
      }
      if (!timed) {
        await core.stop();
        await freePort(core.controller.port);
      }
      metrics.completed++;
      const rss = process.memoryUsage().rss;
      metrics.minRssBytes = Math.min(metrics.minRssBytes ?? rss, rss);
      metrics.maxRssBytes = Math.max(metrics.maxRssBytes, rss);
      if (metrics.completed % 25 === 0) console.log(JSON.stringify({ ...metrics, elapsedMs: Date.now() - started }));
    }
    await core.stop();
    await freePort(core.controller.port);
    console.log(JSON.stringify({ ...metrics, elapsedMs: Date.now() - started, result: stopping ? 'interrupted' : 'passed' }));
    if (stopping) process.exitCode = 130;
  } finally {
    await core.stop();
    await fs.rm(workDir, { recursive: true, force: true });
  }
}

run().catch((error) => { console.error(error); process.exitCode = 1; });

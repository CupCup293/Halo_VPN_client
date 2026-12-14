// Scheduled checks and explicit installs share one installation gate. Never hold the
// connection queue while asking the user or preparing a recovery copy.
function createAppUpdates({ updater, enabled, session, confirm, prepare, commit }) {
  let checking = null;
  let installing = null;
  let deferred = null;

  async function apply(automatic) {
    if (updater.state.status !== 'ready' || !updater.canInstall) throw new Error('Сначала скачайте обновление');
    const version = updater.state.latest;
    const valid = () => (!automatic || enabled()) &&
      updater.state.status === 'ready' && updater.state.latest === version;
    let approved = null;
    let prepared = false;
    while (valid()) {
      const current = session();
      if (current !== null && current !== approved) {
        if (automatic && deferred === version) return;
        if (!(await confirm(version, automatic))) {
          if (automatic) deferred = version;
          if (!automatic || session() !== null) return;
        } else {
          approved = current;
        }
        continue;
      }
      if (!prepared) {
        await prepare();
        prepared = true;
        continue;
      }
      // A connect already in the lifecycle queue can finish after the last check.
      const result = await commit(() => valid() && (session() === null || session() === approved));
      if (result !== 'retry') return;
    }
  }

  function install(automatic = false) {
    if (!installing) installing = apply(automatic).finally(() => { installing = null; });
    return installing;
  }

  async function run() {
    await updater.check({ refreshReady: true });
    if (!enabled() || !updater.canInstall) return;
    if (updater.state.status === 'available' && updater.state.canInstall) await updater.download();
    if (enabled() && updater.state.status === 'ready' && updater.state.canInstall) await install(true);
  }

  return {
    install,
    get installing() { return Boolean(installing); },
    get checking() { return Boolean(checking); },
    check() {
      if (!enabled() || installing) return Promise.resolve();
      if (!checking) checking = run().finally(() => { checking = null; });
      return checking;
    },
    onDisconnect() {
      if (!enabled() || updater.state.status !== 'ready') return Promise.resolve();
      return install(true);
    },
  };
}

// A one-shot request only applies to the expected version shortly after setup.
function takeUpdateReconnect(store, version, now = Date.now()) {
  const marker = store.data.updateReconnect;
  if (!marker) return false;
  delete store.data.updateReconnect;
  try { store.save(); } catch { return false; }
  return marker.version === version && Number.isFinite(marker.at) &&
    marker.at <= now && now - marker.at < 30 * 60 * 1000;
}

module.exports = { createAppUpdates, takeUpdateReconnect };

/** Check outside the queue, but never apply a finding to a different VPN session. */
function createConflictRefresh({ readContext, scan, commit, queued }) {
  let pending = null;

  return function refresh() {
    const context = readContext();
    if (!context) return Promise.resolve(null);
    if (pending?.key === context.key) return pending.promise;
    const job = { key: context.key };
    pending = job;
    job.promise = Promise.resolve().then(() => scan(context.port)).then((findings) => queued(() => {
      if (pending !== job || readContext()?.key !== context.key) return null;
      return commit(findings);
    })).finally(() => {
      if (pending === job) pending = null;
    });
    return job.promise;
  };
}

function createProxyGuard({ queued, context, inspect, waitForPort, restore, claim, write }) {
  let pending = null;
  return function guard() {
    if (pending) return pending;
    const now = context();
    if (!now || (!now.connected && !now.owned)) return Promise.resolve();
    pending = queued(async () => {
      const current = context();
      if (!current) return;
      if (!current.connected) {
        if (current.owned) await restore();
        return;
      }
      if (!current.enabled || !current.ready) return;
      const isCurrent = () => {
        const latest = context();
        return latest?.connected && latest.ready && latest.enabled && latest.session === current.session && latest.port === current.port;
      };
      const replacement = await inspect(current.port);
      if (!replacement || !isCurrent()) return;
      // Registration can change while the core is between starting and
      // listening. Never take over Windows until the intended port accepts.
      await waitForPort(current.port);
      if (!isCurrent()) return;
      // Treat a partial registry write as ours as well, so disconnect can
      // use the existing journal to recover it.
      claim();
      await write(current.port);
    }).finally(() => { pending = null; });
    return pending;
  };
}

module.exports = { createConflictRefresh, createProxyGuard };

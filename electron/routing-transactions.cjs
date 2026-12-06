const { randomUUID } = require('node:crypto');

const FIELDS = [
  'appRules', 'routingGroups', 'routingProfiles', 'routingBindings',
  'routingManual', 'activeRoutingProfile', 'temporaryRoutes',
];
const NO_ROUTE_CHANGE = Symbol('unchanged routing');
const routingFields = (data) => Object.fromEntries(FIELDS.map((field) => [field, data[field]]));

function prepareRoutingChange(data, change, validate) {
  const before = routingFields(data);
  const draft = { ...data, ...structuredClone(before) };
  const result = change(draft);
  if (result === NO_ROUTE_CHANGE) return null;
  validate(data, draft);
  return { before, after: routingFields(draft), draft, result };
}

async function commitRoutingChange({ data, prepared, apply, save, announce }) {
  Object.assign(data(), prepared.after);
  try {
    await apply();
    save();
  } catch (error) {
    // Network polling may have recorded traffic or events while apply was
    // pending. Restore only our own fields and persist a coherent state.
    Object.assign(data(), prepared.before);
    const failures = [];
    try { await apply(); } catch (rollback) { failures.push(rollback.message); }
    try { save(); } catch (rollback) { failures.push(rollback.message); }
    announce();
    if (failures.length) {
      throw new Error(`${error.message}. Не удалось восстановить правила: ${failures.join(' / ')}`, { cause: error });
    }
    throw error;
  }
  announce();
  return prepared.result ?? true;
}

function createImportPreviews() {
  let latest = null;
  const changed = () => new Error('Файл предпросмотра изменился. Откройте его ещё раз');

  return {
    begin() {
      latest = { token: randomUUID(), data: null, applying: false };
      return latest.token;
    },
    publish(token, data) {
      if (latest?.token !== token) throw changed();
      latest.data = data;
      return token;
    },
    open(token) {
      const current = latest;
      if (!current?.data || current.token !== token) throw changed();
      if (current.applying) throw new Error('Этот импорт уже применяется');
      current.applying = true;
      return {
        data: structuredClone(current.data),
        assertCurrent() {
          if (current !== latest) throw changed();
        },
        finish(success) {
          if (current !== latest) return;
          if (success) latest = null;
          else current.applying = false;
        },
      };
    },
  };
}

module.exports = {
  NO_ROUTE_CHANGE, prepareRoutingChange, commitRoutingChange, createImportPreviews,
};

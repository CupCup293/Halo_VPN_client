const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

function load(relative, imports, append = '') {
  const filename = path.join(__dirname, '..', relative);
  const source = readFileSync(filename, 'utf8') + append;
  const { outputText } = ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022,
  } });
  const result = { exports: {} };
  const jsx = (type, props) => ({ type, props: props || {} });
  const fakeImport = (id) => {
    if (id === 'react/jsx-runtime') return { jsx, jsxs: jsx };
    if (Object.hasOwn(imports, id)) return imports[id];
    throw new Error('Unexpected import: ' + id);
  };
  new Function('require', 'module', 'exports', outputText)(fakeImport, result, result.exports);
  return result.exports;
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

function storeFixture() {
  const writes = [];
  const effects = [];
  const listeners = new Set();
  let finish;
  let reject;
  let hook = 0;
  const initial = new Promise((resolve, fail) => { finish = resolve; reject = fail; });
  const noopSub = () => () => {};
  const halo = {
    call: () => initial,
    onState: (listener) => { listeners.add(listener); return () => listeners.delete(listener); },
    onDelay: noopSub, onTraffic: noopSub, onError: noopSub, onUpdate: noopSub,
  };
  const react = {
    createContext: () => ({}),
    useState: (v) => {
      const id = hook++;
      return [id === 0 ? null : v, (next) => { if (id === 0) writes.push(next); }];
    },
    useRef: (current) => ({ current }),
    useEffect: (effect) => { effects.push(effect); },
    useCallback: (f) => f,
    useMemo: (f) => f(),
  };
  const { HaloProvider } = load('src/store.tsx', { react, './api': { halo } });
  HaloProvider({ children: null });
  return {
    writes, finish, reject,
    unmount: effects[0](),
    push: (state) => listeners.forEach((fn) => fn(state)),
  };
}

test('an old renderer snapshot cannot overwrite a newer connection state event', async () => {
  const renderer = storeFixture();
  const live = { connected: true, activeProfileId: 'new' };
  renderer.push(live);
  renderer.finish({ connected: false, activeProfileId: 'old' });
  await tick();
  assert.deepEqual(renderer.writes, [live]);
  renderer.unmount();
});

test('a renderer that was unmounted does not apply an in-flight initial IPC reply', async () => {
  const renderer = storeFixture();
  renderer.unmount();
  renderer.finish({ connected: true });
  await tick();
  assert.deepEqual(renderer.writes, []);
});

function profileFixture(clipboardError) {
  const selections = [];
  const messages = [];
  const renames = [];
  const profile = { id: 'inactive', name: 'Inactive', nodes: [], url: 'https://example.test/profile' };
  const toast = (message) => messages.push(message);
  const clipboard = async () => { if (clipboardError) throw clipboardError; };
  const run = async (channel, arg) => {
    if (channel === 'profile:select') selections.push(arg);
    if (channel === 'clipboard:write') {
      try { await clipboard(); } catch (error) { toast(error.message); }
    }
  };
  const { ProfileCard } = load('src/screens/Profiles.tsx', {
    react: {}, 'framer-motion': { motion: new Proxy({}, { get: (_obj, key) => key }) },
    '../api': { halo: { call: clipboard } },
    '../components/ui': {},
    '../store': { useHalo: () => ({ state: {}, toast, run }) },
    '../util': { timeAgo: () => '' },
  }, '\nexport { ProfileCard };');
  const card = ProfileCard({ profile, active: false, updating: null, renaming: null, setRenaming: (v) => renames.push(v) });
  function find(node, predicate) {
    if (Array.isArray(node)) {
      for (const child of node) { const match = find(child, predicate); if (match) return match; }
      return;
    }
    if (!node?.props) return;
    return predicate(node) ? node : find(node.props.children, predicate);
  }
  return { card, profile, messages, renames, selections, find: (predicate) => find(card, predicate) };
}

test('double-clicking the name of an inactive profile opens rename without selecting the profile', () => {
  const { card, find, profile, renames, selections } = profileFixture();
  const name = find((el) => el.props.className === 'profile-name ellipsis');
  for (let i = 0; i < 2; i++) {
    let stopped = false;
    name.props.onClick?.({ stopPropagation: () => { stopped = true; } });
    if (!stopped) card.props.onClick();
  }
  name.props.onDoubleClick({ stopPropagation() {} });
  assert.deepEqual(renames, [{ id: profile.id, name: profile.name }]);
  assert.deepEqual(selections, []);
  card.props.onClick();
  assert.deepEqual(selections, [profile.id]);
});

test('a rejected clipboard write never displays a success message', async () => {
  const { find, messages } = profileFixture(new Error('Буфер обмена недоступен'));
  const copy = find((el) => el.type === 'button' && Array.isArray(el.props.children) && el.props.children.includes(' Ссылка'));
  assert.ok(copy, 'copy-link button');
  await copy.props.onClick();
  assert.deepEqual(messages, ['Буфер обмена недоступен']);
});

test('a completed clipboard write displays the success message', async () => {
  const { find, messages } = profileFixture();
  const copy = find((el) => el.type === 'button' && Array.isArray(el.props.children) && el.props.children.includes(' Ссылка'));
  await copy.props.onClick();
  assert.deepEqual(messages, ['Ссылка подписки скопирована']);
});

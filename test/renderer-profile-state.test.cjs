const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

function load(relative, imports, append = '', location = { hash: '' }) {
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
  new Function('require', 'module', 'exports', 'location', outputText)(fakeImport, result, result.exports, location);
  return result.exports;
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

function storeFixture(hash) {
  const writes = [];
  const effects = [];
  const listeners = new Set();
  let onUpdate;
  let renderedState = null;
  let finish;
  let reject;
  let hook = 0;
  const initial = new Promise((resolve, fail) => { finish = resolve; reject = fail; });
  const noopSub = () => () => {};
  const halo = {
    call: () => initial,
    onState: (listener) => { listeners.add(listener); return () => listeners.delete(listener); },
    onDelay: noopSub, onTraffic: noopSub, onError: noopSub, onUpdate: (fn) => { onUpdate = fn; return () => {}; },
  };
  const react = {
    createContext: () => ({}),
    useState: (v) => {
      const id = hook++;
      return [typeof v === 'function' ? v() : v, (next) => {
        if (id !== 0) return;
        const value = typeof next === 'function' ? next(renderedState) : next;
        if (value !== renderedState) writes.push(value);
        renderedState = value;
      }];
    },
    useRef: (current) => ({ current }),
    useEffect: (effect) => { effects.push(effect); },
    useCallback: (f) => f,
    useMemo: (f) => f(),
  };
  const { HaloProvider } = load('src/store.tsx', { react, './api': { halo } }, '', { hash: hash ?? '' });
  const tree = HaloProvider({ children: null });
  return {
    writes, finish, reject, screen: tree.props.value.screen,
    progress: (update) => onUpdate(update),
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

test('an obsolete desktop screen hash falls back instead of crashing the application', () => {
  const invalid = storeFixture('#retired-screen');
  invalid.unmount();
  const valid = storeFixture('#settings');
  valid.unmount();
  assert.equal(invalid.screen, 'home');
  assert.equal(valid.screen, 'settings');
});

test('updater progress received during startup is not lost behind an older IPC snapshot', async () => {
  const renderer = storeFixture();
  const fresh = { state: 'downloading', progress: 25 };
  renderer.progress(fresh);
  renderer.finish({ connected: false, update: { state: 'available' } });
  await tick();
  renderer.unmount();
  assert.deepEqual(renderer.writes, [{ connected: false, update: fresh }]);
});

test('a later full state event wins over preceding updater progress', async () => {
  const renderer = storeFixture();
  renderer.progress({ state: 'downloading', progress: 25 });
  const live = { connected: false, update: { state: 'ready' } };
  renderer.push(live);
  renderer.finish({ connected: false, update: { state: 'available' } });
  await tick();
  renderer.unmount();
  assert.deepEqual(renderer.writes, [live]);
});

function profileFixture(clipboardError, usage = null) {
  const selections = [];
  const messages = [];
  const renames = [];
  const profile = { id: 'inactive', name: 'Inactive', nodes: [], url: 'https://example.test/profile', usage };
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

test('profile cards distinguish missing provider metadata from an unlimited plan', () => {
  const hasText = (card, label) => Boolean(card.find((el) => el.props.children === label));
  const unknown = profileFixture();
  assert.equal(hasText(unknown, 'Нет данных о трафике'), true);
  assert.equal(hasText(unknown, 'Срок неизвестен'), true);
  assert.equal(hasText(unknown, 'Трафик без ограничений'), false);
  const unlimited = profileFixture(undefined, { total: 0, upload: 0, download: 0, expire: 0 });
  assert.equal(hasText(unlimited, 'Трафик без ограничений'), true);
  assert.equal(hasText(unlimited, 'Без срока'), true);
});

function importFixture({ clipboard, add }) {
  const calls = [];
  const messages = [];
  const stateWrites = [];
  let stateIndex = 0;
  const { Profiles } = load('src/screens/Profiles.tsx', {
    react: {
      useState: (value) => {
        const index = stateIndex++;
        return [value, (next) => stateWrites.push([index, next])];
      },
      useRef: (current) => ({ current }),
    },
    'framer-motion': { motion: new Proxy({}, { get: (_obj, key) => key }) },
    '../api': { halo: {} },
    '../components/ui': {},
    '../store': { useHalo: () => ({
      state: { profiles: [], settings: { updateSubsHours: 0 } },
      toast: (message) => messages.push(message),
      run: async (channel, url) => {
        calls.push([channel, url]);
        if (channel === 'clipboard:read') return clipboard();
        if (channel === 'profile:add') return add(url);
      },
    }) },
    '../util': {},
  });
  const tree = Profiles();
  function find(node, predicate) {
    if (Array.isArray(node)) return node.map((child) => find(child, predicate)).find(Boolean);
    if (!node?.props) return;
    return predicate(node) ? node : find(node.props.children, predicate);
  }
  const input = find(tree, (el) => el.props.className === 'import-input');
  const button = find(tree, (el) => el.props.className === 'btn btn-accent');
  return { input, button, calls, messages, stateWrites };
}

test('a slow clipboard read on focus cannot replace a link typed after focus', async () => {
  let deliver;
  const { input, stateWrites } = importFixture({ clipboard: () => new Promise((resolve) => { deliver = resolve; }) });
  const pending = input.props.onFocus();
  input.props.onChange({ target: { value: 'https://example.test/typed' } });
  deliver('https://example.test/clipboard');
  await pending;
  assert.deepEqual(stateWrites.filter(([index]) => index === 0), [[0, 'https://example.test/typed']]);
});

test('a second Enter during clipboard import does not start a second batch', async () => {
  let deliver;
  const { input, calls } = importFixture({ clipboard: () => new Promise((resolve) => { deliver = resolve; }), add: () => 'added' });
  const first = input.props.onKeyDown({ key: 'Enter' });
  const second = input.props.onKeyDown({ key: 'Enter' });
  assert.equal(calls.filter(([channel]) => channel === 'clipboard:read').length, 1);
  deliver('https://example.test/one');
  await Promise.all([first, second]);
  assert.equal(calls.filter(([channel]) => channel === 'profile:add').length, 1);
});

test('a partially completed batch leaves only the failed links to retry', async () => {
  const failed = 'https://example.test/unavailable';
  const { button, stateWrites } = importFixture({
    clipboard: () => 'https://example.test/added\n' + failed,
    add: (url) => url === failed ? undefined : 'new-id',
  });
  await button.props.onClick();
  assert.deepEqual(stateWrites.filter(([index]) => index === 0), [[0, failed]]);
});

test('prefilled clipboard links retain separators in the single-line input', async () => {
  const { input, stateWrites } = importFixture({
    clipboard: () => 'https://example.test/one\r\nhttps://example.test/two',
  });
  await input.props.onFocus();
  assert.deepEqual(stateWrites.filter(([index]) => index === 0), [[0, 'https://example.test/one https://example.test/two']]);
});

test('traffic samples retain 60 points, isolate sessions and unsubscribe on disconnect', () => {
  let sample = null, effect, listener, cleanup;
  const react = {
    createContext: () => ({}),
    useState: () => [sample, (v) => { sample = typeof v === 'function' ? v(sample) : v; }],
    useEffect: (fn) => { effect = fn; },
  };
  const halo = { onTraffic(fn) { listener = fn; return () => { listener = null; }; } };
  const { TrafficProvider } = load('src/store.tsx', { react, './api': { halo } }, '\nexport { TrafficProvider };');
  const render = (scope) => TrafficProvider({ scope, children: null }).props.value;
  render(1);
  cleanup = effect();
  for (let i = 1; i <= 65; i++) listener({ down: i, up: 2 * i });
  assert.equal(render(1).history.down.length, 60);
  assert.equal(render(1).history.up[0], 12);
  assert.equal(render(1).traffic.down, 65);
  assert.deepEqual(render(2).history.down, []);
  cleanup();
  cleanup = effect();
  listener({ down: 8, up: 4 });
  assert.deepEqual(render(2).history.down, [8]);
  assert.equal(render(null).traffic.up, 0);
  cleanup();
  effect();
  assert.equal(listener, null);
});

test('routing buttons indicate slow changes, suppress duplicates and ignore stale completions', async () => {
  const refs = [];
  let cursor, pending = null;
  const react = {
    useRef(initial) { return refs[cursor++] ||= { current: initial }; },
    useState() { return [pending, (next) => { pending = next; }]; },
  };
  const { Segmented } = load('src/components/ui.tsx', {
    react, 'framer-motion': {}, 'country-flag-icons/react/3x2': {}, '../util': {},
  });
  const calls = [];
  const options = ['blocked', 'except-ru', 'global'].map((value) => ({ value, label: value }));
  function render() {
    cursor = 0;
    return Segmented({ value: 'blocked', options, onChange: (value) =>
      new Promise((resolve) => calls.push({ value, resolve })) }).props.children.map((el) => el.props);
  }
  const style = { setProperty() {}, removeProperty() {} };
  const click = (index) => render()[index].onClick({ currentTarget: { style } });
  click(0);
  click(1);
  click(1);
  assert.equal(render()[1]['data-pending'], true);
  assert.equal(render()[0]['aria-pressed'], false);
  assert.equal(render()[1].className, 'active');
  click(2);
  assert.equal(render()[2]['aria-pressed'], true);
  assert.deepEqual(calls.map((c) => c.value), ['except-ru', 'global']);
  calls[0].resolve(true);
  await tick();
  assert.equal(render()[2]['data-pending'], true);
  calls[1].resolve(undefined);
  await tick();
  assert.equal(pending, null);
  assert.equal(render()[0]['aria-pressed'], true);
});

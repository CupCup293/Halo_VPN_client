const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const source = (file) => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const tick = () => new Promise((resolve) => setImmediate(resolve));
const deferred = () => {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
};
function screen({ call = () => new Promise(() => {}), run = async () => undefined } = {}) {
  const state = { connected: true, connectedAt: 1, categories: {}, settings: {}, userSites: [] };
  const values = [], refs = [];
  let cursor, ref, effects;
  const jsx = (type, props) => ({ type, props });
  const imports = {
    'react/jsx-runtime': { jsx, jsxs: jsx }, '../components/ui': {},
    'framer-motion': { motion: new Proxy({}, { get: (_o, key) => key }) },
    '../api': { halo: { call } }, '../store': { useHalo: () => ({ state, run }) },
    react: {
      useState(initial) {
        const index = cursor++;
        if (!(index in values)) values[index] = initial;
        return [values[index], (v) => { values[index] = v; }];
      },
      useRef(initial) { const i = ref++; return refs[i] ||= { current: initial }; },
      useEffect(effect) { effects.push(effect); },
    },
  };
  const { outputText } = ts.transpileModule(source('src/screens/Rules.tsx'), { compilerOptions: {
    module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022,
  } });
  const mod = { exports: {} };
  new Function('require', 'exports', outputText)((name) => imports[name], mod.exports);
  function find(node, predicate) {
    if (Array.isArray(node)) return node.map((item) => find(item, predicate)).find(Boolean);
    if (!node?.props) return;
    return predicate(node) ? node : find(node.props.children, predicate);
  }
  const render = () => {
    cursor = ref = 0; effects = [];
    const tree = mod.exports.Rules();
    return {
      effect: effects[0],
      input: find(tree, (el) => el.type === 'input'),
      result: find(tree, (el) => el.props.className?.startsWith('site-result ')),
      count: find(tree, (el) => typeof el.props.children === 'string' && el.props.children.endsWith('правил в ядре')),
      add: find(tree, (el) => el.type === 'button' && el.props.children === 'Всегда через VPN'),
    };
  };
  return { render, state };
}

test('a late core rules reply cannot show a rule count after disconnect', async () => {
  const pending = deferred();
  const f = screen({ call: () => pending.promise });
  const cleanup = f.render().effect();
  if (typeof cleanup === 'function') cleanup();
  f.state.connected = false;
  f.render().effect();
  pending.resolve({ rules: [{ type: 'MATCH', proxy: 'VPN' }] });
  await tick();
  assert.equal(f.render().count, undefined);
});

test('editing the hostname discards an in-flight diagnostic for the previous site', async () => {
  const pending = deferred();
  const f = screen({ run: () => pending.promise });
  f.render().input.props.onChange({ target: { value: 'old.example' } });
  const done = f.render().input.props.onKeyDown({ key: 'Enter' });
  f.render().input.props.onChange({ target: { value: 'new.example' } });
  pending.resolve({ host: 'old.example', ok: true, route: 'vpn' });
  await done;
  assert.equal(f.render().result, undefined);
});

test('if saving a site fails the renderer preserves the typed address', async () => {
  const f = screen();
  f.render().input.props.onChange({ target: { value: 'keep.example' } });
  await f.render().add.props.onClick();
  assert.equal(f.render().input.props.value, 'keep.example');
});

test('two site additions made before the next renderer state update both persist', async () => {
  const main = source('electron/main.cjs');
  const sites = main.slice(main.indexOf("  handle('sites:set'"), main.indexOf("  handle('apps:running'"));
  const handlers = new Map();
  const store = { data: { userSites: [] }, save() {} };
  let queue = Promise.resolve();
  const serial = (work) => { const done = queue.then(work); queue = done.catch(() => {}); return done; };
  new Function('handle', 'serial', 'store', 'validate', 'applyConfig', 'broadcast', sites)(
    (channel, fn) => handlers.set(channel, fn), serial, store, require('../electron/validate.cjs'), async () => {}, () => {});
  const f = screen({ run: async (channel, param) => handlers.get(channel)(param) });
  f.render().input.props.onChange({ target: { value: 'one.example' } });
  const first = f.render().add.props.onClick();
  f.render().input.props.onChange({ target: { value: 'two.example' } });
  const second = f.render().add.props.onClick();
  await Promise.all([first, second]);
  assert.deepEqual(store.data.userSites.map(({ domain }) => domain), ['one.example', 'two.example']);
});

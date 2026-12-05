const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

function fixture(run) {
  const state = { connected: true, connectedAt: 1, activeProfileId: 'a', settings: { mode: 'blocked' }, profiles: [], appRules: [] };
  const model = { state, currentNode: 'one', run, traffic: { down: 0, up: 0 }, history: {}, delays: {} };
  const values = [], refs = [], effects = [];
  let slot, ref, effect;
  const jsx = (type, props) => ({ type, props });
  const imports = {
    'react/jsx-runtime': { jsx, jsxs: jsx }, '../components/ui': {},
    'framer-motion': { motion: new Proxy({}, { get: (_obj, name) => name }) },
    '../store': { useHalo: () => model },
    '../util': { formatSpeed: () => ({ value: '0', unit: 'B/s' }), formatDuration: () => '00:01' },
    react: {
      useState(initial) {
        const i = slot++;
        if (!(i in values)) values[i] = initial;
        return [values[i], (value) => { values[i] = value; }];
      },
      useRef(initial) { return refs[ref++] ||= { current: initial }; },
      useEffect(fn, deps) {
        const i = effect++;
        if (effects[i]?.deps.every((value, d) => Object.is(value, deps[d]))) return;
        effects[i]?.cleanup?.();
        effects[i] = { deps, cleanup: fn() };
      },
    },
  };
  const source = fs.readFileSync(path.join(__dirname, '../src/screens/Home.tsx'), 'utf8');
  const { outputText } = ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX,
  } });
  const mod = { exports: {} };
  let timer;
  new Function('require', 'exports', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', outputText)(
    (id) => imports[id], mod.exports, (fn) => { timer = fn; }, () => { timer = null; }, () => 0, () => {});
  function find(tree, match) {
    if (Array.isArray(tree)) return tree.map((node) => find(node, match)).find(Boolean);
    if (!tree?.props) return;
    return match(tree) ? tree : find(tree.props.children, match);
  }
  function render() {
    slot = ref = effect = 0;
    const tree = mod.exports.Home();
    return {
      ip: find(tree, (item) => item.props.label === 'IP через VPN').props,
      speed: find(tree, (item) => item.props.label === 'Мбит/с').props,
      ipCheck: find(tree, (item) => item.props.title === 'Проверить IP ещё раз').props.onClick,
    };
  }
  return { render, model, runTimer: () => timer?.() };
}

test('selecting another live server invalidates and refreshes the displayed VPN IP', async () => {
  const results = [{ vpn: { ip: '192.0.2.1' } }, { vpn: { ip: '192.0.2.2' } }];
  const f = fixture(async () => results.shift());
  f.render();
  await f.runTimer();
  assert.equal(f.render().ip.info.ip, '192.0.2.1');
  f.model.currentNode = 'two';
  assert.equal(f.render().ip.info, undefined);
  await f.runTimer();
  assert.equal(f.render().ip.info.ip, '192.0.2.2');
});

test('a failed fresh speed test does not present the previous success as current', async () => {
  const results = [{ mbps: 123 }, undefined];
  const f = fixture(async () => results.shift());
  await f.render().speed.onClick();
  assert.equal(f.render().speed.value, '123');
  await f.render().speed.onClick();
  assert.equal(f.render().speed.value, '—');
});

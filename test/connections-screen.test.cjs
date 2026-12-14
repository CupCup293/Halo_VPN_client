const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const source = readFileSync(path.join(__dirname, '../src/screens/Connections.tsx'), 'utf8');
function fixture() {
  const state = { connected: true, connectedAt: 10 };
  const row = { id: 'a', metadata: { host: 'some.example', destinationIP: '192.0.2.1' },
    process: 'resolved.exe', download: 1, chains: [] };
  const values = [];
  const replies = [];
  let effects = [], cursor = 0;
  function find(node, predicate) {
    if (Array.isArray(node)) return node.map((child) => find(child, predicate)).find(Boolean);
    if (!node?.props) return;
    return predicate(node) ? node : find(node.props.children, predicate);
  }
  const { outputText } = ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022,
  } });
  const run = () => {};
  const imports = {
    'react/jsx-runtime': { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }) },
    'framer-motion': { motion: { tr: 'tr' } },
    react: { useState: (v) => {
      const i = cursor++;
      if (!(i in values)) values[i] = v;
      return [values[i], (next) => { values[i] = next; }];
    }, useEffect: (effect) => { effects.push(effect); } },
    '../api': { halo: { call: () => new Promise((resolve) => { replies.push(resolve); }) } },
    '../components/ui': {}, '../components/RouteDetails': {},
    '../store': { useHalo: () => ({ state, run, history: {} }) },
    '../util': { formatBytes: (n) => String(n), cleanName: (s) => s },
  };
  const mod = { exports: {} };
  new Function('require', 'exports', 'setInterval', 'clearInterval', outputText)(
    (name) => imports[name], mod.exports, () => 0, () => {});
  const render = () => {
    effects = []; cursor = 0;
    const tree = mod.exports.Connections();
    return (predicate) => find(tree, predicate);
  };
  render();
  const stop = effects[0]();
  return { state, render, stop, deliver: async () => {
    replies[0]({ connections: [row], downloadTotal: 99, uploadTotal: 13 });
    await new Promise((resolve) => setImmediate(resolve));
  } };
}

test('Connections no longer displays previous session totals after disconnect', async () => {
  const f = fixture();
  await f.deliver();
  f.stop();
  f.state.connected = false;
  f.state.connectedAt = 0;
  const totals = f.render()((el) => el.props.className === 'muted mono');
  assert.deepEqual(totals.props.children.filter((v) => v === '99' || v === '13'), []);
});

test('Connections search finds resolved process names even without original process metadata', async () => {
  const f = fixture();
  await f.deliver();
  const input = f.render()((el) => el.type === 'input');
  input.props.onChange({ target: { value: 'RESOLVED.EXE' } });
  assert.ok(f.render()((el) => el.type === 'tr' && el.props.initial));
});

test('Connections search finds the destination IP even when a hostname is also present', async () => {
  const f = fixture();
  await f.deliver();
  const input = f.render()((el) => el.type === 'input');
  input.props.onChange({ target: { value: '192.0.2.1' } });
  assert.ok(f.render()((el) => el.type === 'tr' && el.props.initial));
});

test('connection search scans past nonmatches and stops at the 200th result', () => {
  const { outputText } = ts.transpileModule(source + '\nexport { visibleConnections };', {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 },
  });
  const api = {};
  new Function('require', 'exports', outputText)(() => ({}), api);
  let reads = 0;
  const rows = Array.from({ length: 10000 }, (_, id) => ({
    id, metadata: { get host() { reads++; return id < 350 ? 'other' : 'MATCH'; } },
  }));
  assert.deepEqual(api.visibleConnections(rows, ''), rows.slice(0, 200));
  assert.equal(reads, 0);
  assert.deepEqual(api.visibleConnections(rows, 'match'), rows.slice(350, 550));
  assert.equal(reads, 550);
});

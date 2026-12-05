const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const source = fs.readFileSync(path.join(__dirname, '../src/screens/Settings.tsx'), 'utf8');
function compile(extra, context) {
  const { outputText } = ts.transpileModule(source + extra, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX,
  } });
  let i = 0;
  const values = [], effects = [];
  const jsx = (type, props) => ({ type, props });
  const imports = {
    'react/jsx-runtime': { jsx, jsxs: jsx },
    react: {
      useState(initial) {
        const slot = i++;
        if (!(slot in values)) values[slot] = initial;
        return [values[slot], (value) => { values[slot] = typeof value === 'function' ? value(values[slot]) : value; }];
      },
      useEffect: (f) => effects.push(f), useRef: (v) => ({ current: v }),
    },
    '../components/ui': {}, '../geo-diagnostics': {}, '../api': { halo: context.halo },
    '../store': { useHalo: () => context },
  };
  const mod = { exports: {} };
  new Function('require', 'exports', outputText)((id) => imports[id], mod.exports);
  function find(node, predicate) {
    if (Array.isArray(node)) return node.map((child) => find(child, predicate)).find(Boolean);
    if (!node?.props) return;
    return predicate(node) ? node : find(node.props.children, predicate);
  }
  return { render(name) {
    i = 0; effects.length = 0;
    const tree = mod.exports[name]();
    return { effects, get: (predicate) => find(tree, predicate), tree };
  } };
}

function settings() {
  const calls = [], messages = [];
  const rendered = compile('', {
    state: { settings: { mixedPort: 7890, doh: 'https://old.example/dns-query' } },
    run: (...args) => calls.push(args), toast: (text) => messages.push(text),
  });
  return { calls, messages, port: () => rendered.render('Settings').get((n) => n.type === 'input' && n.props.style.width === 90).props,
    doh: () => rendered.render('Settings').get((n) => n.type === 'input' && n.props.style.width === 230).props };
}

test('invalid mixed port is explained rather than silently reverting', () => {
  const f = settings();
  f.port().onChange({ target: { value: '99999' } });
  f.port().onBlur();
  assert.equal(f.calls.length, 0);
  assert.match(f.messages[0] || '', /1024.*65535/);
});

test('a pasted valid DoH address with surrounding spaces is actually saved', () => {
  const f = settings();
  const value = 'https://resolver.example/dns-query';
  f.doh().onChange({ target: { value: '  ' + value + '  ' } });
  f.doh().onBlur();
  assert.deepEqual(f.calls, [['settings:set', { doh: value }]]);
});

test('live log entries arriving during initial load are not overwritten by the snapshot', async () => {
  let send, resolve;
  const f = compile('\nexport { CoreLogs };', { halo: {
    call: () => new Promise((done) => { resolve = done; }),
    onLog(fn) { send = fn; return () => {}; },
  } });
  f.render('CoreLogs').get((n) => n.type === 'button').props.onClick();
  f.render('CoreLogs').effects[0]();
  send({ t: 2, line: 'second' });
  resolve([{ t: 1, line: 'first' }]);
  await new Promise((done) => setImmediate(done));
  const view = f.render('CoreLogs');
  assert.ok(view.get((n) => n.props.children === 'first'));
  assert.ok(view.get((n) => n.props.children === 'second'));
});

test('a rejected log snapshot gives a message and still renders live diagnostics', async () => {
  let send;
  const f = compile('\nexport { CoreLogs };', { halo: {
    call: async () => { throw new Error('history unavailable'); },
    onLog(fn) { send = fn; return () => {}; },
  } });
  f.render('CoreLogs').get((n) => n.type === 'button').props.onClick();
  f.render('CoreLogs').effects[0]();
  await new Promise((done) => setImmediate(done));
  send({ t: 2, line: 'still live' });
  const view = f.render('CoreLogs');
  assert.ok(view.get((n) => n.props.children === 'still live'));
  assert.ok(view.get((n) => typeof n.props.children === 'string' && n.props.children.startsWith('Не удалось загрузить предыдущие записи')));
});

test('overlap between fetched history and live events does not duplicate a log line', async () => {
  let send, resolve;
  const f = compile('\nexport { CoreLogs };', { halo: {
    call: () => new Promise((done) => { resolve = done; }),
    onLog(fn) { send = fn; return () => {}; },
  } });
  f.render('CoreLogs').get((n) => n.type === 'button').props.onClick();
  f.render('CoreLogs').effects[0]();
  const shared = { t: 2, line: 'included twice' };
  send(shared); send({ t: 3, line: 'newest' });
  resolve([{ t: 1, line: 'first' }, shared]);
  await new Promise((done) => setImmediate(done));
  const view = f.render('CoreLogs');
  const logs = view.get((n) => n.props.className === 'card logs');
  assert.deepEqual(logs.props.children[1].map((node) => node.props.children), ['first', 'included twice', 'newest']);
});

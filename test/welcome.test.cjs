const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

function setup(clipboard, options = {}) {
  const calls = [];
  const state = { platform: options.platform || 'win32', profiles: [], settings: {}, service: {} };
  state.update = options.update ?? { current: '2.1.6', status: 'available', latest: '2.1.7', canInstall: true };
  const hooks = [];
  let cursor = 0;
  const react = {
    useEffect(fn) { fn(); },
    useRef(current) { return hooks[cursor++] ||= { current }; },
    useState(initial) {
      const index = cursor++;
      if (!(index in hooks)) hooks[index] = initial;
      return [hooks[index], (next) => { hooks[index] = next; }];
    },
  };
  const halo = { async call(channel, ...args) {
    calls.push([channel, ...args]);
    if (channel === 'clipboard:read') return clipboard;
    if (channel === 'profile:add') {
      if (options.fail) throw new Error('Rejected');
      state.profiles.push({ url: args[0] });
      return 'new-id';
    }
    if (channel === 'service:enable-tun' && options.cancel) throw new Error('Отменено');
  } };
  const jsx = (type, props) => ({ type, props });
  const mocks = { react, 'react/jsx-runtime': { jsx, jsxs: jsx }, '../api': { halo },
    '../store': { useHalo: () => ({ state }) }, '../components/ui': {}, './Settings': { updateHint: () => '' } };
  const source = fs.readFileSync(path.join(__dirname, '../src/screens/Welcome.tsx'), 'utf8');
  const { outputText } = ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022,
  } });
  const api = {};
  new Function('require', 'exports', outputText)((name) => mocks[name], api);
  function elements(type) {
    cursor = 0;
    const result = [];
    function visit(node) {
      if (Array.isArray(node)) return node.forEach(visit);
      if (!node?.props) return;
      if (node.type === type) result.push(node.props);
      visit(node.props.children);
    }
    visit(api.Welcome({ onClose: () => calls.push(['close']) }));
    return result;
  }
  return { calls, elements, primary: () => elements('button').find((b) => b.className.includes('btn-accent')) };
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

test('welcome reads only on click, suppresses duplicate imports and waits for explicit TUN consent', async () => {
  const f = setup(' https://example.test/sub ');
  const action = f.primary();
  assert.deepEqual(f.calls, []);
  action.onClick();
  action.onClick();
  await tick();
  assert.deepEqual(f.calls, [['clipboard:read'], ['profile:add', 'https://example.test/sub']]);
  assert.equal(f.primary().children, 'Включить службу и TUN');
  f.primary().onClick();
  await tick();
  assert.deepEqual(f.calls.at(-1), ['service:enable-tun']);
  assert.equal(f.primary().children, 'Готово');
});

test('missing, unsupported or multiple clipboard links lead to manual input without fetching', async () => {
  for (const clip of ['', 'private text', 'file:///path', 'https://a.test https://b.test']) {
    const f = setup(clip);
    f.primary().onClick();
    await tick();
    assert.deepEqual(f.calls, [['clipboard:read']]);
    f.elements('input')[0].onChange({ target: { value: 'https://example.test/sub' } });
    f.elements('form')[0].onSubmit({ preventDefault() {} });
    await tick();
    assert.equal(f.primary().children, 'Включить службу и TUN');
  }
});

test('failed imports can be corrected and a cancelled TUN installation can be skipped', async () => {
  const f = setup('https://example.test/sub', { fail: true });
  f.primary().onClick();
  await tick();
  assert.equal(f.elements('input').length, 1);
  const g = setup('https://example.test/sub', { cancel: true });
  g.primary().onClick();
  await tick();
  g.primary().onClick();
  await tick();
  assert.equal(g.primary().children, 'Включить службу и TUN');
  g.elements('button').find((b) => b.children === 'Пропустить').onClick();
  assert.equal(g.primary().children, 'Готово');
});

test('Linux enables TUN through settings without Windows service calls', async () => {
  const f = setup('https://example.test/sub', { platform: 'linux' });
  f.primary().onClick();
  await tick();
  f.primary().onClick();
  await tick();
  assert.deepEqual(f.calls.at(-1), ['settings:set', { tun: true }]);
});

test('no update step for missing, current, checking or failed metadata', async () => {
  for (const update of [
    { status: 'idle' }, { status: 'checking' }, { status: 'error' },
    { status: 'latest', current: '2.1.7', latest: '2.1.6' },
    { status: 'latest', current: '2.1.7', latest: '2.1.7' },
  ]) {
    const f = setup('https://example.test/sub', { update });
    assert.equal(f.elements('li').length, 2);
    f.primary().onClick();
    await tick();
    f.elements('button').find((b) => b.children === 'Пропустить').onClick();
    assert.equal(f.elements('button').length, 0);
    assert.deepEqual(f.calls.at(-1), ['close']);
  }
});

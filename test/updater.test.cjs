const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Updater, compareVersions, repoFromPackage, parseSha256, releaseInfo } = require('../electron/updater.cjs');
const validate = require('../electron/validate.cjs');
const { Store } = require('../electron/store.cjs');

test('сравнение версий', () => {
  assert.ok(compareVersions('v1.6.0', '1.5.9') > 0);
  assert.ok(compareVersions('1.10.0', '1.9.0') > 0);
  assert.equal(compareVersions('1.6.0', 'v1.6.0'), 0);
  assert.ok(compareVersions('1.5.0', '1.6.0') < 0);
  assert.equal(compareVersions('latest', '1.0.0'), null);
});

test('репозиторий и контрольная сумма', () => {
  assert.equal(repoFromPackage({ repository: 'github:owner/repo' }), 'owner/repo');
  assert.equal(repoFromPackage({ repository: { url: 'git+https://github.com/owner/my-repo.git' } }), 'owner/my-repo');
  assert.equal(repoFromPackage({}), null);
  const hex = 'a'.repeat(64);
  assert.equal(parseSha256(`${hex.toUpperCase()}  Halo-Setup-1.0.0.exe\n`), hex);
  assert.equal(parseSha256('nope'), null);
});

test('релиз: черновики и предварительные версии пропускаются', () => {
  const assets = [
    { name: 'Halo-Setup-1.7.0.exe', browser_download_url: 'https://x/exe', size: 10 },
    { name: 'Halo-Setup-1.7.0.exe.sha256', browser_download_url: 'https://x/sum' },
  ];
  const info = releaseInfo({ tag_name: 'v1.7.0', assets, body: 'notes', html_url: 'https://x' });
  assert.equal(info.version, '1.7.0');
  assert.equal(info.installer.url, 'https://x/exe');
  assert.equal(info.checksumUrl, 'https://x/sum');
  assert.equal(releaseInfo({ tag_name: 'v1.7.0', draft: true, assets }), null);
  const offlineAssets = [
    ...assets,
    { name: 'Halo-Setup-1.7.0-Offline.exe', browser_download_url: 'https://x/offline', size: 99 },
    { name: 'Halo-Setup-1.7.0-Offline.exe.sha256', browser_download_url: 'https://x/offline-sum' },
  ];
  assert.equal(releaseInfo({ tag_name: 'v1.7.0', assets: offlineAssets }).installer.url, 'https://x/exe');
  const offline = releaseInfo({ tag_name: 'v1.7.0', assets: offlineAssets }, { offline: true });
  assert.equal(offline.installer.url, 'https://x/offline');
  assert.equal(offline.checksumUrl, 'https://x/offline-sum');
  assert.equal(releaseInfo({ tag_name: 'v1.7.0', prerelease: true, assets }), null);
});

function fakeFetch(routes) {
  return async () => async (url) => {
    const route = routes[url];
    if (!route) return new Response('not found', { status: 404 });
    return new Response(route.body, { status: route.status || 200, headers: route.headers });
  };
}

test('проверка, загрузка со сверкой SHA-256 и отказ при неверной сумме', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'halo-update-'));
  const payload = Buffer.from('installer-bytes');
  const sum = crypto.createHash('sha256').update(payload).digest('hex');
  const release = {
    tag_name: 'v2.0.0',
    html_url: 'https://github.com/o/r/releases/tag/v2.0.0',
    assets: [
      { name: 'Halo-Setup-2.0.0.exe', browser_download_url: 'https://dl/exe', size: payload.length },
      { name: 'Halo-Setup-2.0.0.exe.sha256', browser_download_url: 'https://dl/sum' },
    ],
  };
  const routes = {
    'https://api.github.com/repos/o/r/releases/latest': { body: JSON.stringify(release) },
    'https://dl/exe': { body: payload, headers: { 'content-length': String(payload.length) } },
    'https://dl/sum': { body: `${sum}  Halo-Setup-2.0.0.exe` },
  };
  const updater = new Updater({ currentVersion: '1.6.0', repo: 'o/r', downloadDir: dir, getFetch: fakeFetch(routes), canInstall: true });
  const state = await updater.check();
  assert.equal(state.status, 'available');
  assert.equal(state.latest, '2.0.0');
  await updater.download();
  assert.equal(updater.state.status, 'ready');
  assert.deepEqual(fs.readFileSync(path.join(dir, 'Halo-Setup-2.0.0.exe')), payload);

  const simultaneous = new Updater({ currentVersion: '1.6.0', repo: 'o/r', downloadDir: dir, getFetch: fakeFetch(routes), canInstall: true });
  const checking = simultaneous.check();
  const downloading = simultaneous.download();
  assert.equal((await checking).status, 'available');
  assert.equal((await downloading).status, 'ready');

  const broken = new Updater({
    currentVersion: '1.6.0', repo: 'o/r', downloadDir: fs.mkdtempSync(path.join(os.tmpdir(), 'halo-update-')), canInstall: true,
    getFetch: fakeFetch({ ...routes, 'https://dl/sum': { body: `${'0'.repeat(64)}  Halo-Setup-2.0.0.exe` } }),
  });
  await broken.check();
  await assert.rejects(broken.download(), /контрольная сумма не совпала/);
  assert.equal(broken.state.status, 'error');
  assert.deepEqual(fs.readdirSync(broken.downloadDir), []);

  const blocked = new Updater({ currentVersion: '1.6.0', repo: 'o/r',
    downloadDir: broken.downloadDir, getFetch: fakeFetch(routes), canInstall: true });
  fs.mkdirSync(path.join(blocked.downloadDir, 'Halo-Setup-2.0.0.exe.part'));
  await blocked.check();
  await assert.rejects(blocked.download(), /Не удалось скачать обновление.*(?:EISDIR|EPERM|EACCES)/);
  assert.equal(blocked.state.status, 'error');

  await assert.rejects(updater.launchInstaller(), /spawn/);

  // The file changed after both instances verified it, including the cached-download path.
  fs.writeFileSync(updater.file, 'changed installer bytes');
  for (const instance of [updater, simultaneous]) {
    await assert.rejects(instance.launchInstaller(), /Установщик изменился/);
    assert.equal(instance.state.status, 'error');
  }
  await updater.download();
  assert.equal(updater.state.status, 'ready');
  assert.deepEqual(fs.readFileSync(updater.file), payload);
});

test('та же версия — обновлений нет; без установщика — только страница релиза', async () => {
  const routes = { 'https://api.github.com/repos/o/r/releases/latest': { body: JSON.stringify({ tag_name: 'v1.6.0', assets: [] }) } };
  const updater = new Updater({ currentVersion: '1.6.0', repo: 'o/r', downloadDir: os.tmpdir(), getFetch: fakeFetch(routes), canInstall: false });
  assert.equal((await updater.check()).status, 'latest');
  const newer = new Updater({
    currentVersion: '1.0.0', repo: 'o/r', downloadDir: os.tmpdir(), canInstall: false,
    getFetch: fakeFetch({ 'https://api.github.com/repos/o/r/releases/latest': { body: JSON.stringify({ tag_name: 'v1.6.0', assets: [] }) } }),
  });
  assert.equal((await newer.check()).status, 'available');
  await assert.rejects(newer.download(), /только в установленной версии/);
});

test('проверка ссылок и доменов', () => {
  assert.equal(validate.subscriptionUrl(' https://sub.example.com/x?token=1 '), 'https://sub.example.com/x?token=1');
  assert.equal(validate.subscriptionUrl('file:///C:/Windows/win.ini'), null);
  assert.equal(validate.subscriptionUrl('javascript:alert(1)'), null);
  assert.equal(validate.externalUrl('https://t.me/support'), 'https://t.me/support');
  assert.equal(validate.externalUrl('tg://resolve?domain=x'), 'tg://resolve?domain=x');
  assert.equal(validate.externalUrl('file:///C:/evil.exe'), null);
  assert.equal(validate.externalUrl('ms-msdt:/id'), null);
  assert.equal(validate.siteDomain('*.Example.org'), 'example.org');
  assert.equal(validate.siteDomain('президент.рф'), 'xn--d1abbgf6aiiy.xn--p1ai');
  assert.equal(validate.siteDomain('ПРЕЗИДЕНТ.РФ.'), 'xn--d1abbgf6aiiy.xn--p1ai');
  assert.equal(validate.siteDomain('example.org/path'), null);
  assert.equal(validate.siteDomain('example.org:443'), null);
  assert.equal(validate.siteDomain('a.com,REJECT'), null);
  assert.equal(validate.siteDomain('localhost'), null);
  assert.deepEqual(
    validate.userSites([{ domain: 'a.com', action: 'vpn' }, { domain: 'bad,x', action: 'vpn' }, { domain: 'A.com', action: 'direct' }]),
    [{ domain: 'a.com', action: 'direct' }],
  );
});

test('повреждённый файл настроек сохраняется копией', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'halo-store-'));
  fs.writeFileSync(path.join(dir, 'halo-state.json'), '{"profiles": [');
  const store = new Store(dir);
  assert.ok(store.recovered && fs.existsSync(store.recovered));
  assert.equal(fs.readFileSync(store.recovered, 'utf8'), '{"profiles": [');
  assert.deepEqual(store.data.profiles, []);

  fs.writeFileSync(path.join(dir, 'halo-state.json'), JSON.stringify({ profiles: null, appRules: {}, settings: { mode: 'global' } }));
  const repaired = new Store(dir);
  assert.equal(repaired.recovered, null);
  assert.deepEqual(repaired.data.profiles, []);
  assert.deepEqual(repaired.data.appRules, []);
  assert.equal(repaired.data.settings.mode, 'global');
  assert.equal(repaired.data.settings.autoUpdateApp, true);

  fs.writeFileSync(path.join(dir, 'halo-state.json'), JSON.stringify({
    activeProfileId: 'missing',
    profiles: [null, { id: 'broken', proxies: null }, { id: 'good', proxies: [null, { name: 'server' }] }],
    appRules: [null, { process: 'app.exe', action: 'vpn' }],
    settings: { mode: 'global' },
  }));
  const partial = new Store(dir);
  assert.equal(partial.recovered, null);
  assert.equal(partial.activeProfile.id, 'good');
  assert.deepEqual(partial.activeProfile.proxies, [{ name: 'server' }]);
  assert.deepEqual(partial.data.appRules, [{ process: 'app.exe', action: 'vpn' }]);
  assert.equal(partial.data.settings.mode, 'global');
});

test('загруженные правила нормализуют кириллицу и удаляют дубли DNS-имён', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'halo-store-idn-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'halo-state.json'), JSON.stringify({ userSites: [
    { domain: 'пример.рф', action: 'vpn' },
    { domain: 'xn--e1afmkfd.xn--p1ai', action: 'direct' },
    { domain: 'bad.example/path', action: 'vpn' },
    { domain: 'блок.рф', action: 'block' },
  ] }));
  const store = new Store(dir);
  assert.deepEqual(store.data.userSites, [
    { domain: 'xn--e1afmkfd.xn--p1ai', action: 'direct' },
    { domain: validate.siteDomain('блок.рф'), action: 'block' },
  ]);
  assert.equal(store.recovered, null);
});

test('Windows updater offers the release page for missing or mismatched edition assets', async () => {
  const sum = { name: 'Halo-Setup-2.1.0.exe.sha256', browser_download_url: 'https://dl/checksum' };
  const exe = { name: 'Halo-Setup-2.1.0.exe', browser_download_url: 'https://dl/installer' };
  const runs = [
    { assets: [exe, sum], offline: true, expected: false },
    { assets: [exe], offline: false, expected: false },
    { assets: [{ ...exe, browser_download_url: '' }, sum], offline: false, expected: false },
    { assets: [exe, sum], offline: false, expected: true },
  ];
  const page = 'https://github.com/o/r/releases/tag/v2.1.0';
  for (const { assets, offline, expected } of runs) {
    const updater = new Updater({
      currentVersion: '2.0.1', repo: 'o/r', downloadDir: os.tmpdir(), canInstall: true, offline,
      getFetch: fakeFetch({ 'https://api.github.com/repos/o/r/releases/latest': {
        body: JSON.stringify({ tag_name: 'v2.1.0', html_url: page, assets }),
      } }),
    });
    const state = await updater.check();
    assert.equal(state.status, 'available');
    assert.equal(state.page, page);
    assert.equal(state.canInstall, expected, JSON.stringify({ assets, offline }));
    if (!expected) await assert.rejects(updater.download(), /В релизе нет установщика или контрольной суммы/);
  }
});

test('Store repairs invalid saved settings field by field without discarding subscriptions', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'halo-store-settings-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const defaults = new Store(dir).data.settings;
  const profile = { id: 'valid', url: 'https://example.test/', name: 'Profile', proxies: [] };
  fs.writeFileSync(path.join(dir, 'halo-state.json'), JSON.stringify({
    profiles: [profile], activeProfileId: profile.id,
    settings: {
      mode: 'global', mixedPort: 80000, doh: ['https://invalid.example/'], autoConnect: 'false',
      updateSubsHours: 42, categories: { rkn: false, youtube: 'false', bogus: true },
    },
  }));
  const repaired = new Store(dir);
  assert.deepEqual(repaired.data.profiles, [profile]);
  assert.deepEqual(repaired.data.settings, {
    ...defaults, mode: 'global', updateSubsHours: 42, categories: { ...defaults.categories, rkn: false },
  });
  assert.equal(repaired.recovered, null);
  repaired.save();
  assert.deepEqual(new Store(dir).data.settings, repaired.data.settings);
});

// Offline-установщик Windows: то же приложение, но со списками блокировок внутри (resources/geo),
// чтобы Halo устанавливался на компьютере без интернета. Обычный установщик базы не содержит
// и скачивает их при первом подключении.
const { build } = require('./package.json');

module.exports = {
  ...build,
  win: {
    ...build.win,
    extraResources: [...build.win.extraResources, { from: 'resources/geo', to: 'geo' }],
  },
  nsis: { ...build.nsis, artifactName: 'Halo-Setup-${version}-Offline.exe', shortcutName: 'Halo VPN' },
};

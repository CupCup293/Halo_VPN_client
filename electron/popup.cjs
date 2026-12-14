const path = require('node:path');
const { BrowserWindow, screen } = require('electron');

// Each popup has its own sandbox and response channel. Closing the window,
// crashing or pressing Escape must never approve an action.
function showPopup(parent, data) {
  const toast = data.toast === true;
  const owner = !toast && parent && !parent.isDestroyed() && parent.isVisible() && !parent.isMinimized() ? parent : null;
  const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
  const width = Math.min(area.width, toast ? 424 : 512);
  const height = Math.min(area.height, toast ? 150 : 390);
  const popup = new BrowserWindow({
    title: 'Halo VPN', width, height, show: false, frame: false, transparent: true,
    resizable: false, maximizable: false, minimizable: false, fullscreenable: false,
    ...(owner ? { parent: owner, modal: true } : {}),
    ...(toast ? { alwaysOnTop: true, skipTaskbar: true, focusable: false,
      x: area.x + area.width - width - 12, y: area.y + area.height - height - 12 } : {}),
    webPreferences: { preload: path.join(__dirname, 'popup-preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  const contents = popup.webContents;
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  contents.on('will-navigate', (event) => event.preventDefault());
  return new Promise((resolve, reject) => {
    let accepted = false;
    let timer = setTimeout(() => { reject(new Error('Halo popup timed out')); close(); }, 15000);
    contents.once('preload-error', (_event, _path, error) => { reject(error); close(); });
    function close() { if (!popup.isDestroyed()) popup.destroy(); }
    popup.once('closed', () => { clearTimeout(timer); resolve(accepted); });
    contents.once('render-process-gone', close);
    contents.ipc.once('popup:answer', (_event, yes) => {
      accepted = yes === true;
      close();
    });
    contents.ipc.once('popup:ready', (_event, size) => {
      if (popup.isDestroyed()) return;
      clearTimeout(timer);
      const h = Math.min(height, Math.max(toast ? 90 : 172, Math.ceil(Number(size) || height)));
      if (toast) {
        popup.setBounds({ x: area.x + area.width - width - 12, y: area.y + area.height - h - 12, width, height: h });
        popup.showInactive();
        timer = setTimeout(close, 7500);
      } else {
        const rect = owner && !owner.isDestroyed() ? owner.getBounds() : area;
        popup.setBounds({ x: Math.round(rect.x + (rect.width - width) / 2),
          y: Math.round(rect.y + (rect.height - h) / 2), width, height: h });
        popup.show();
      }
    });
    popup.loadFile(path.join(__dirname, 'popup.html')).then(() => {
      if (!popup.isDestroyed()) contents.send('popup:show', data);
    }).catch((error) => { reject(error); close(); });
  });
}

let dialogs = Promise.resolve();
function ask(parent, data) {
  const result = dialogs.then(() => showPopup(parent, data));
  dialogs = result.catch(() => false);
  return result;
}

const queue = [];
let showing = false;
async function desktopNotice(data, open) {
  if (queue.some((entry) => entry.message === data.message)) return;
  if (queue.length >= 4) queue.shift();
  queue.push(data);
  if (showing) return;
  showing = true;
  try {
    while (queue.length) {
      const current = queue.shift();
      if (await showPopup(null, { ...current, toast: true })) open();
    }
  } finally { showing = false; }
}

module.exports = { ask, desktopNotice };

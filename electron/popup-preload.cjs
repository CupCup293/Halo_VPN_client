const { ipcRenderer } = require('electron');

ipcRenderer.once('popup:show', (_event, data) => {
  const el = (id) => document.getElementById(id);
  const answer = (value) => ipcRenderer.send('popup:answer', value);
  const toast = data.toast === true;
  document.body.className = (toast ? 'notice ' : '') + data.kind;
  el('brand').textContent = data.title || 'Halo VPN';
  el('message').textContent = data.message;
  el('detail').textContent = data.detail || '';
  el('accept').textContent = data.accept || 'Понятно';
  el('cancel').textContent = data.cancel || '';
  el('cancel').hidden = !data.cancel;
  el('accept').onclick = () => answer(true);
  el('cancel').onclick = () => answer(false);
  el('dismiss').onclick = () => answer(false);
  if (toast) {
    el('card').onclick = (event) => { if (!event.target.closest('button')) answer(true); };
  } else {
    (data.cancel ? el('cancel') : el('accept')).focus();
  }
  window.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') answer(false);
  });
  ipcRenderer.send('popup:ready', el('card').getBoundingClientRect().height + 20);
});

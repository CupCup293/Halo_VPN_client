// Запуск ядра mihomo и работа с его REST API (external-controller).
// Если установлена служба Halo Service, ядро запускает она (с правами SYSTEM, нужно для TUN), иначе — дочерний процесс.
const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { StringDecoder } = require('node:string_decoder');
const { stopLocalChild } = require('./core-stop.cjs');

class Core extends EventEmitter {
  constructor({ binPath, workDir, service = null }) {
    super();
    this.binPath = binPath;
    this.service = service;
    this.workDir = workDir;
    this.geoDir = workDir;
    this.controller = { port: 9097, secret: crypto.randomBytes(12).toString('hex') };
    this.proc = null;
    this.procClosed = null;
    this.stoppingProc = null;
    this.remote = null; // { since, timer, failure } — ядро запущено службой
    this.logs = [];
    this.trafficAbort = null;
  }

  get running() {
    return !!this.proc || !!this.remote;
  }

  get configPath() {
    return path.join(this.geoDir, 'config.yaml');
  }

  /** Ядро запущено службой (с правами SYSTEM). */
  get viaService() {
    return !!this.remote;
  }

  writeConfig(yamlText) {
    fs.mkdirSync(this.geoDir, { recursive: true });
    fs.writeFileSync(this.configPath, yamlText, 'utf8');
  }

  log(line) {
    const entry = { t: Date.now(), line: String(line).trim() };
    if (!entry.line) return;
    this.logs.push(entry);
    if (this.logs.length > 500) this.logs.shift();
    this.emit('log', entry);
  }

  /** Строки вывода ядра; запоминает последнюю ошибку, чтобы показать причину остановки. */
  onOutput(text, holder) {
    String(text)
      .split(/\r?\n/)
      .forEach((l) => {
        this.log(l);
        if (/level=(fatal|error)/.test(l)) holder.failure = l.replace(/.*msg="?/, '').replace(/"$/, '');
      });
  }

  captureOutput(stream, holder) {
    const decoder = new StringDecoder('utf8');
    const limit = 64 * 1024;
    let pending = '';
    let truncated = false;
    const consume = (text) => {
      const parts = text.split('\n');
      for (let i = 0; i < parts.length; i++) {
        const part = parts[i];
        if (!truncated) {
          const left = limit - pending.length;
          pending += part.slice(0, left);
          truncated = part.length > left;
        }
        if (i < parts.length - 1) {
          this.onOutput(pending + (truncated ? '…' : ''), holder);
          pending = '';
          truncated = false;
        }
      }
    };
    stream.on('data', (chunk) => consume(decoder.write(chunk)));
    return () => {
      consume(decoder.end());
      if (pending) this.onOutput(pending + (truncated ? '…' : ''), holder);
      pending = '';
    };
  }

  async start() {
    if (this.running) return;
    if (this.service && (await this.service.ready())) return this.startViaService();
    if (!fs.existsSync(this.binPath)) throw new Error(`Не найдено ядро: ${this.binPath}`);
    const proc = spawn(this.binPath, ['-d', this.geoDir, '-f', this.configPath], { windowsHide: true });
    this.proc = proc;
    const out = { failure: '' };
    const flushOutput = [this.captureOutput(proc.stdout, out), this.captureOutput(proc.stderr, out)];
    proc.on('error', (error) => { out.failure = error.message; });
    this.procClosed = new Promise((resolve) => {
      proc.once('close', (code) => {
        flushOutput.forEach((flush) => flush());
        resolve();
        if (this.proc !== proc) return;
        this.proc = null;
        this.procClosed = null;
        this.stopTraffic();
        if (this.stoppingProc !== proc) this.emit('exit', { code, reason: out.failure });
      });
    });
    await this.waitApi(out);
  }

  async startViaService() {
    // since — чтобы служба не возвращала журнал прошлых запусков; новые строки придут в status.
    // Служба запускает ядро в своей защищённой папке: передаём текст конфига, а гео-базы она копирует из workDir.
    const st = await this.service.request('start', {
      config: fs.readFileSync(this.configPath, 'utf8'),
      geoDir: this.geoDir,
      geoStrict: this.geoDir !== this.workDir,
      ownerPid: process.pid,
      since: Number.MAX_SAFE_INTEGER,
    }, 15000);
    const remote = { since: st.seq, failure: '', timer: null, configPath: st.configPath, pollEpoch: 0, stopPromise: null };
    this.remote = remote;
    this.scheduleRemotePoll(remote, 250);
    await this.waitApi(remote);
  }

  scheduleRemotePoll(remote, delay) {
    const epoch = remote.pollEpoch;
    clearTimeout(remote.timer);
    remote.timer = setTimeout(() => this.pollRemote(remote, epoch), delay);
    remote.timer.unref();
  }

  async remoteCoreAlive() {
    try {
      return Boolean((await this.api('GET', '/version', undefined, AbortSignal.timeout(1000)))?.version);
    } catch {
      return false;
    }
  }

  async pollRemote(remote, epoch) {
    const current = () => this.remote === remote && remote.pollEpoch === epoch && !remote.stopPromise;
    if (!current()) return;
    let status;
    try {
      status = await this.service.request('status', { since: remote.since });
    } catch { /* check whether the core still answers independently */ }
    if (!current()) return;
    if (status) {
      remote.since = status.seq;
      this.onOutput((status.logs || []).join('\n'), remote);
    }
    if (!status?.running) {
      const alive = await this.remoteCoreAlive();
      if (!current()) return;
      if (!alive) {
        this.remote = null;
        this.stopTraffic();
        this.emit('exit', { code: status?.exitCode ?? null, reason: remote.failure || (status ? '' : 'служба Halo и ядро не отвечают') });
        return;
      }
    }
    this.scheduleRemotePoll(remote, 1000);
  }

  stopRemote(remote) {
    if (remote.stopPromise) return remote.stopPromise;
    clearTimeout(remote.timer);
    remote.pollEpoch++;
    const stop = (async () => {
      try {
        // The service can take up to five seconds to stop and acknowledge.
        const status = await this.service.request('stop', {}, 6500);
        if (status?.running !== false || await this.remoteCoreAlive()) throw new Error('служба не подтвердила остановку');
        if (this.remote === remote) this.remote = null;
      } catch (error) {
        if (this.remote === remote) this.scheduleRemotePoll(remote, 250);
        throw new Error(`Не удалось остановить ядро через службу Halo: ${error.message}`, { cause: error });
      } finally {
        remote.stopPromise = null;
      }
    })();
    remote.stopPromise = stop;
    return stop;
  }

  // Ждём, пока поднимется API.
  async waitApi(out) {
    const deadline = AbortSignal.timeout(15000);
    while (!deadline.aborted) {
      if (!this.running) throw new Error(out.failure || 'Ядро завершилось при запуске');
      try {
        const response = await this.api('GET', '/version', undefined, deadline);
        if (this.running && response?.version) {
          this.startTraffic();
          return;
        }
      } catch {
        /* API ещё не готов */
      }
      if (!deadline.aborted) await new Promise((r) => setTimeout(r, 250));
    }
    await this.stop();
    throw new Error(out.failure || 'Ядро не ответило за 15 секунд');
  }

  async stop() {
    this.stopTraffic();
    if (this.proc) {
      const proc = this.proc;
      const closed = this.procClosed;
      this.stoppingProc = proc;
      try {
        await stopLocalChild(proc, closed);
      } finally {
        if (this.stoppingProc === proc) this.stoppingProc = null;
      }
    }
    if (this.remote) await this.stopRemote(this.remote);
  }

  async reload() {
    if (!this.running) return;
    if (this.remote) {
      // Ядро службы читает конфиг только из своей папки: сначала служба записывает туда новый текст.
      const st = await this.service.request('config', { config: fs.readFileSync(this.configPath, 'utf8') }, 15000);
      await this.api('PUT', '/configs?force=true', { path: st.configPath || this.remote.configPath });
      return;
    }
    await this.api('PUT', '/configs?force=true', { path: this.configPath });
  }

  async api(method, p, body, signal = AbortSignal.timeout(20000)) {
    const res = await fetch(`http://127.0.0.1:${this.controller.port}${p}`, {
      method,
      headers: { Authorization: `Bearer ${this.controller.secret}`, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
      signal,
    });
    if (res.status === 204) return null;
    const text = await res.text();
    if (!res.ok) {
      let message = text;
      try {
        message = JSON.parse(text).message || text;
      } catch {
        /* не JSON */
      }
      throw new Error(message || `API ${res.status}`);
    }
    return text ? JSON.parse(text) : null;
  }

  async startTraffic() {
    this.stopTraffic();
    const ctrl = new AbortController();
    this.trafficAbort = ctrl;
    let reader;
    const current = () => this.trafficAbort === ctrl && !ctrl.signal.aborted;
    const cancelReader = () => { void reader?.cancel().catch(() => {}); };
    ctrl.signal.addEventListener('abort', cancelReader, { once: true });
    try {
      const res = await fetch(`http://127.0.0.1:${this.controller.port}/traffic`, {
        headers: { Authorization: `Bearer ${this.controller.secret}` },
        signal: ctrl.signal,
      });
      if (!current() || !res.ok || !res.body) {
        void res.body?.cancel().catch(() => {});
        if (!current()) return;
        throw new Error(`Поток трафика недоступен (HTTP ${res.status})`);
      }
      reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = '';
      while (current()) {
        const { value, done } = await reader.read();
        if (done || !current()) break;
        buf += dec.decode(value, { stream: true });
        let nl;
        while (current() && (nl = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (line) {
            try {
              const sample = JSON.parse(line);
              if (Number.isFinite(sample?.up) && sample.up >= 0 &&
                  Number.isFinite(sample?.down) && sample.down >= 0) {
                this.emit('traffic', { up: sample.up, down: sample.down });
              }
            } catch {
              /* строка не содержит замер */
            }
          }
        }
      }
    } catch {
      /* поток закрыт */
    } finally {
      ctrl.signal.removeEventListener('abort', cancelReader);
      cancelReader();
      reader?.releaseLock();
    }
    // Поток оборвался сам (перезагрузка конфига, сбой) — переподключаемся, пока ядро работает.
    if (this.trafficAbort === ctrl && !ctrl.signal.aborted && this.running) {
      setTimeout(() => {
        if (this.trafficAbort === ctrl && this.running) this.startTraffic();
      }, 1000);
    }
  }

  stopTraffic() {
    if (this.trafficAbort) this.trafficAbort.abort();
    this.trafficAbort = null;
  }
}

module.exports = { Core };

'use strict';

const path = require('node:path');

const { ENV, TIMEOUTS } = require('./constants');
const paths = require('./paths');

function createDaemonService({
  spawn,
  fs,
  env,
  platform,
  isPackaged,
  resourcesPath,
  appDir,
  getLogsDir,
  onLine = () => {},
  onStderr = text => console.error(text),
  onError = () => {},
  onExit = () => {},
  timers = { setTimeout, clearTimeout },
}) {
  let daemon = null;
  let daemonLog = null;
  let daemonOwned = false;
  let started = false;

  function mediaToolDir() {
    return paths.mediaToolDir({ isPackaged, resourcesPath, appDir });
  }

  function daemonBinary() {
    return paths.daemonBinaryPath({ env, isPackaged, resourcesPath, platform });
  }

  function daemonLogPath() {
    try {
      return paths.daemonLogPath(getLogsDir());
    } catch {
      return null;
    }
  }

  function openDaemonLog() {
    try {
      const logPath = daemonLogPath();
      if (!logPath) return null;
      fs.mkdirSync(path.dirname(logPath), { recursive: true });
      return fs.createWriteStream(logPath, { flags: 'a' });
    } catch {
      return null;
    }
  }

  function start() {
    if (started) return;
    started = true;

    const binary = daemonBinary();
    if (isPackaged) {
      if (!fs.existsSync(binary)) {
        onError(`The bundled twatchd daemon is missing at ${binary}`);
        return;
      }
      if (platform !== 'win32') {
        try {
          fs.chmodSync(binary, 0o755);
        } catch {
          // The packaged file may already be executable.
        }
      }
    }

    daemonLog = openDaemonLog();
    daemonLog?.write(`\n[twatch-electron] starting ${binary}\n`);

    const child = spawn(binary, ['--port', '0'], {
      env: {
        ...env,
        PATH: [mediaToolDir(), env[ENV.PATH]].filter(Boolean).join(path.delimiter),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    daemon = child;
    daemonOwned = true;

    let buffer = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      daemonLog?.write(chunk);
      buffer += chunk;
      let newline;
      while ((newline = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        if (line) onLine(line);
      }
    });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', chunk => {
      daemonLog?.write(chunk);
      onStderr(chunk.trimEnd());
    });
    child.on('error', error => onError(`Could not start twatchd: ${error.message}`));
    child.on('exit', (code, signal) => {
      daemon = null;
      daemonLog?.write(`[twatch-electron] twatchd exited (${signal || code})\n`);
      onExit(code, signal);
    });
  }

  function stop() {
    if (daemon && daemonOwned && !daemon.killed) {
      daemon.kill('SIGTERM');
    }
  }

  function stopAndWait(timeoutMs = TIMEOUTS.DAEMON_STOP_TIMEOUT_MS) {
    return new Promise(resolve => {
      const child = daemon;
      const owned = Boolean(child && daemonOwned && !child.killed);
      stop();
      if (!owned) {
        resolve();
        return;
      }
      let settled = false;
      let timer;
      const finish = () => {
        if (settled) return;
        settled = true;
        timers.clearTimeout(timer);
        child.removeListener('exit', finish);
        resolve();
      };
      timer = timers.setTimeout(finish, timeoutMs);
      child.once('exit', finish);
    });
  }

  function releaseOwnership() {
    daemonOwned = false;
  }

  return {
    releaseOwnership,
    start,
    stop,
    stopAndWait,
  };
}

module.exports = {
  createDaemonService,
};

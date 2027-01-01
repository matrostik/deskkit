'use strict';
const { spawn } = require('node:child_process');
const path = require('node:path');
const { isDeepStrictEqual } = require('node:util');
const { powershellPath } = require('./powershell');

const SCRIPTS_DIR = path.join(__dirname, '..', 'scripts');
const RESTART_DELAYS_MS = [1000, 2000, 4000];
const STABLE_RUN_MS = 60000; // After running this long, a crash counts as a new problem.
const START_TIMEOUT_MS = 20000; // Generous: PowerShell is slow to start while Windows is signing in.

function spawnScript(script) {
  return spawn(powershellPath(), [
    '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(SCRIPTS_DIR, script)
  ], { windowsHide: true });
}

// On macOS the helper is a program compiled by `npm run build:mac`.
function spawnProgram(program) {
  return spawn(path.join(SCRIPTS_DIR, program), [], { stdio: ['pipe', 'pipe', 'pipe'] });
}

function parseMessage(line) {
  try {
    return JSON.parse(line);
  } catch {
    return null; // Not a helper message, for example a PowerShell warning.
  }
}

// Call `onMessage` for each complete JSON line, however the output is split into chunks.
function readMessages(stream, onMessage) {
  let buffer = '';
  stream.on('data', chunk => {
    buffer += chunk.toString();
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop();
    for (const line of lines) {
      const message = parseMessage(line);
      if (message) onMessage(message);
    }
  });
}

/**
 * Run one helper process. `onState` gets each state message. `onEnd` gets the reason, once, if it fails
 * or does not report a state in time. `onMessage` gets messages of any other type. None is called after `kill()`.
 */
function runHelper({ name, states, start, onState, onMessage, onEnd, logError, setTimer, clearTimer }) {
  const helper = start();
  let active = true;
  let reportedError = null;

  const finish = () => {
    active = false;
    clearTimer(deadline);
  };
  const end = reason => {
    if (!active) return;
    finish();
    onEnd(reportedError || reason);
  };
  const deadline = setTimer(() => {
    end('did not start in time');
    helper.kill();
  }, START_TIMEOUT_MS);

  readMessages(helper.stdout, message => {
    if (!active) return;
    if (message.type === 'error') {
      reportedError = message.message;
    } else if (message.type === 'state' && states.includes(message.state)) {
      clearTimer(deadline);
      onState(message);
    } else if (message.type !== 'state') {
      onMessage(message);
    }
  });
  helper.stderr.on('data', chunk => logError(`${name} helper:`, chunk.toString().trim()));
  helper.stdin.on('error', error => logError(`Could not reach the ${name} helper:`, error.message));
  helper.on('error', error => end(error.message));
  // Not 'exit', which can come before the helper's last output has been read.
  helper.on('close', code => end(`exited with code ${code}`));

  return {
    send(line) {
      if (helper.stdin.writable) helper.stdin.write(`${line}\n`);
    },
    kill() {
      finish();
      helper.kill(); // The OS removes the keyboard hook or event tap together with the process.
    }
  };
}

// Decides when to start a crashed helper again. `schedule` returns false once it has failed too often in a row.
function createRestarts({ setTimer, clearTimer, now }) {
  let timer = null;
  let failures = 0;
  let startedAt = 0;
  return {
    isPending: () => timer !== null,
    started() { startedAt = now(); },
    reset() {
      if (timer !== null) clearTimer(timer);
      timer = null;
      failures = 0;
    },
    schedule(restart) {
      if (now() - startedAt >= STABLE_RUN_MS) failures = 0;
      if (failures >= RESTART_DELAYS_MS.length) return false;
      timer = setTimer(() => {
        timer = null;
        restart();
      }, RESTART_DELAYS_MS[failures]);
      failures += 1;
      return true;
    }
  };
}

/**
 * Keeps one PowerShell helper script running while its feature is on, and restarts it if it crashes.
 * With `macProgram`, the feature also runs on macOS, where that program speaks the same lines as the script.
 *
 * `name` is the feature's name as people see it. `states` are the states the script may report.
 * `apply(enabled, line)` starts, reconfigures or stops it; `line` is its CONFIG input line.
 * `status()` is { state, error }, where state is off, starting, error, or one of `states`.
 * `error` is safe to show and ends with `retryHint`. `send(line)` writes one more line to a running helper, whose
 * answers other than states go to `onMessage`. While the script reports a state, `readDetails(message)` may add more to the status.
 */
function createWindowsHelper({
  name,
  script,
  macProgram = null,
  states,
  readDetails = () => ({}),
  onMessage = () => {},
  retryHint = 'Turn it off and on to try again.',
  platform = process.platform,
  start = () => (platform === 'darwin' ? spawnProgram(macProgram) : spawnScript(script)),
  onChange = () => {},
  logError = console.error,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
  now = Date.now
}) {
  const supported = platform === 'win32' || (platform === 'darwin' && Boolean(macProgram));
  let configLine = null; // null while turned off
  let helper = null;
  const restarts = createRestarts({ setTimer, clearTimer, now });
  let current = { state: 'off', error: null };

  function setStatus(state, error = null, details = {}) {
    const next = { state, error, ...details };
    if (isDeepStrictEqual(next, current)) return;
    current = next;
    onChange(status());
  }

  function status() {
    return { ...current };
  }

  function launch() {
    setStatus('starting');
    restarts.started();
    try {
      helper = runHelper({
        name,
        states,
        start,
        logError,
        setTimer,
        clearTimer,
        onState: message => setStatus(message.state, null, readDetails(message)),
        onMessage,
        onEnd: reason => {
          helper = null;
          helperFailed(reason);
        }
      });
    } catch (error) {
      helperFailed(error.message);
      return;
    }
    helper.send(configLine);
  }

  function helperFailed(reason) {
    logError(`${name} helper failed:`, reason);
    if (restarts.schedule(launch)) setStatus('starting');
    else setStatus('error', `${name} stopped working. ${retryHint}`);
  }

  function stop() {
    configLine = null;
    restarts.reset();
    if (helper) helper.kill();
    helper = null;
    setStatus('off');
  }

  function apply(enabled, line) {
    if (!supported || !enabled) {
      stop();
      return;
    }
    configLine = line;
    if (helper) {
      helper.send(configLine);
    } else if (!restarts.isPending()) {
      restarts.reset();
      launch();
    }
  }

  return { supported, apply, status, stop, send: line => helper?.send(line) };
}

module.exports = { createWindowsHelper, createRestarts, readMessages, spawnScript };

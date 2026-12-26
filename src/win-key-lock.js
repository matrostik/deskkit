'use strict';
const { spawn } = require('node:child_process');
const path = require('node:path');
const { powershellPath } = require('./powershell');

const SCRIPT_PATH = path.join(__dirname, '..', 'scripts', 'windows-key-lock.ps1');
const RESTART_DELAYS_MS = [1000, 2000, 4000];
const STABLE_RUN_MS = 60000; // After running this long, a crash counts as a new problem.
const START_TIMEOUT_MS = 20000; // Generous: PowerShell is slow to start while Windows is signing in.
const HELPER_STATES = ['armed', 'blocking'];
const FAILURE_MESSAGE = 'Windows key lock stopped working. Turn it off and on to try again.';

function spawnHelper() {
  return spawn(powershellPath(), [
    '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', SCRIPT_PATH
  ], { windowsHide: true });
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
 * Run one helper process. `onState` gets each state it reports. `onEnd` gets the reason, once, if it fails
 * or does not report a state in time. Neither is called after `kill()`.
 */
function runHelper({ start, onState, onEnd, logError, setTimer, clearTimer }) {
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
    } else if (message.type === 'state' && HELPER_STATES.includes(message.state)) {
      clearTimer(deadline);
      onState(message.state);
    }
  });
  helper.stderr.on('data', chunk => logError('Windows key lock helper:', chunk.toString().trim()));
  helper.stdin.on('error', error => logError('Could not reach the Windows key lock helper:', error.message));
  helper.on('error', error => end(error.message));
  // Not 'exit', which can come before the helper's last output has been read.
  helper.on('close', code => end(`exited with code ${code}`));

  return {
    configure({ keys, when }) {
      if (helper.stdin.writable) helper.stdin.write(`CONFIG ${keys} ${when}\n`);
    },
    kill() {
      finish();
      helper.kill(); // Windows removes the hook together with the process.
    }
  };
}

/**
 * Blocks the Windows keys through a helper process that runs only while the lock is on.
 *
 * `apply({ enabled, keys, when })` starts, reconfigures or stops it.
 * `status()` is { state, error }, where state is:
 * - off, or starting until the helper answers
 * - armed: on, but waiting for a full-screen app
 * - blocking: the chosen keys do nothing right now
 * - error: the helper kept failing; error is safe to show
 */
function createWinKeyLock({
  platform = process.platform,
  start = spawnHelper,
  onChange = () => {},
  logError = console.error,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
  now = Date.now
} = {}) {
  const supported = platform === 'win32';
  let config = null; // null while the lock is off
  let helper = null;
  let restartTimer = null;
  let failures = 0;
  let current = { state: 'off', error: null };

  function setStatus(state, error = null) {
    if (current.state === state && current.error === error) return;
    current = { state, error };
    onChange(status());
  }

  function status() {
    return { ...current };
  }

  function launch() {
    restartTimer = null;
    setStatus('starting');
    const startedAt = now();
    try {
      helper = runHelper({
        start,
        logError,
        setTimer,
        clearTimer,
        onState: state => setStatus(state),
        onEnd: reason => {
          helper = null;
          if (now() - startedAt >= STABLE_RUN_MS) failures = 0;
          helperFailed(reason);
        }
      });
    } catch (error) {
      helperFailed(error.message);
      return;
    }
    helper.configure(config);
  }

  function helperFailed(reason) {
    logError('Windows key lock helper failed:', reason);
    if (failures >= RESTART_DELAYS_MS.length) {
      setStatus('error', FAILURE_MESSAGE);
      return;
    }
    setStatus('starting');
    restartTimer = setTimer(launch, RESTART_DELAYS_MS[failures]);
    failures += 1;
  }

  function stop() {
    config = null;
    failures = 0;
    if (restartTimer !== null) clearTimer(restartTimer);
    restartTimer = null;
    if (helper) helper.kill();
    helper = null;
    setStatus('off');
  }

  function apply({ enabled, keys, when }) {
    if (!supported || !enabled) {
      stop();
      return;
    }
    config = { keys, when };
    if (helper) {
      helper.configure(config);
    } else if (restartTimer === null) {
      failures = 0;
      launch();
    }
  }

  return { supported, apply, status, stop };
}

module.exports = { createWinKeyLock };

'use strict';
const { spawn, execFile } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { spawnScript, readMessages, createRestarts } = require('./windows-helper');

const MAC_VOLUME_SCRIPT = [
  'set s to get volume settings',
  'if output volume of s is missing value then',
  'set vol to "missing value"',
  'else',
  'set vol to (output volume of s as integer) as text',
  'end if',
  'if output muted of s is missing value then',
  'set mut to "missing value"',
  'else',
  'set mut to (output muted of s as text)',
  'end if',
  'return vol & linefeed & mut'
].join('\n');

function parseMacVolumeReading(stdout) {
  const lines = String(stdout || '').trim().split(/\r?\n/).map(line => line.trim());
  if (lines.length < 2) return null;
  const muted = lines[1] === 'true';
  if (lines[0] === 'missing value') return { volume: null, muted };
  const volume = Number(lines[0]);
  if (!Number.isFinite(volume)) return null;
  return { volume, muted };
}

const MAC_INPUT_MONITORING_MESSAGE = 'Allow DeskKit to receive keyboard volume keys in System Settings → Privacy & Security → Input Monitoring. They start working as soon as you allow it.';
const MAC_KEY_LISTENER_FAILED_MESSAGE = 'DeskKit could not start listening for the keyboard volume keys. Quit and reopen DeskKit to try again.';

function readMacVolumeWithOsascript() {
  return new Promise((resolve, reject) => {
    execFile('osascript', ['-e', MAC_VOLUME_SCRIPT], { timeout: 4000 }, (err, stdout) => {
      if (err) return reject(err);
      const reading = parseMacVolumeReading(stdout);
      if (!reading) return reject(new Error('Invalid mac volume reading'));
      resolve(reading);
    });
  });
}

const WINDOWS_QUIT_TIMEOUT_MS = 500;

// Runs one Windows listener process. `onEnd` gets the reason, once, if it stops by itself.
// Neither callback is called after `quit()`.
function runWindowsListener({ start, onReading, onEnd, logError, setTimer }) {
  const child = start();
  let active = true;
  let connection = null; // The device DeskKit last heard about, as numbered by the script.

  // A failed start can report both 'error' and 'close', so only the first one counts.
  const end = reason => {
    if (!active) return;
    active = false;
    onEnd(reason);
  };
  const send = line => {
    if (child.stdin.writable) child.stdin.write(`${line}\n`);
  };

  readMessages(child.stdout, message => {
    if (!active || typeof message.volume !== 'number') return;
    if (message.type === 'init') connection = message.connection;
    onReading(message.volume, Boolean(message.muted), message.type === 'init');
  });
  child.stderr.on('data', chunk => logError('Windows audio listener:', chunk.toString().trim()));
  child.stdin.on('error', error => logError('Could not reach the Windows audio listener:', error.message));
  child.on('error', error => end(error.message));
  child.on('close', code => end(`exited with code ${code}`));

  return {
    // Names the device the change is meant for, so the script can ignore it if another one has been connected since.
    change(command) {
      if (connection !== null) send(`${command} ${connection}`);
    },
    quit() {
      active = false;
      send('QUIT');
      setTimer(() => child.kill(), WINDOWS_QUIT_TIMEOUT_MS);
    }
  };
}

// Keeps the Windows listener script running. The script itself follows device changes.
function createWindowsAudioSync({
  onVolumeChange = () => {},
  start = () => spawnScript('windows-audio-listener.ps1'),
  logError = console.error,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
  now = Date.now
}) {
  const restarts = createRestarts({ setTimer, clearTimer, now });
  let listener = null; // null while it is down, and after stop()

  function failed(reason) {
    listener = null;
    logError('Windows audio listener stopped:', reason);
    if (!restarts.schedule(launch)) logError('Windows audio listener keeps failing. Turn volume sync off and on to try again.');
  }

  function launch() {
    restarts.started();
    try {
      listener = runWindowsListener({ start, onReading: onVolumeChange, onEnd: failed, logError, setTimer });
    } catch (error) {
      failed(error.message);
    }
  }

  launch();

  // Changes sent while no device is connected are dropped: the volumes are aligned again when one is.
  return {
    setOsVolume: volume => listener?.change(`SET ${Math.round(volume)}`),
    setOsMute: muted => listener?.change(`MUTE ${Boolean(muted)}`),
    stop() {
      restarts.reset();
      listener?.quit();
      listener = null;
    }
  };
}

function createOsAudioSync(options = {}) {
  const {
    platform = process.platform,
    onVolumeChange, // (volume: number, muted: boolean, isInitial: boolean) => void
    macIntervalMs = 800
  } = options;

  let stopped = false;
  let macTimer = null;
  let lastMacVolume = null;
  let lastMacMuted = null;

  if (platform === 'win32') return createWindowsAudioSync(options);

  if (platform === 'darwin') {
    const {
      onVolumeKey,
      onListenerError,
      mediaKeyPath = path.join(__dirname, '..', 'scripts', 'mac-media-keys'),
      readMacVolume = readMacVolumeWithOsascript
    } = options;
    let keyProcess = null;
    let keyBuffer = '';
    let osVolumeAvailable = false;
    let reportedKeyError = false;

    const stopKeyListener = () => {
      if (!keyProcess) return;
      const child = keyProcess;
      keyProcess = null;
      try { child.kill(); } catch {}
    };

    const startKeyListener = () => {
      if (keyProcess || stopped) return;
      if (!fs.existsSync(mediaKeyPath)) {
        if (!reportedKeyError && onListenerError) {
          reportedKeyError = true;
          onListenerError('The keyboard volume helper is not built. Run npm run build:mac.', { needsPermission: false });
        }
        return;
      }
      const child = spawn(mediaKeyPath, [], { stdio: ['ignore', 'pipe', 'pipe'] });
      keyProcess = child;
      child.stdout.on('data', chunk => {
        keyBuffer += chunk.toString();
        const lines = keyBuffer.split(/\r?\n/);
        keyBuffer = lines.pop();
        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed) continue;
          let parsed;
          try { parsed = JSON.parse(trimmed); } catch { continue; }
          if (parsed.type === 'error' && !reportedKeyError && onListenerError) {
            reportedKeyError = true;
            const needsPermission = parsed.error === 'input-monitoring';
            onListenerError(needsPermission ? MAC_INPUT_MONITORING_MESSAGE : MAC_KEY_LISTENER_FAILED_MESSAGE, { needsPermission });
          }
          if (parsed.type === 'key' && !osVolumeAvailable && !stopped && onVolumeKey) {
            const direction = parsed.direction;
            if (direction === 1 || direction === -1) onVolumeKey(direction);
          }
        }
      });
      child.on('error', err => {
        if (!reportedKeyError && onListenerError) {
          reportedKeyError = true;
          onListenerError(err.message, { needsPermission: false });
        }
      });
      child.on('exit', () => {
        if (keyProcess === child) keyProcess = null;
      });
    };

    const applyReading = (reading, isInitial) => {
      osVolumeAvailable = Number.isFinite(reading.volume);
      if (!osVolumeAvailable) {
        startKeyListener();
        return;
      }
      stopKeyListener();
      if (reading.volume === lastMacVolume && reading.muted === lastMacMuted) return;
      lastMacVolume = reading.volume;
      lastMacMuted = reading.muted;
      if (onVolumeChange && !stopped) onVolumeChange(reading.volume, reading.muted, isInitial);
    };

    readMacVolume().then(reading => {
      if (!stopped) applyReading(reading, true);
    }).catch(err => {
      console.error('macOS volume read failed:', err.message);
      if (!stopped) startKeyListener();
    });

    macTimer = setInterval(async () => {
      if (stopped) return;
      try {
        applyReading(await readMacVolume(), false);
      } catch (err) {
        console.error('macOS volume read failed:', err.message);
        startKeyListener();
      }
    }, macIntervalMs);

    return {
      setOsVolume(val) {
        if (!osVolumeAvailable) return;
        execFile('osascript', ['-e', `set volume output volume ${Math.round(val)}`], () => {});
      },
      setOsMute(muted) {
        if (!osVolumeAvailable) return;
        execFile('osascript', ['-e', `set volume output muted ${muted ? 'true' : 'false'}`], () => {});
      },
      stop() {
        stopped = true;
        if (macTimer) clearInterval(macTimer);
        stopKeyListener();
      }
    };
  }

  return {
    setOsVolume() {},
    setOsMute() {},
    stop() {}
  };
}

module.exports = { createOsAudioSync, parseMacVolumeReading, MAC_INPUT_MONITORING_MESSAGE, MAC_KEY_LISTENER_FAILED_MESSAGE };

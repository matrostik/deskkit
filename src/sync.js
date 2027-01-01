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

const MONITOR = 'monitor';
const OTHER_OUTPUT = 'output';
const UNCERTAIN = 'uncertain';

// LG's id in the data every display has about itself. Drivers report its two bytes in either order.
const LG_MANUFACTURER_IDS = [0x1e6d, 0x6d1e];
// The monitor may not answer yet right after a wake-up, so ask again.
const MONITOR_CHECK_DELAYS_MS = [3000, 10000];

// Whose volume an output has: the monitor's that DeskKit controls, or its own. Names do not count: people can change
// them, and some drivers call every display "NVIDIA Output". An output that could not be described counts as the
// monitor, so sync keeps working.
function classifyOutput({ isDisplay, manufacturer }) {
  if (typeof isDisplay !== 'boolean') return MONITOR;
  if (!isDisplay) return OTHER_OUTPUT;
  if (typeof manufacturer !== 'number') return UNCERTAIN;
  return LG_MANUFACTURER_IDS.includes(manufacturer) ? MONITOR : OTHER_OUTPUT;
}

/**
 * Decides whether a display output is the monitor's when its driver does not tell. It is if the monitor answers,
 * which it does only while it is the one active display. Until then, treat the output like any other.
 *
 * `isCurrent()` tells whether the output is still in use. `onDecision(isMonitor)` may be called with false first and
 * with true later.
 */
async function identifyMonitor({ hasMonitor, isCurrent, onDecision, logError, setTimer }, attempt = 0) {
  let isMonitor = false;
  try {
    isMonitor = await hasMonitor();
  } catch (error) {
    logError('Could not check for the monitor:', error.message);
  }
  if (!isCurrent()) return;
  if (isMonitor || attempt === 0) onDecision(isMonitor);
  if (isMonitor || attempt >= MONITOR_CHECK_DELAYS_MS.length) return;
  setTimer(() => {
    if (isCurrent()) identifyMonitor({ hasMonitor, isCurrent, onDecision, logError, setTimer }, attempt + 1);
  }, MONITOR_CHECK_DELAYS_MS[attempt]);
}

// Runs one Windows listener process. `onReading` gets volumes of the monitor's output, and `onOutputReading` those of
// any other. `onEnd` gets the reason, once, if it stops by itself. No callback is called after `quit()`.
function runWindowsListener({ start, onReading, onOutputReading, hasMonitor, onEnd, logError, setTimer }) {
  const child = start();
  let active = true;
  let connection = null; // The output DeskKit last heard about, as numbered by the script.
  let owner = null; // Whose volume it has: MONITOR, OTHER_OUTPUT or UNCERTAIN.
  let latest = null; // Its last { volume, muted }.

  // A failed start can report both 'error' and 'close', so only the first one counts.
  const end = reason => {
    if (!active) return;
    active = false;
    onEnd(reason);
  };
  const send = line => {
    if (child.stdin.writable) child.stdin.write(`${line}\n`);
  };

  const report = isInitial => {
    if (owner === MONITOR) onReading(latest.volume, latest.muted, isInitial);
    else if (owner === OTHER_OUTPUT) onOutputReading(latest.volume, latest.muted);
  };

  const identify = () => {
    const identified = connection;
    identifyMonitor({
      hasMonitor,
      logError,
      setTimer,
      isCurrent: () => active && connection === identified,
      onDecision(isMonitor) {
        owner = isMonitor ? MONITOR : OTHER_OUTPUT;
        report(true);
      }
    });
  };

  readMessages(child.stdout, message => {
    if (!active || typeof message.volume !== 'number') return;
    // The monitor's volume does not depend on what Windows accepted, so only another output shows it.
    if (message.type === 'refused' && owner !== OTHER_OUTPUT) return;
    const isInitial = message.type === 'init';
    latest = { volume: message.volume, muted: Boolean(message.muted) };
    if (isInitial) {
      connection = message.connection;
      owner = classifyOutput(message);
    }
    if (isInitial && owner === UNCERTAIN) identify();
    else report(isInitial);
  });
  child.stderr.on('data', chunk => logError('Windows audio listener:', chunk.toString().trim()));
  child.stdin.on('error', error => logError('Could not reach the Windows audio listener:', error.message));
  child.on('error', error => end(error.message));
  child.on('close', code => end(`exited with code ${code}`));

  return {
    // Names the device the change is meant for, so the script can ignore it if another one has been connected since.
    // `target` is whose volume it is meant for, because the output may have changed since.
    // Returns whether it was sent.
    change(target, command) {
      if (connection === null || owner !== target) return false;
      send(`${command} ${connection}`);
      return true;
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
  onOutputVolumeChange = () => {},
  onUnavailable = () => {},
  hasMonitor = async () => true,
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
    if (restarts.schedule(launch)) return;
    logError('Windows audio listener keeps failing. Turn volume sync off and on to try again.');
    onUnavailable();
  }

  function launch() {
    restarts.started();
    try {
      listener = runWindowsListener({
        start, onReading: onVolumeChange, onOutputReading: onOutputVolumeChange, hasMonitor, onEnd: failed, logError, setTimer
      });
    } catch (error) {
      failed(error.message);
    }
  }

  launch();

  // Changes sent while no device is connected are dropped: the volumes are aligned again when one is.
  // The first two change the monitor's output, and the others any other output, but only while it is in use.
  // The others return whether the change was sent.
  return {
    setOsVolume: volume => listener?.change(MONITOR, `SET ${Math.round(volume)}`),
    setOsMute: muted => listener?.change(MONITOR, `MUTE ${Boolean(muted)}`),
    setOutputVolume: volume => listener?.change(OTHER_OUTPUT, `SET ${Math.round(volume)}`) ?? false,
    setOutputMute: muted => listener?.change(OTHER_OUTPUT, `MUTE ${Boolean(muted)}`) ?? false,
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

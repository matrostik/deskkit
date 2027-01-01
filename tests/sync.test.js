const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { createOsAudioSync, parseMacVolumeReading, MAC_INPUT_MONITORING_MESSAGE, MAC_KEY_LISTENER_FAILED_MESSAGE } = require('../src/sync');

const NO_SYSTEM_VOLUME = { volume: null, muted: false };
// The fake helper is a shell script, which Windows cannot start directly.
const NEEDS_POSIX_SHELL = { skip: process.platform === 'win32' && 'needs a POSIX shell' };

const fixtureDirs = [];
after(() => fixtureDirs.forEach(dir => fs.rmSync(dir, { recursive: true, force: true })));

// A stand-in for scripts/mac-media-keys that prints the given lines and then stays alive like the real one.
// A number in `lines` waits that many seconds. It writes a `started` file next to itself when it runs.
function fakeMediaKeyHelper(lines) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'deskkit-keys-'));
  fixtureDirs.push(dir);
  const file = path.join(dir, 'mac-media-keys');
  const body = lines.map(line => (typeof line === 'number' ? `sleep ${line}` : `printf '%s\\n' '${line}'`)).join('\n');
  fs.writeFileSync(file, `#!/bin/sh\n: > "$(dirname "$0")/started"\n${body}\nexec sleep 5\n`, { mode: 0o755 });
  return file;
}

function startMacSync({ lines, reading = NO_SYSTEM_VOLUME, mediaKeyPath = fakeMediaKeyHelper(lines) }) {
  const keys = [];
  const errors = [];
  const sync = createOsAudioSync({
    platform: 'darwin',
    mediaKeyPath,
    macIntervalMs: 60_000,
    readMacVolume: async () => reading,
    onVolumeKey: direction => keys.push(direction),
    onListenerError: (message, details) => errors.push({ message, ...details })
  });
  return { sync, keys, errors, mediaKeyPath };
}

const waitFor = async (check, timeoutMs = 3000) => {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > timeoutMs) throw new Error('Timed out waiting for the helper');
    await new Promise(resolve => setTimeout(resolve, 20));
  }
};

test('returns dummy interface on unsupported platform', () => {
  const sync = createOsAudioSync({ platform: 'linux' });
  assert.equal(typeof sync.setOsVolume, 'function');
  assert.equal(typeof sync.setOsMute, 'function');
  assert.equal(typeof sync.stop, 'function');
  sync.setOsVolume(50);
  sync.setOsMute(true);
  sync.stop();
});

test('parses a macOS volume reading and a display with no system volume', () => {
  assert.deepEqual(parseMacVolumeReading('40\nfalse\n'), { volume: 40, muted: false });
  assert.deepEqual(parseMacVolumeReading('missing value\nmissing value'), { volume: null, muted: false });
  assert.equal(parseMacVolumeReading('false'), null);
});

test('macOS: forwards volume keys from the helper when the output has no system volume', NEEDS_POSIX_SHELL, async () => {
  const { sync, keys, errors } = startMacSync({
    lines: ['{"type":"ready"}', '{"type":"key","direction":1}', '{"type":"key","direction":-1}', '{"type":"key","direction":5}']
  });
  try {
    await waitFor(() => keys.length === 2);
    assert.deepEqual(keys, [1, -1]);
    assert.deepEqual(errors, []);
  } finally {
    sync.stop();
  }
});

test('macOS: asks for Input Monitoring once, then the same helper forwards keys once it is allowed', NEEDS_POSIX_SHELL, async () => {
  const { sync, keys, errors } = startMacSync({
    lines: ['{"type":"error","error":"input-monitoring"}', '{"type":"error","error":"input-monitoring"}', 0.3, '{"type":"ready"}', '{"type":"key","direction":1}']
  });
  try {
    await waitFor(() => errors.length === 1);
    assert.deepEqual(keys, []);
    await waitFor(() => keys.length === 1);
    assert.deepEqual(errors, [{ message: MAC_INPUT_MONITORING_MESSAGE, needsPermission: true }]);
  } finally {
    sync.stop();
  }
});

test('macOS: a helper that cannot listen does not ask for permission again', NEEDS_POSIX_SHELL, async () => {
  const { sync, errors } = startMacSync({ lines: ['{"type":"error","error":"tap-failed"}'] });
  try {
    await waitFor(() => errors.length === 1);
    assert.deepEqual(errors, [{ message: MAC_KEY_LISTENER_FAILED_MESSAGE, needsPermission: false }]);
  } finally {
    sync.stop();
  }
});

test('macOS: does not start the helper while the output has its own system volume', NEEDS_POSIX_SHELL, async () => {
  const { sync, keys, errors, mediaKeyPath } = startMacSync({
    lines: ['{"type":"key","direction":1}'],
    reading: { volume: 40, muted: false }
  });
  await new Promise(resolve => setTimeout(resolve, 200));
  sync.stop();
  assert.equal(fs.existsSync(path.join(path.dirname(mediaKeyPath), 'started')), false);
  assert.deepEqual(keys, []);
  assert.deepEqual(errors, []);
});

test('macOS: reports a helper that has not been built', async () => {
  const { sync, errors } = startMacSync({ mediaKeyPath: path.join(os.tmpdir(), 'deskkit-missing-helper') });
  try {
    await waitFor(() => errors.length === 1);
    assert.match(errors[0].message, /npm run build:mac/);
    assert.equal(errors[0].needsPermission, false);
  } finally {
    sync.stop();
  }
});

// Windows sync with fake listener processes and timers that only run when called.
function startWindowsSync(options = {}) {
  const listeners = [];
  const readings = [];
  const logged = [];
  const timers = [];
  const sync = createOsAudioSync({
    platform: 'win32',
    start() {
      const listener = Object.assign(new EventEmitter(), {
        stdout: new EventEmitter(),
        stderr: new EventEmitter(),
        stdin: Object.assign(new EventEmitter(), { writable: true, lines: [], write(line) { this.lines.push(line); } }),
        killed: false,
        kill() { this.killed = true; }
      });
      listeners.push(listener);
      return listener;
    },
    onVolumeChange: (...reading) => readings.push(reading),
    logError: (...parts) => logged.push(parts.join(' ')),
    setTimer: callback => timers.push(callback) - 1,
    clearTimer: id => { timers[id] = () => {}; },
    now: () => 0,
    ...options
  });
  return { sync, listeners, readings, logged, timers };
}

test('Windows: reports volumes, marking each newly connected device', () => {
  const { listeners, readings } = startWindowsSync();
  listeners[0].stdout.emit('data', '{"type":"init","volume":34,"muted":false}\r\nnoise\r\n{"type":"change","vol');
  listeners[0].stdout.emit('data', 'ume":25,"muted":true}\r\n{"type":"init","volume":80,"muted":false}\r\n');
  assert.deepEqual(readings, [[34, false, true], [25, true, false], [80, false, true]]);
});

test('Windows: a listener that stops is started again and gets later changes', () => {
  const { sync, listeners, readings, timers } = startWindowsSync();
  listeners[0].emit('error', new Error('lost'));
  listeners[0].emit('close', 1);
  assert.equal(timers.length, 1);
  sync.setOsVolume(10); // Nothing is running: must not throw.
  timers[0]();
  assert.equal(listeners.length, 2);
  listeners[1].stdout.emit('data', '{"type":"init","volume":5,"muted":false,"connection":1}\n');
  assert.deepEqual(readings, [[5, false, true]]);
  sync.setOsVolume(40.4);
  sync.setOsMute(true);
  assert.deepEqual(listeners[1].stdin.lines, ['SET 40 1\n', 'MUTE true 1\n']);
});

test('Windows: each change names the device DeskKit last heard about', () => {
  const { sync, listeners, timers } = startWindowsSync({
    onVolumeChange: (volume, muted, isInitial) => { if (isInitial) sync.setOsVolume(volume - 1); }
  });
  const init = connection => `{"type":"init","volume":50,"muted":false,"connection":${connection}}\n`;
  sync.setOsVolume(10); // No device yet.
  listeners[0].stdout.emit('data', init(1));
  listeners[0].stdout.emit('data', init(2));
  assert.deepEqual(listeners[0].stdin.lines, ['SET 49 1\n', 'SET 49 2\n']);

  // A restarted script counts from the start, so the old number must not be used with it.
  listeners[0].emit('close', 1);
  timers[0]();
  sync.setOsMute(true);
  assert.deepEqual(listeners[1].stdin.lines, []);
});

test('Windows: gives up after repeated failures and says so in the log', () => {
  const { logged, timers } = startWindowsSync({ start: () => { throw new Error('cannot start'); } });
  for (let i = 0; i < timers.length; i++) timers[i]();
  assert.equal(timers.length, 3);
  assert.match(logged.at(-1), /keeps failing/);
});

test('Windows: a broken pipe is logged instead of crashing the app', () => {
  const { listeners, logged } = startWindowsSync();
  listeners[0].stdin.emit('error', new Error('EPIPE'));
  assert.match(logged[0], /EPIPE/);
});

test('Windows: stopping quits the listener and cancels a waiting restart', () => {
  const running = startWindowsSync();
  running.sync.stop();
  running.sync.stop();
  running.sync.setOsVolume(10);
  assert.deepEqual(running.listeners[0].stdin.lines, ['QUIT\n']);
  running.listeners[0].stdout.emit('data', '{"type":"change","volume":5,"muted":false}\n');
  assert.deepEqual(running.readings, []);
  running.listeners[0].emit('close', 0);
  running.timers.forEach(callback => callback());
  assert.equal(running.listeners[0].killed, true);
  assert.equal(running.listeners.length, 1);

  const waiting = startWindowsSync();
  waiting.listeners[0].emit('close', 1);
  waiting.sync.stop();
  waiting.timers.forEach(callback => callback());
  assert.equal(waiting.listeners.length, 1);
});

const LG = { isDisplay: true, manufacturer: 0x6d1e };
const HEADSET = { isDisplay: false, manufacturer: null };
const UNNAMED_DISPLAY = { isDisplay: true, manufacturer: null }; // Its driver does not tell who made it.
const initOf = (connection, details, volume = 20) => `${JSON.stringify({ type: 'init', volume, muted: false, connection, ...details })}\n`;

test('Windows: another output has its own volume, and the monitor is aligned again after it', () => {
  const outputs = [];
  const { sync, listeners, readings } = startWindowsSync({ onOutputVolumeChange: (...reading) => outputs.push(reading) });
  const { stdout, stdin } = listeners[0];
  stdout.emit('data', initOf(1, LG));
  sync.setOutputVolume(70); // Meant for an output that is no longer in use.
  stdout.emit('data', initOf(2, HEADSET, 24));
  stdout.emit('data', '{"type":"change","volume":90,"muted":true,"connection":2}\n');
  sync.setOsVolume(50);
  sync.setOsMute(true);
  sync.setOutputVolume(33.3);
  sync.setOutputMute(false);
  assert.deepEqual(readings, [[20, false, true]]);
  assert.deepEqual(outputs, [[24, false], [90, true]]);
  assert.deepEqual(stdin.lines, ['SET 33 2\n', 'MUTE false 2\n']);
  stdout.emit('data', initOf(3, LG));
  sync.setOsVolume(15);
  assert.deepEqual(readings.at(-1), [20, false, true]);
  assert.equal(stdin.lines.at(-1), 'SET 15 3\n');
});

test('Windows: the display itself tells whether it is an LG', () => {
  const isMonitor = (isDisplay, manufacturer) => {
    const { listeners, readings } = startWindowsSync({ hasMonitor: async () => assert.fail('No need to ask') });
    listeners[0].stdout.emit('data', initOf(1, { isDisplay, manufacturer }));
    return readings.length === 1;
  };
  assert.equal(isMonitor(true, 0x6d1e), true);
  assert.equal(isMonitor(true, 0x1e6d), true);
  assert.equal(isMonitor(true, 0xac10), false); // Another maker, even while the LG answers.
  assert.equal(isMonitor(false, null), false);
  assert.equal(isMonitor(null, null), true); // Unknown: keep syncing.
});

const nextTurn = () => new Promise(resolve => setImmediate(resolve));

test('Windows: a display of an unknown maker is the monitor if the monitor answers', async () => {
  const outputs = [];
  const { listeners, readings } = startWindowsSync({ onOutputVolumeChange: (...reading) => outputs.push(reading) });
  listeners[0].stdout.emit('data', initOf(1, UNNAMED_DISPLAY));
  listeners[0].stdout.emit('data', '{"type":"change","volume":30,"muted":false,"connection":1}\n'); // While it is asked.
  await nextTurn();
  assert.deepEqual([readings, outputs], [[[30, false, true]], []]);
});

test('Windows: a failed check is logged and counts as no monitor', async () => {
  const outputs = [];
  const { listeners, logged } = startWindowsSync({
    hasMonitor: async () => { throw new Error('boom'); }, onOutputVolumeChange: (...reading) => outputs.push(reading)
  });
  listeners[0].stdout.emit('data', initOf(1, UNNAMED_DISPLAY));
  await nextTurn();
  assert.deepEqual(outputs, [[20, false]]);
  assert.match(logged[0], /boom/);
});

test('Windows: a refused change shows the volume another output kept, and never moves the monitor', () => {
  const outputs = [];
  const { sync, listeners, readings, timers } = startWindowsSync({ onOutputVolumeChange: (...reading) => outputs.push(reading) });
  const refused = '{"type":"refused","volume":20,"muted":false,"connection":1}\n';
  listeners[0].stdout.emit('data', initOf(1, LG) + refused);
  assert.equal(readings.length, 1);
  listeners[0].stdout.emit('data', initOf(2, HEADSET, 24));
  assert.equal(sync.setOutputVolume(50), true);
  listeners[0].stdout.emit('data', refused);
  assert.deepEqual(outputs, [[24, false], [20, false]]);
  // Nothing can be sent while the listener restarts.
  listeners[0].emit('close', 1);
  assert.equal(sync.setOutputVolume(50), false);
  assert.equal(sync.setOutputMute(true), false);
  timers[0]();
  assert.equal(sync.setOutputVolume(50), false);
});

test('Windows: a monitor that answers late is recognized, and a projector never is', async () => {
  let answers = false;
  const outputs = [];
  const { listeners, readings, timers } = startWindowsSync({ hasMonitor: async () => answers, onOutputVolumeChange: (...reading) => outputs.push(reading) });
  listeners[0].stdout.emit('data', initOf(1, UNNAMED_DISPLAY));
  await nextTurn();
  assert.deepEqual([readings, outputs], [[], [[20, false]]]);
  answers = true;
  timers[0]();
  await nextTurn();
  assert.deepEqual(readings, [[20, false, true]]);

  answers = false;
  listeners[0].stdout.emit('data', initOf(2, UNNAMED_DISPLAY));
  for (let i = 1; i < 10; i++) { await nextTurn(); timers[i]?.(); }
  assert.equal(timers.length, 3); // It stops asking.
  assert.equal(readings.length, 1);
});

test('Windows: an answer about an output that is no longer in use is ignored', async () => {
  const outputs = [];
  const { listeners, readings } = startWindowsSync({ onOutputVolumeChange: (...reading) => outputs.push(reading) });
  listeners[0].stdout.emit('data', initOf(1, UNNAMED_DISPLAY));
  listeners[0].stdout.emit('data', initOf(2, HEADSET));
  await nextTurn();
  assert.deepEqual([readings, outputs], [[], [[20, false]]]);
});

test('Windows: says so when the volume can no longer be followed', () => {
  let count = 0;
  const { timers } = startWindowsSync({ start: () => { throw new Error('no'); }, onUnavailable: () => { count += 1; } });
  for (let i = 0; i < timers.length; i++) timers[i]();
  assert.equal(count, 1);
});

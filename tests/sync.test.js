const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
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

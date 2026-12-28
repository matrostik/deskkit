const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createOsAudioSync, parseMacVolumeReading, MAC_INPUT_MONITORING_MESSAGE } = require('../src/sync');

const NO_SYSTEM_VOLUME = { volume: null, muted: false };

// A stand-in for scripts/mac-media-keys that prints the given lines and then stays alive like the real one.
function fakeMediaKeyHelper(lines) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'deskkit-keys-'));
  const file = path.join(dir, 'mac-media-keys');
  const body = lines.map(line => `printf '%s\\n' '${line}'`).join('\n');
  fs.writeFileSync(file, `#!/bin/sh\n${body}\nexec sleep 5\n`, { mode: 0o755 });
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
    onListenerError: message => errors.push(message)
  });
  return { sync, keys, errors };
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

test('macOS: forwards volume keys from the helper when the output has no system volume', async () => {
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

test('macOS: asks for Input Monitoring once when the helper reports missing permission', async () => {
  const { sync, keys, errors } = startMacSync({
    lines: ['{"type":"error","error":"input-monitoring"}', '{"type":"error","error":"input-monitoring"}', '{"type":"key","direction":1}']
  });
  try {
    await waitFor(() => keys.length === 1);
    assert.deepEqual(errors, [MAC_INPUT_MONITORING_MESSAGE]);
    assert.match(errors[0], /Input Monitoring/);
  } finally {
    sync.stop();
  }
});

test('macOS: ignores volume keys while the output has its own system volume', async () => {
  const { sync, keys, errors } = startMacSync({
    lines: ['{"type":"key","direction":1}'],
    reading: { volume: 40, muted: false }
  });
  await new Promise(resolve => setTimeout(resolve, 200));
  sync.stop();
  assert.deepEqual(keys, []);
  assert.deepEqual(errors, []);
});

test('macOS: reports a helper that has not been built', async () => {
  const { sync, errors } = startMacSync({ mediaKeyPath: path.join(os.tmpdir(), 'deskkit-missing-helper') });
  try {
    await waitFor(() => errors.length === 1);
    assert.match(errors[0], /npm run build:mac/);
  } finally {
    sync.stop();
  }
});

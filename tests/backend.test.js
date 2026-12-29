const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createMonitorBackend } = require('../src/backend');

const UUID = '12345678-1234-1234-1234-123456789ABC';
const LISTING = `[1] LG ULTRAWIDE (${UUID})\n - Vendor:        7789 (0x1e6d)\n`;
const argument = (args, name) => args[args.indexOf(name) + 1];

// Fake helper programs. Each replies the way the real one does for the same simulated monitor.
const HELPERS = {
  win32: (state, args) => {
    const feature = argument(args, '-Feature');
    const operation = argument(args, '-Operation');
    const requested = operation === 'set' ? Number(argument(args, '-Percent')) : null;
    if (requested !== null) state.write(feature, requested);
    if (operation === 'mute' || operation === 'unmute') state.write('mute', operation === 'mute' ? 1 : 2);
    const current = state.gone ? null : state[feature];
    return JSON.stringify({ current, maximum: 100, requested, muted: feature === 'volume' ? state.mute === 1 : null });
  },
  darwin: (state, [, target, command, name, value]) => {
    if (target === 'list') return LISTING;
    const feature = name === 'luminance' ? 'brightness' : name;
    if (command === 'max') return '100\n';
    if (command === 'set') { state.write(feature, Number(value)); return 'Writing\n'; }
    if (state.gone) throw new Error('DDC communication failure');
    return `${state[feature]}\n`;
  }
};

function setup(platform, { onWrite, fail } = {}) {
  const state = {
    volume: 40, mute: 2, brightness: 60, contrast: 70, input: 15, writes: [], gone: false,
    write(feature, value) { state.writes.push([feature, value]); (onWrite || (() => { state[feature] = value; }))(state); }
  };
  const logs = [];
  const backend = createMonitorBackend({
    platform,
    logError: (...parts) => logs.push(parts.join(' ')),
    exec: (_file, args, _options, done) => {
      if (fail) return done(fail.error, '', fail.stderr || '');
      try { done(null, HELPERS[platform](state, args), ''); } catch (error) { done(error, '', error.message); }
    }
  });
  return { state, logs, ...backend };
}

for (const platform of ['win32', 'darwin']) {
  test(`${platform}: a reading has every field`, async () => {
    const { execute } = setup(platform);
    assert.deepEqual(await execute({ feature: 'brightness', operation: 'read' }),
      { current: 60, maximum: 100, requested: null, muted: null, confirmed: true });
    assert.equal((await execute({ feature: 'volume', operation: 'read' })).current, 40);
  });

  test(`${platform}: a level change reports the confirmed value`, async () => {
    const { execute, state } = setup(platform);
    assert.deepEqual(await execute({ feature: 'contrast', operation: 'set', value: 55 }),
      { current: 55, maximum: 100, requested: 55, muted: null, confirmed: true });
    assert.deepEqual(state.writes, [['contrast', 55]]);
  });

  test(`${platform}: a confirmed input switch`, async () => {
    const { execute } = setup(platform);
    const result = await execute({ feature: 'input', operation: 'set', value: 17 });
    assert.deepEqual([result.current, result.confirmed], [17, true]);
  });

  test(`${platform}: an input switch that stops the monitor answering is unconfirmed, not an error`, async () => {
    const { execute, state } = setup(platform, { onWrite: monitor => { monitor.gone = true; } });
    const result = await execute({ feature: 'input', operation: 'set', value: 17 });
    assert.deepEqual([result.current, result.requested, result.confirmed], [null, 17, false]);
    assert.equal(state.writes.length, 1);
  });

  test(`${platform}: an input switch still reporting the old input is unconfirmed and sent once`, async () => {
    const { execute, state } = setup(platform, { onWrite: () => {} });
    const result = await execute({ feature: 'input', operation: 'set', value: 17 });
    assert.deepEqual([result.current, result.confirmed], [15, false]);
    assert.equal(state.writes.length, 1);
  });

  test(`${platform}: mute and unmute report the confirmed mute state`, async () => {
    const { execute } = setup(platform);
    assert.equal((await execute({ feature: 'volume', operation: 'mute' })).muted, true);
    assert.equal((await execute({ feature: 'volume', operation: 'unmute' })).muted, false);
  });

  test(`${platform}: errors are cleaned for display and logged in full`, async () => {
    const stderr = 'Read failed.\nAt C:\\Users\\someone\\windows-volume.ps1:17 char:21\n+ CategoryInfo : x';
    const { execute, logs } = setup(platform, { fail: { error: new Error('exit 1'), stderr } });
    await assert.rejects(execute({ feature: 'volume', operation: 'read' }), { message: 'Read failed.' });
    assert.match(logs[0], /windows-volume\.ps1:17/);
  });

  test(`${platform}: a helper that hangs is reported as a timeout`, async () => {
    const { execute } = setup(platform, { fail: { error: Object.assign(new Error('killed'), { killed: true }) } });
    await assert.rejects(execute({ feature: 'volume', operation: 'read' }), /did not respond in time/);
  });
}

test('Windows supports mute and power', () => {
  assert.deepEqual(setup('win32').capabilities, { mute: true, power: true });
});

test('macOS supports mute and declares that it has no power, refusing power without touching the monitor', async () => {
  const { capabilities, execute, state } = setup('darwin');
  assert.deepEqual(capabilities, { mute: true, power: false });
  await assert.rejects(execute({ feature: 'power', operation: 'set', value: 4 }), /Power control is not available on macOS/);
  assert.deepEqual(state.writes, []);
});

test('macOS explains how to build a missing helper', async () => {
  const { execute } = setup('darwin', { fail: { error: Object.assign(new Error('spawn'), { code: 'ENOENT' }) } });
  await assert.rejects(execute({ feature: 'volume', operation: 'read' }), /npm run build:mac/);
});

test('unreadable Windows output is an error', async () => {
  const backend = createMonitorBackend({ platform: 'win32', logError() {}, exec: (_f, _a, _o, done) => done(null, 'oops', '') });
  await assert.rejects(backend.execute({ feature: 'volume', operation: 'read' }), /Invalid monitor response/);
});

test('other systems report no capabilities and reject every request', async () => {
  const backend = createMonitorBackend({ platform: 'linux', logError() {} });
  assert.deepEqual(backend.capabilities, { mute: false, power: false });
  await assert.rejects(backend.execute({ feature: 'volume', operation: 'read' }), /Unsupported operating system/);
});

test('a helper that fails silently gives a fixed message and logs the details', async () => {
  const error = new Error('Command failed: powershell.exe -File C:\\Users\\someone\\windows-volume.ps1');
  const { execute, logs } = setup('win32', { fail: { error } });
  await assert.rejects(execute({ feature: 'volume', operation: 'read' }), { message: 'The monitor helper failed without an explanation.' });
  assert.match(logs[0], /windows-volume\.ps1/);
});

for (const output of ['{}', 'null', '[]', '{"current":"50"}', '{"current":101}', '{"current":null}']) {
  test(`a Windows reply of ${output} is an error, not a reading`, async () => {
    const backend = createMonitorBackend({ platform: 'win32', logError() {}, exec: (_f, _a, _o, done) => done(null, output, '') });
    await assert.rejects(backend.execute({ feature: 'volume', operation: 'read' }), /Invalid monitor response/);
  });
}

test('the Windows helper runs PowerShell by absolute path', async () => {
  const programs = [];
  const exec = (program, _args, _options, callback) => {
    programs.push(program);
    callback(new Error('stop here'), '', '');
  };
  const backend = createMonitorBackend({ platform: 'win32', exec, logError() {} });
  await assert.rejects(backend.execute({ feature: 'volume', operation: 'read' }));
  assert.match(programs[0], /^[A-Z]:\\.+\\System32\\WindowsPowerShell\\v1\.0\\powershell\.exe$/i);
});

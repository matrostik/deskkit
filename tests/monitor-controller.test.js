const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createMonitorController } = require('../src/monitor-controller');

const tick = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); };

// A fake monitor. With `manual`, each command waits until release() is called.
function setup({ volume = 50, muted = false, reportsMute = true, manual = false } = {}) {
  const state = { volume, muted, brightness: 50, contrast: 50, input: 15, power: 1 };
  const log = [];
  const changes = [];
  const errors = [];
  const os = [];
  const waiting = [];
  const clock = { now: 0 };
  let failure = null;
  const controller = createMonitorController({
    now: () => clock.now,
    logError: (...parts) => errors.push(parts.join(' ')),
    onChange: (feature, result) => changes.push([feature, result.current, result.muted]),
    backend: async ({ feature, operation, value }) => {
      log.push(operation === 'set' ? `${feature}=${value}` : `${feature} ${operation}`);
      if (manual) await new Promise(resolve => waiting.push(resolve));
      if (failure) { const error = new Error(failure); failure = null; throw error; }
      if (operation === 'set') state[feature] = value;
      if (operation === 'mute' || operation === 'unmute') {
        if (!reportsMute) throw new Error('Mute is not supported');
        state.muted = operation === 'mute';
      }
      const result = { current: state[feature], maximum: 100, requested: value ?? null };
      if (feature === 'volume' && reportsMute) result.muted = state.muted;
      return result;
    }
  });
  const audio = { setOsVolume: value => os.push(value), setOsMute: value => os.push(value) };
  return {
    controller, state, log, changes, errors, os, clock, audio,
    failNext: (message = 'Monitor unavailable') => { failure = message; },
    release: async () => { await tick(); waiting.shift()(); await tick(); },
    attach: async (osVolume, osMuted = false) => {
      controller.attachOsAudio(audio);
      controller.osVolumeChanged(osVolume, osMuted, true);
      await tick();
    }
  };
}

const set = (value, feature = 'volume') => ({ feature, operation: 'set', value });

for (const feature of ['volume', 'brightness']) {
  test(`every ${feature} step in a burst counts, with one read and one write`, async () => {
    const m = setup();
    await Promise.all([m.controller.step(feature, 2), m.controller.step(feature, 2), m.controller.step(feature, 2)]);
    assert.deepEqual(m.log, [`${feature} read`, `${feature}=56`]);
  });
}

test('steps pressed during a write build on it without another read', async () => {
  const m = setup({ manual: true });
  const first = m.controller.step('volume', 2);
  await m.release();
  m.controller.step('volume', 2);
  const last = m.controller.step('volume', 2);
  await m.release();
  await m.release();
  await Promise.all([first, last]);
  assert.deepEqual(m.log, ['volume read', 'volume=52', 'volume=56']);
});

test('a new burst reads the monitor again, and steps clamp in order', async () => {
  const m = setup();
  await m.controller.step('volume', 2);
  m.state.volume = 98; // changed with the monitor joystick
  await Promise.all([m.controller.step('volume', 5), m.controller.step('volume', -5)]);
  assert.equal(m.state.volume, 95);
});

test('the newest target replaces a waiting one, and later steps add to it', async () => {
  const m = setup({ manual: true });
  const all = [m.controller.request(set(10)), m.controller.request(set(20)), m.controller.request(set(30)), m.controller.step('volume', 5)];
  await m.release();
  await m.release();
  await Promise.all(all);
  assert.deepEqual(m.log, ['volume=10', 'volume=35']);
});

test('window changes are not pushed back to the window; shortcut changes are', async () => {
  const m = setup();
  await m.controller.request(set(30));
  assert.deepEqual(m.changes, []);
  await m.controller.step('volume', 5);
  await m.controller.step('brightness', 5);
  assert.deepEqual(m.changes.map(change => change.slice(0, 2)), [['volume', 35], ['brightness', 55]]);
});

test('a failure drops the burst, shares one error, and the next step reads again', async () => {
  const m = setup();
  m.failNext();
  const results = await Promise.allSettled([m.controller.step('volume', 2), m.controller.step('volume', 2)]);
  assert.equal(results[0].reason.message, 'Monitor unavailable');
  assert.equal(results[0].reason, results[1].reason);
  await m.controller.step('volume', 2);
  assert.deepEqual(m.log, ['volume read', 'volume read', 'volume=52']);
});

test('a brightness failure does not affect volume', async () => {
  const m = setup();
  m.failNext();
  const results = await Promise.allSettled([m.controller.step('brightness', 5), m.controller.step('volume', 5)]);
  assert.deepEqual(results.map(result => result.status), ['rejected', 'fulfilled']);
  assert.equal(m.state.volume, 55);
});

test('invalid requests are rejected before reaching the monitor', async () => {
  const m = setup();
  await assert.rejects(m.controller.request(set(101)));
  await assert.rejects(m.controller.request({ feature: 'brightness', operation: 'mute' }));
  assert.deepEqual(m.log, []);
});

for (const [name, command, entry] of [['input switch', set(17, 'input'), 'input=17'], ['standby', set(4, 'power'), 'power=4']]) {
  test(`${name} drops waiting changes, and newer steps read again`, async () => {
    const m = setup({ manual: true });
    const older = Promise.allSettled([m.controller.request(set(40)), m.controller.step('brightness', 5)]);
    await tick();
    const waiting = Promise.allSettled([m.controller.step('volume', 5)]);
    const switching = m.controller.request(command);
    const newer = m.controller.step('volume', 1);
    for (let i = 0; i < 4; i++) await m.release();
    await Promise.all([switching, newer]);
    assert.deepEqual(m.log, ['volume=40', entry, 'volume read', 'volume=41']);
    for (const { reason } of [...await older, ...await waiting]) assert.equal(reason.discarded, true);
  });
}

test('one physical media key press steps once', async () => {
  const m = setup();
  for (const at of [0, 30, 60]) { m.clock.now = at; await m.controller.mediaKey(1, 5); }
  m.clock.now = 400;
  await m.controller.mediaKey(1, 5);
  assert.equal(m.state.volume, 60);
});

test('starting sync takes the lower volume', async () => {
  const quietMonitor = setup({ volume: 30 });
  await quietMonitor.attach(80);
  assert.equal(quietMonitor.state.volume, 30);
  assert.deepEqual(quietMonitor.os, [30]);
  const quietOs = setup({ volume: 80 });
  await quietOs.attach(30);
  assert.equal(quietOs.state.volume, 30);
  assert.deepEqual(quietOs.os, []);
});

test('starting sync changes nothing when both already match', async () => {
  const m = setup({ volume: 40 });
  await m.attach(40);
  assert.deepEqual(m.log, ['volume read']);
  assert.deepEqual(m.os, []);
});

test('starting sync mutes both sides if either is muted', async () => {
  const mutedMonitor = setup({ muted: true });
  await mutedMonitor.attach(50, false);
  assert.equal(mutedMonitor.state.muted, true);
  assert.deepEqual(mutedMonitor.os, [true]);
  const mutedOs = setup();
  await mutedOs.attach(50, true);
  assert.equal(mutedOs.state.muted, true);
});

test('if starting sync fails, the next OS change still cannot make the monitor louder', async () => {
  const m = setup({ volume: 30 });
  m.failNext();
  await m.attach(80);
  assert.equal(m.errors.length, 1);
  m.controller.osVolumeChanged(82, false);
  await tick();
  assert.equal(m.state.volume, 30);
});

test('OS changes are debounced and followed without echoing back', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const m = setup();
  await m.attach(50);
  for (const volume of [55, 60, 65]) m.controller.osVolumeChanged(volume, true);
  t.mock.timers.tick(120);
  await tick();
  assert.deepEqual(m.log, ['volume read', 'volume=65', 'volume mute']);
  assert.deepEqual(m.os, []);
  assert.deepEqual(m.changes.at(-1), ['volume', 65, true]);
});

test('window, shortcut and mute changes are echoed to the OS, and the echo is ignored', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const m = setup();
  await m.attach(50);
  await m.controller.request(set(60));
  await m.controller.step('volume', 5);
  await m.controller.request({ operation: 'mute' });
  assert.deepEqual(m.os, [60, 65, true]);
  const commands = m.log.length;
  m.controller.osVolumeChanged(65, true);
  t.mock.timers.tick(120);
  await tick();
  assert.equal(m.log.length, commands);
});

test('a step right after an OS change adds to the OS volume', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const m = setup();
  await m.attach(50);
  m.controller.osVolumeChanged(60, false);
  await m.controller.step('volume', 5);
  t.mock.timers.tick(120);
  await tick();
  assert.equal(m.state.volume, 65);
  assert.deepEqual(m.os, [65]);
});

test('sync never sends mute commands to a backend that does not report mute', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const m = setup({ reportsMute: false });
  await m.attach(50, true);
  m.controller.osVolumeChanged(60, false);
  t.mock.timers.tick(120);
  await tick();
  assert.deepEqual(m.log, ['volume read', 'volume=60']);
  assert.deepEqual(m.errors, []);
  assert.equal(m.changes.at(-1)[1], 60);
});

test('detaching sync cancels a waiting OS change and stops echoes', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const m = setup();
  await m.attach(50);
  m.controller.osVolumeChanged(60, false);
  m.controller.detachOsAudio();
  t.mock.timers.tick(120);
  await m.controller.request(set(40));
  assert.deepEqual(m.log, ['volume read', 'volume=40']);
  assert.deepEqual(m.os, []);
});

test('system volume changes during alignment join it instead of starting another', async () => {
  const m = setup({ volume: 30, manual: true });
  m.controller.attachOsAudio(m.audio);
  for (const volume of [80, 70, 60]) m.controller.osVolumeChanged(volume, false);
  await m.release();
  assert.deepEqual(m.log, ['volume read']);
  assert.deepEqual(m.os, [30]);
});

test('alignment uses the newest system volume', async () => {
  const m = setup({ volume: 50, manual: true });
  m.controller.attachOsAudio(m.audio);
  m.controller.osVolumeChanged(80, false);
  m.controller.osVolumeChanged(20, false);
  await m.release();
  await m.release();
  assert.equal(m.state.volume, 20);
  assert.deepEqual(m.os, []);
});

test('a mute chosen in the window wins over an older system mute change', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const m = setup({ muted: false });
  await m.attach(50, false);
  m.controller.osVolumeChanged(60, true);
  await m.controller.request({ operation: 'unmute' });
  await tick();
  assert.equal(m.state.muted, false);
  assert.equal(m.log.includes('volume mute'), false);
});

test('reconnecting to a louder output device lowers it instead of raising the monitor', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const m = setup({ volume: 26 });
  await m.attach(26);
  m.controller.osVolumeChanged(80, false, true);
  await tick();
  t.mock.timers.tick(1000);
  await tick();
  assert.equal(m.state.volume, 26);
  assert.deepEqual(m.os, [26]);
});

test('reconnecting with an unchanged system volume still corrects a monitor that drifted', async () => {
  const m = setup({ volume: 30 });
  await m.attach(30);
  m.state.volume = 50;
  m.controller.osVolumeChanged(30, false, true);
  await tick();
  assert.equal(m.state.volume, 30);
});

test('reconnecting drops a change that was waiting from the old device', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const m = setup({ volume: 30 });
  await m.attach(30);
  m.controller.osVolumeChanged(90, false);
  m.controller.osVolumeChanged(30, false, true);
  await tick();
  t.mock.timers.tick(1000);
  await tick();
  assert.equal(m.log.includes('volume=90'), false);
});

test('reconnecting during an alignment starts over with the new device', async () => {
  const m = setup({ volume: 50, manual: true });
  m.controller.attachOsAudio(m.audio);
  m.controller.osVolumeChanged(20, false, true);
  await tick();
  m.controller.osVolumeChanged(80, false, true);
  await m.release();
  await m.release();
  assert.deepEqual(m.log, ['volume read', 'volume read']);
  assert.deepEqual(m.os, [50]);
});

// A monitor at 30, aligned, with a system change to 90 on its way to it.
async function withRunningOsChange(t, { muted = false } = {}) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const m = setup({ volume: 30, muted, manual: true });
  const attached = m.attach(30, muted);
  await m.release();
  await attached;
  const osChange = async (volume, osMuted = false) => {
    m.controller.osVolumeChanged(volume, osMuted);
    t.mock.timers.tick(1000);
    await tick();
  };
  await osChange(90);
  return { m, osChange };
}

test('reconnecting drops an old device change waiting behind a running one, and still aligns', async t => {
  const { m, osChange } = await withRunningOsChange(t);
  await osChange(95);
  m.controller.osVolumeChanged(20, false, true);
  for (let i = 0; i < 3; i++) await m.release();
  assert.deepEqual(m.log, ['volume read', 'volume=90', 'volume read', 'volume=20']);
  assert.equal(m.state.volume, 20);
  assert.deepEqual(m.errors, []);
});

test('reconnecting keeps the monitor muted when an old device change would have unmuted it', async t => {
  const { m } = await withRunningOsChange(t, { muted: true });
  m.controller.osVolumeChanged(90, false, true);
  await m.release();
  await m.release();
  assert.equal(m.log.includes('volume unmute'), false);
  assert.equal(m.state.muted, true);
  assert.deepEqual(m.os, [true]);
});

test('a step replaced by an old device change is cancelled when a new device connects', { timeout: 5000 }, async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const m = setup({ volume: 30, manual: true });
  const attached = m.attach(30);
  await m.release();
  await attached;
  const step = m.controller.step('volume', 2);
  const cancelled = assert.rejects(step, error => error.discarded === true);
  m.controller.osVolumeChanged(90, false);
  t.mock.timers.tick(1000);
  m.controller.osVolumeChanged(40, false, true);
  await m.release();
  await m.release();
  await cancelled;
  assert.equal(m.state.volume, 30);
  assert.deepEqual(m.os, [30]);
  assert.deepEqual(m.errors, []);
});

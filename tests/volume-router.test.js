const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createVolumeRouter } = require('../src/volume-router');

function setup() {
  const calls = [];
  const changes = [];
  const record = name => (...args) => { calls.push([name, ...args]); return { current: 50, from: 'monitor' }; };
  const monitor = Object.fromEntries(['request', 'step', 'osVolumeChanged', 'attachOsAudio', 'detachOsAudio'].map(name => [name, record(name)]));
  const router = createVolumeRouter({
    monitor,
    onChange: (feature, result) => changes.push([feature, result.current, result.muted, result.source]),
    onTargetChange: () => changes.push('target')
  });
  const audio = { setOutputVolume: record('setOutputVolume'), setOutputMute: record('setOutputMute') }; // Both return something true: sent.
  return { router, audio, calls, changes };
}

test('everything goes to the monitor until another output is in use', async () => {
  const { router, audio, calls } = setup();
  router.attach(audio);
  assert.equal((await router.request({ feature: 'volume', operation: 'set', value: 30 })).from, 'monitor');
  await router.step('volume', 5);
  assert.deepEqual(calls.map(([name]) => name), ['attachOsAudio', 'request', 'step']);
});

test('the volume of another output is read and changed without touching the monitor', async () => {
  const { router, audio, calls, changes } = setup();
  router.attach(audio);
  router.outputVolumeChanged(24, false);
  calls.length = 0;
  assert.deepEqual(await router.request({ operation: 'read' }), { current: 24, requested: null, muted: false, source: 'output' });
  assert.equal((await router.request({ feature: 'volume', operation: 'set', value: 98 })).current, 98);
  assert.equal((await router.request({ feature: 'volume', operation: 'mute' })).muted, true);
  await router.step('volume', 5);
  assert.deepEqual(calls, [['setOutputVolume', 98], ['setOutputMute', true], ['setOutputVolume', 100]]);
  router.outputVolumeChanged(10, false); // Changed in Windows.
  assert.deepEqual(changes, ['target', ['volume', 100, true, 'output'], ['volume', 10, false, 'output']]);
  await assert.rejects(router.request({ feature: 'volume', operation: 'set', value: 500 }));
});

test('brightness stays with the monitor', async () => {
  const { router, audio, calls } = setup();
  router.attach(audio);
  router.outputVolumeChanged(24, false);
  await router.request({ feature: 'brightness', operation: 'set', value: 30 });
  await router.step('brightness', 5);
  assert.deepEqual(calls.slice(1).map(([name]) => name), ['request', 'step']);
});

test('the volume belongs to the monitor again when it is in use, or when sync stops', async () => {
  for (const giveBack of [router => router.monitorVolumeChanged(20, false, true), router => router.detach(), router => router.useMonitor()]) {
    const { router, audio, changes } = setup();
    router.attach(audio);
    router.outputVolumeChanged(24, false);
    giveBack(router);
    giveBack(router);
    assert.deepEqual(changes, ['target', 'target']); // Once each way.
    assert.equal((await router.request({ operation: 'read' })).from, 'monitor');
  }
  const { router, audio, changes } = setup();
  router.attach(audio);
  router.detach();
  router.outputVolumeChanged(24, false); // A late reading.
  assert.deepEqual(changes, []);
});

test('a monitor change that ends late does not replace the volume of the new output', () => {
  const { router, audio, changes } = setup();
  router.attach(audio);
  router.monitorChanged('volume', { current: 40 });
  router.outputVolumeChanged(24, false);
  router.monitorChanged('volume', { current: 20 });
  router.monitorChanged('brightness', { current: 70 });
  assert.deepEqual(changes, [['volume', 40, undefined, undefined], 'target', ['brightness', 70, undefined, undefined]]);
});

test('a change that cannot be sent fails and keeps the old value', async () => {
  const { router, changes } = setup();
  router.attach({ setOutputVolume: () => false, setOutputMute: () => false });
  router.outputVolumeChanged(24, false);
  await assert.rejects(router.request({ feature: 'volume', operation: 'set', value: 60 }), /not ready/);
  await assert.rejects(router.request({ feature: 'volume', operation: 'mute' }), /not ready/);
  await assert.rejects(router.step('volume', 5), /not ready/);
  assert.deepEqual(await router.request({ operation: 'read' }), { current: 24, requested: null, muted: false, source: 'output' });
  assert.deepEqual(changes, ['target']);
});

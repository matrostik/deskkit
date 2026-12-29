const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createMacBackend } = require('../src/macos');

const listing = '[1] LG ULTRAWIDE (12345678-1234-1234-1234-123456789ABC)\n - Vendor:        7789 (0x1e6d)\n';
test('reads and targets only the identified LG display', async () => {
  const calls = [];
  const run = async args => {
    calls.push(args);
    if (args[0] === 'display' && args[1] === 'list') return listing;
    if (args.includes('max')) return '100\n';
    if (args.includes('get') && args.includes('mute')) return '2\n';
    if (args.includes('get')) return '54\n';
    return 'Writing 54\n';
  };
  const backend = createMacBackend(run);
  assert.deepEqual(await backend({ operation: 'read' }), { current: 54, maximum: 100, requested: null, muted: false });
  assert.ok(calls.some(args => args.includes('12345678-1234-1234-1234-123456789ABC')));
});
test('rejects ambiguous or missing LG displays before writing', async () => {
  const backend = createMacBackend(async () => listing + listing);
  await assert.rejects(backend({ operation: 'set', value: 20 }), /exactly one/i);
});
test('recognizes the specific model name as well as the generic LG name', async () => {
  const modelListing = listing.replace('LG ULTRAWIDE', 'LG 49WQ95C');
  const backend = createMacBackend(async args => args.includes('list') ? modelListing : args.includes('max') ? '100' : args.includes('mute') ? '2' : '40');
  assert.equal((await backend({ operation: 'read' })).current, 40);
});

const noDelay = async () => {};
function fakeMonitor(readings, maximums = [100]) {
  const calls = [];
  const queue = [...readings];
  const maxQueue = [...maximums];
  const run = async args => {
    calls.push(args);
    if (args[1] === 'list') return listing;
    if (args.includes('max')) return `${maxQueue.length > 1 ? maxQueue.shift() : maxQueue[0]}\n`;
    if (args.includes('get')) return `${queue.length > 1 ? queue.shift() : queue[0]}\n`;
    return 'Writing\n';
  };
  return { run, calls };
}

test('brightness uses the m1ddc luminance feature', async () => {
  const monitor = fakeMonitor([40]);
  const backend = createMacBackend(monitor.run, { delay: noDelay });
  assert.deepEqual(await backend({ feature: 'brightness', operation: 'set', value: 40 }), { current: 40, maximum: 100, requested: 40 });
  assert.ok(monitor.calls.some(args => args.join(' ') === 'display 12345678-1234-1234-1234-123456789ABC set luminance 40'));
  assert.ok(!monitor.calls.some(args => args.includes('volume')));
});

test('retries a glitched readback after a write until it settles', async () => {
  const monitor = fakeMonitor([28270, 0, 70]);
  const backend = createMacBackend(monitor.run, { delay: noDelay });
  const result = await backend({ feature: 'brightness', operation: 'set', value: 70 });
  assert.equal(result.current, 70);
});

test('re-sends a write the monitor dropped', async () => {
  const monitor = fakeMonitor([75, 75, 75, 75, 70]);
  const backend = createMacBackend(monitor.run, { delay: noDelay });
  const result = await backend({ feature: 'brightness', operation: 'set', value: 70 });
  assert.equal(result.current, 70);
  assert.equal(monitor.calls.filter(args => args.includes('set')).length, 2);
});

test('caches display ID, feature max, and unmuted state across steady-state volume writes and resets on error', async () => {
  let shouldFail = false;
  const calls = [];
  const backend = createMacBackend(async args => {
    calls.push(args);
    if (shouldFail) throw new Error('DDC communication failure');
    if (args[1] === 'list') return listing;
    if (args.includes('max')) return '100\n';
    if (args.includes('get') && args.includes('mute')) return '2\n';
    if (args.includes('set')) return 'Writing\n';
    return '45\n';
  }, { delay: noDelay });

  await backend({ feature: 'volume', operation: 'read' });
  calls.length = 0;

  assert.deepEqual(await backend({ feature: 'volume', operation: 'set', value: 45 }), { current: 45, maximum: 100, requested: 45, muted: false });
  assert.deepEqual(calls.map(args => args.slice(2)), [['set', 'volume', '45'], ['get', 'volume']]);

  shouldFail = true;
  await assert.rejects(backend({ feature: 'volume', operation: 'read' }), /DDC communication failure/);

  shouldFail = false;
  calls.length = 0;
  await backend({ feature: 'volume', operation: 'read' });
  assert.ok(calls.some(args => args[1] === 'list'));
  assert.ok(calls.some(args => args.includes('max')));
});

test('retries a glitched maximum reply', async () => {
  const monitor = fakeMonitor([75], [0, 100]);
  const backend = createMacBackend(monitor.run, { delay: noDelay });
  assert.equal((await backend({ feature: 'brightness', operation: 'read' })).maximum, 100);
});

test('reports a brightness readback that never settles', async () => {
  const monitor = fakeMonitor([28270]);
  const backend = createMacBackend(monitor.run, { delay: noDelay });
  await assert.rejects(backend({ feature: 'brightness', operation: 'set', value: 70 }), /Brightness was sent but readback is invalid/);
});

test('rejects a brightness range other than 0-100', async () => {
  const backend = createMacBackend(async args => args[1] === 'list' ? listing : args.includes('max') ? '255' : '80', { delay: noDelay });
  await assert.rejects(backend({ feature: 'brightness', operation: 'read' }), /unverified brightness range/);
});

test("contrast uses the m1ddc contrast feature", async () => {
  const monitor = fakeMonitor([65]);
  const backend = createMacBackend(monitor.run, { delay: noDelay });
  assert.deepEqual(await backend({ feature: "contrast", operation: "set", value: 65 }), { current: 65, maximum: 100, requested: 65 });
  assert.ok(monitor.calls.some(args => args.join(" ") === "display 12345678-1234-1234-1234-123456789ABC set contrast 65"));
  assert.ok(!monitor.calls.some(args => args.includes("volume")));
});

test('volume reads report mute state and fall back to null when mute read fails', async () => {
  const mutedBackend = createMacBackend(
    async args => args[1] === 'list' ? listing : args.includes('max') ? '100' : args.includes('mute') ? '1' : '30',
    { delay: noDelay }
  );
  assert.deepEqual(await mutedBackend({ feature: 'volume', operation: 'read' }), { current: 30, maximum: 100, requested: null, muted: true });

  const logs = [];
  const unavailableMute = createMacBackend(async args => {
    if (args[1] === 'list') return listing;
    if (args.includes('mute')) throw new Error('DDC communication failure');
    return args.includes('max') ? '100' : '30';
  }, { delay: noDelay, logError: (...parts) => logs.push(parts.join(' ')) });
  assert.deepEqual(await unavailableMute({ feature: 'volume', operation: 'read' }), { current: 30, maximum: 100, requested: null, muted: null });
  assert.match(logs[0], /DDC communication failure/);
});

test('mute and unmute send VCP 0x8D via m1ddc and confirm readback', async () => {
  const calls = [];
  let muteState = 2;
  const backend = createMacBackend(async args => {
    calls.push(args);
    if (args[1] === 'list') return listing;
    if (args.includes('max')) return '100\n';
    if (args.includes('set') && args.includes('mute')) {
      muteState = Number(args[4]);
      return `Writing ${muteState}\n`;
    }
    if (args.includes('get') && args.includes('mute')) return `${muteState}\n`;
    return '35\n';
  }, { delay: noDelay });

  assert.deepEqual(await backend({ feature: 'volume', operation: 'mute' }), { current: 35, maximum: 100, requested: null, muted: true });
  assert.ok(calls.some(args => args.join(' ') === 'display 12345678-1234-1234-1234-123456789ABC set mute 1'));

  assert.deepEqual(await backend({ feature: 'volume', operation: 'unmute' }), { current: 35, maximum: 100, requested: null, muted: false });
  assert.ok(calls.some(args => args.join(' ') === 'display 12345678-1234-1234-1234-123456789ABC set mute 2'));
});

test('mute skips writing when already muted, retries a dropped write, and fails when unconfirmed or unavailable', async () => {
  const skipCalls = [];
  const alreadyMuted = createMacBackend(async args => {
    skipCalls.push(args);
    if (args[1] === 'list') return listing;
    if (args.includes('max')) return '100';
    if (args.includes('mute')) return '1';
    return '25';
  }, { delay: noDelay });
  assert.equal((await alreadyMuted({ feature: 'volume', operation: 'mute' })).muted, true);
  assert.equal(skipCalls.filter(args => args.includes('set')).length, 0);

  const retryReads = [2, 2, 2, 2, 2, 1];
  const retryCalls = [];
  const droppedMute = createMacBackend(async args => {
    retryCalls.push(args);
    if (args[1] === 'list') return listing;
    if (args.includes('max')) return '100';
    if (args.includes('set') && args.includes('mute')) return 'Writing 1\n';
    if (args.includes('get') && args.includes('mute')) return `${retryReads.length > 1 ? retryReads.shift() : retryReads[0]}\n`;
    return '25';
  }, { delay: noDelay });
  assert.equal((await droppedMute({ feature: 'volume', operation: 'mute' })).muted, true);
  assert.equal(retryCalls.filter(args => args.includes('set') && args.includes('mute')).length, 2);

  const unconfirmedMute = createMacBackend(async args => {
    if (args[1] === 'list') return listing;
    if (args.includes('max')) return '100';
    if (args.includes('set')) return 'Writing 1\n';
    if (args.includes('mute')) return '2\n';
    return '25';
  }, { delay: noDelay });
  await assert.rejects(unconfirmedMute({ feature: 'volume', operation: 'mute' }), /Mute was sent but could not be confirmed/);

  const unavailableMute = createMacBackend(async args => {
    if (args[1] === 'list') return listing;
    if (args.includes('max')) return '100';
    if (args.includes('mute')) return '0\n';
    return '25';
  }, { delay: noDelay });
  await assert.rejects(unavailableMute({ feature: 'volume', operation: 'mute' }), /Monitor mute is unavailable/);
});

test('mute read failure preserves the underlying helper error as cause on explicit mute requests', async () => {
  const transportError = new Error('DDC communication failure');
  const backend = createMacBackend(async args => {
    if (args[1] === 'list') return listing;
    if (args.includes('max')) return '100';
    if (args.includes('mute')) throw transportError;
    return '25';
  }, { delay: noDelay });

  await assert.rejects(
    backend({ feature: 'volume', operation: 'mute' }),
    error => error.message === 'Monitor mute is unavailable' && error.cause === transportError
  );
});

test('expires cached mute and display checks after TTL and clears cache on input switch', async () => {
  let clock = 1000;
  let muteState = 2;
  let currentListing = listing;
  const calls = [];
  const backend = createMacBackend(async args => {
    calls.push(args);
    if (args[1] === 'list') return currentListing;
    if (args.includes('max')) return '100\n';
    if (args.includes('get') && args.includes('mute')) return `${muteState}\n`;
    if (args.includes('set')) return 'Writing\n';
    if (args.includes('input')) return '15\n';
    return '40\n';
  }, { delay: noDelay, now: () => clock });

  await backend({ feature: 'volume', operation: 'read' });

  // External mute change is picked up once mute TTL expires.
  muteState = 1;
  clock += 5000;
  calls.length = 0;
  const afterMuteTtl = await backend({ feature: 'volume', operation: 'set', value: 40 });
  assert.equal(afterMuteTtl.muted, true);
  assert.ok(calls.some(args => args.includes('get') && args.includes('mute')));

  // Input switch resets the cache even when it succeeds (or stops answering).
  muteState = 2;
  await backend({ feature: 'volume', operation: 'read' });
  await backend({ feature: 'input', operation: 'set', value: 17 });
  muteState = 1;
  calls.length = 0;
  const afterInputSwitch = await backend({ feature: 'volume', operation: 'set', value: 40 });
  assert.equal(afterInputSwitch.muted, true);
  assert.ok(calls.some(args => args[1] === 'list'));
  assert.ok(calls.some(args => args.includes('get') && args.includes('mute')));

  // Second matching LG display is rejected once display TTL expires.
  currentListing = listing + listing;
  clock += 10000;
  await assert.rejects(backend({ feature: 'volume', operation: 'set', value: 40 }), /exactly one/i);
});

test('changing display UUID resets cached mute state and unsupported mute is cached during volume sets', async () => {
  let clock = 1000;
  let currentListing = listing;
  let muteReply = '2';
  const calls = [];
  const backend = createMacBackend(async args => {
    calls.push(args);
    if (args[1] === 'list') return currentListing;
    if (args.includes('max')) return '100\n';
    if (args.includes('get') && args.includes('mute')) return `${muteReply}\n`;
    if (args.includes('set')) return 'Writing\n';
    return '40\n';
  }, { delay: noDelay, now: () => clock });

  await backend({ feature: 'volume', operation: 'read' });
  // Refresh mute at t=9000 so mute TTL (5s) is still fresh when display TTL (10s) expires at t=11000.
  clock = 9000;
  await backend({ feature: 'volume', operation: 'read' });

  clock = 11000;
  currentListing = listing.replace('12345678-1234-1234-1234-123456789ABC', '87654321-4321-4321-4321-CBA987654321');
  muteReply = '1';
  calls.length = 0;
  const swapped = await backend({ feature: 'volume', operation: 'set', value: 40 });
  assert.equal(swapped.muted, true);
  assert.ok(calls.some(args => args.includes('get') && args.includes('mute')));

  // Unsupported mute (null) is cached within MUTE_CACHE_TTL_MS so volume set does not re-probe.
  muteReply = '0';
  await backend({ feature: 'volume', operation: 'read' });
  calls.length = 0;
  const unsupportedSet = await backend({ feature: 'volume', operation: 'set', value: 45 });
  assert.equal(unsupportedSet.muted, null);
  assert.ok(!calls.some(args => args.includes('mute')));
});

test('the adapter itself refuses power without running the helper', async () => {
  const calls = [];
  const backend = createMacBackend(async args => { calls.push(args); return ''; });
  await assert.rejects(backend({ feature: 'power', operation: 'set', value: 4 }), /not supported/);
  assert.deepEqual(calls, []);
});

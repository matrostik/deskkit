const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createAudioDevices, listDevices, customizeDevice, windowsName } = require('../src/audio-devices');

const output = (id, adapter = 'HyperX', extra = {}) => ({ id, kind: 'output', name: 'Speakers', adapter, isDefault: false, ...extra });
const saved = (id, adapter = 'HyperX', extra = {}) => ({ id, kind: 'output', name: 'Speakers', adapter, label: '', shortcut: 'Alt+1', ...extra });
const summary = devices => devices.map(({ id, savedId, connected }) => [id, savedId, connected]);

test('names come from Windows, without the number it adds to a reconnected device', () => {
  assert.equal(windowsName({ name: 'Speakers', adapter: '2- HyperX' }), 'Speakers (HyperX)');
  assert.equal(windowsName({ name: 'Speakers', adapter: null }), 'Speakers');
  assert.equal(windowsName({ name: null, adapter: 'HyperX' }), 'HyperX');
  assert.equal(windowsName({ name: null, adapter: null }), 'Unknown device');
});

test('a saved device is found by id, or by name once Windows has given it a new id', () => {
  assert.deepEqual(summary(listDevices([saved('a')], [output('a')])), [['a', 'a', true]]);
  assert.deepEqual(summary(listDevices([saved('old')], [output('new', '2- HyperX')])), [['new', 'old', true]]);
});

test('a name is not enough when it could mean another device', () => {
  const twins = [output('new1'), output('new2')];
  assert.deepEqual(summary(listDevices([saved('old')], twins)), [['new1', null, true], ['new2', null, true], ['old', 'old', false]]);
  assert.deepEqual(summary(listDevices([saved('old1'), saved('old2')], [output('new')])), [['new', null, true], ['old1', 'old1', false], ['old2', 'old2', false]]);
  // The connected one already belongs to a saved device.
  assert.deepEqual(summary(listDevices([saved('a'), saved('old')], [output('a')])), [['a', 'a', true], ['old', 'old', false]]);
  // A microphone never stands in for an output.
  assert.deepEqual(summary(listDevices([saved('old')], [output('mic', 'HyperX', { kind: 'microphone' })])), [['mic', null, true], ['old', 'old', false]]);
});

test('a device without a name is found by its adapter, but not one without either', () => {
  const nameless = adapter => ({ id: 'new', kind: 'output', name: null, adapter, isDefault: false });
  assert.deepEqual(summary(listDevices([saved('old', 'HyperX', { name: '' })], [nameless('2- HyperX')])), [['new', 'old', true]]);
  assert.deepEqual(summary(listDevices([saved('old', '', { name: '' })], [nameless(null)])), [['new', null, true], ['old', 'old', false]]);
});

test('a disconnected device is listed only if it has a shortcut, and is never the one in use', () => {
  const devices = listDevices([saved('a', 'HyperX', { isDefault: true }), saved('b', 'Yamaha', { shortcut: '', label: 'Soundbar' })], []);
  assert.deepEqual(devices.map(({ id, connected, isDefault }) => [id, connected, isDefault]), [['a', false, false]]);
});

test('customizing keeps the other value, follows a new id, and forgets a device with nothing left', () => {
  const first = customizeDevice([], [output('a')], 'a', { label: 'Headset' });
  assert.deepEqual(first, [{ id: 'a', kind: 'output', name: 'Speakers', adapter: 'HyperX', label: 'Headset', shortcut: '' }]);
  const moved = customizeDevice(first, [output('b', '2- HyperX')], 'b', { shortcut: 'Alt+1' });
  assert.deepEqual(moved.map(({ id, label, shortcut }) => [id, label, shortcut]), [['b', 'Headset', 'Alt+1']]);
  assert.deepEqual(customizeDevice([saved('a')], [], 'a', { shortcut: '' }), []);
  assert.throws(() => customizeDevice([], [], 'gone', { label: 'x' }), /no longer available/);
});

// The helper with a fake process and timers that only run when called.
function setup(platform = 'win32') {
  const helpers = [];
  const timers = new Map();
  let changes = 0;
  const audio = createAudioDevices({
    platform,
    start() {
      const helper = Object.assign(new EventEmitter(), {
        stdout: new EventEmitter(),
        stderr: new EventEmitter(),
        stdin: Object.assign(new EventEmitter(), { writable: true, lines: [], write(line) { this.lines.push(line.trim()); } }),
        kill() {}
      });
      helpers.push(helper);
      return helper;
    },
    onChange: () => { changes += 1; },
    logError() {},
    setTimer(callback) { const id = Symbol('timer'); timers.set(id, callback); return id; },
    clearTimer: id => timers.delete(id),
    now: () => 0
  });
  const say = message => helpers.at(-1).stdout.emit('data', `${JSON.stringify(message)}\n`);
  return { audio, helpers, timers, say, changes: () => changes, ready: () => say({ type: 'state', state: 'ready', devices: [output('a')] }) };
}

test('reports the devices, leaving out anything malformed', () => {
  const s = setup();
  assert.deepEqual(s.audio.status(), { state: 'off', error: null, devices: [] });
  s.audio.start();
  s.say({ type: 'state', state: 'ready', devices: [output('a'), null, { id: 5, kind: 'output' }, { id: 'x', kind: 'toString' }] });
  assert.deepEqual(s.audio.status(), { state: 'ready', error: null, devices: [output('a')] });
  const before = s.changes();
  s.say({ type: 'state', state: 'ready', devices: [output('a')] });
  assert.equal(s.changes(), before); // Nothing new.
});

test('a switch ends with the answer to its own request', async () => {
  const s = setup();
  s.audio.start();
  s.ready();
  const first = s.audio.switchTo('a');
  const second = s.audio.switchTo('a');
  assert.deepEqual(s.helpers[0].stdin.lines, ['LIST', 'SWITCH 1 a', 'SWITCH 2 a']);
  s.say({ type: 'switched', request: 2, ok: false });
  s.say({ type: 'switched', request: 1, ok: true });
  s.say({ type: 'switched', request: 9, ok: true });
  await first;
  await assert.rejects(second, /could not switch/);
  assert.equal(s.timers.size, 0);
});

test('a switch fails when it cannot be sent, is not answered, or the helper stops', async () => {
  const s = setup();
  await assert.rejects(s.audio.switchTo('a'), /still loading/);
  s.audio.start();
  s.ready();
  await assert.rejects(s.audio.switchTo('missing'), /not connected/);

  const unanswered = s.audio.switchTo('a');
  [...s.timers.values()].at(-1)();
  await assert.rejects(unanswered, /did not answer/);

  const crashed = s.audio.switchTo('a');
  s.helpers[0].emit('close', 1);
  await assert.rejects(crashed, /interrupted/);

  [...s.timers.values()].at(-1)(); // The restart.
  s.ready();
  const stopped = s.audio.switchTo('a');
  s.audio.stop();
  await assert.rejects(stopped, /interrupted/);
});

test('other platforms do not start a helper', () => {
  const s = setup('darwin');
  s.audio.start();
  assert.equal(s.audio.supported, false);
  assert.equal(s.helpers.length, 0);
});

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createWinKeyLock } = require('../src/win-key-lock');

const START_TIMEOUT_MS = 20000;
const ON = { enabled: true, keys: 'left', when: 'fullscreen' };

// A lock over fake helper processes, with time under the test's control.
function setup({ platform = 'win32', startError = null } = {}) {
  const helpers = [];
  const allTimers = [];
  const changes = [];
  const logged = [];
  let time = 0;
  const lock = createWinKeyLock({
    platform,
    start() {
      if (startError) throw startError;
      const helper = Object.assign(new EventEmitter(), {
        stdout: new EventEmitter(),
        stderr: new EventEmitter(),
        stdin: Object.assign(new EventEmitter(), { writable: true, lines: [], write(line) { this.lines.push(line); } }),
        killed: false,
        kill() { this.killed = true; }
      });
      helpers.push(helper);
      return helper;
    },
    onChange: status => changes.push(status.state),
    logError: (_context, reason) => logged.push(reason),
    setTimer: (callback, delay) => allTimers.push({ callback, delay }),
    clearTimer: id => { allTimers[id - 1].cleared = true; },
    now: () => time
  });
  return {
    lock, helpers, changes, logged,
    // Restart timers and start deadlines, told apart by their delay.
    get timers() { return allTimers.filter(timer => timer.delay !== START_TIMEOUT_MS); },
    get deadlines() { return allTimers.filter(timer => timer.delay === START_TIMEOUT_MS); },
    advance: ms => { time += ms; },
    say: (helper, message) => helper.stdout.emit('data', `${JSON.stringify(message)}\r\n`)
  };
}

test('turning the lock on starts one helper and reports what it says', () => {
  const { lock, helpers, changes, say } = setup();
  lock.apply(ON);
  assert.deepEqual(helpers[0].stdin.lines, ['CONFIG left fullscreen\n']);
  say(helpers[0], { type: 'state', state: 'armed' });
  say(helpers[0], { type: 'state', state: 'blocking' });
  assert.deepEqual(changes, ['starting', 'armed', 'blocking']);
});

test('changing the keys reconfigures the running helper', () => {
  const { lock, helpers } = setup();
  lock.apply(ON);
  lock.apply({ enabled: true, keys: 'both', when: 'always' });
  assert.equal(helpers.length, 1);
  assert.equal(helpers[0].stdin.lines.at(-1), 'CONFIG both always\n');
});

test('turning the lock off stops the helper and ignores anything it says later', () => {
  const ui = setup();
  const { lock, helpers, say } = ui;
  lock.apply(ON);
  lock.apply({ ...ON, enabled: false });
  assert.equal(helpers[0].killed, true);
  say(helpers[0], { type: 'state', state: 'blocking' });
  helpers[0].emit('close', null);
  assert.deepEqual(lock.status(), { state: 'off', error: null });
  assert.equal(ui.timers.length, 0);
});

test('output split across chunks, noise and unknown states are handled', () => {
  const { lock, helpers, changes } = setup();
  lock.apply(ON);
  helpers[0].stdout.emit('data', 'WARNING\r\nnull\r\n{"type":"state","state":"other"}\r\n{"type":"state",');
  helpers[0].stdout.emit('data', '"state":"armed"}\r\n');
  assert.deepEqual(changes, ['starting', 'armed']);
});

test('a crashing helper is restarted a few times, then reported', () => {
  const ui = setup();
  const { lock, helpers } = ui;
  lock.apply(ON);
  for (const delay of [1000, 2000, 4000]) {
    helpers.at(-1).emit('error', new Error('boom'));
    helpers.at(-1).emit('close', 1); // The same failure must count once.
    assert.equal(lock.status().state, 'starting');
    assert.equal(ui.timers.at(-1).delay, delay);
    ui.timers.at(-1).callback();
  }
  helpers.at(-1).emit('close', 1);
  assert.equal(lock.status().state, 'error');
  assert.match(lock.status().error, /Turn it off and on/);
  assert.equal(ui.timers.length, 3);

  lock.apply({ ...ON, enabled: false });
  lock.apply(ON);
  assert.equal(lock.status().state, 'starting');
  assert.equal(helpers.length, 5);
});

test('a crash after a long healthy run starts the retries afresh', () => {
  const ui = setup();
  const { lock, helpers, advance } = ui;
  lock.apply(ON);
  helpers[0].emit('close', 1);
  ui.timers[0].callback();
  advance(60000);
  helpers[1].emit('close', 1);
  assert.equal(ui.timers[1].delay, 1000);
});

test('turning the lock off cancels a pending restart', () => {
  const ui = setup();
  const { lock, helpers } = ui;
  lock.apply(ON);
  helpers[0].emit('close', 1);
  lock.stop();
  assert.equal(ui.timers[0].cleared, true);
  assert.equal(lock.status().state, 'off');
});

test('a helper that cannot be started is retried rather than thrown', () => {
  const ui = setup({ startError: new Error('ENOENT') });
  const { lock } = ui;
  lock.apply(ON);
  assert.equal(lock.status().state, 'starting');
  assert.equal(ui.timers.length, 1);
});

test('other platforms never start a helper', () => {
  const { lock, helpers } = setup({ platform: 'darwin' });
  lock.apply(ON);
  assert.equal(lock.supported, false);
  assert.equal(helpers.length, 0);
  assert.equal(lock.status().state, 'off');
});

test('a helper that never answers is stopped and retried', () => {
  const ui = setup();
  ui.lock.apply(ON);
  ui.deadlines[0].callback();
  ui.helpers[0].emit('close', null);
  assert.equal(ui.helpers[0].killed, true);
  assert.deepEqual(ui.logged, ['did not start in time']);
  assert.deepEqual(ui.timers.map(timer => timer.delay), [1000]);
});

test('the start deadline ends with the first state or when the lock is turned off', () => {
  const ui = setup();
  ui.lock.apply(ON);
  ui.say(ui.helpers[0], { type: 'state', state: 'armed' });
  assert.equal(ui.deadlines[0].cleared, true);
  ui.lock.stop();
  ui.lock.apply(ON);
  ui.lock.stop();
  assert.equal(ui.deadlines[1].cleared, true);
});

test('the reason a helper gives is logged even when it arrives after the process exits', () => {
  const ui = setup();
  ui.lock.apply(ON);
  ui.helpers[0].emit('exit', 1);
  ui.say(ui.helpers[0], { type: 'error', message: 'Windows refused the keyboard hook (error 5).' });
  ui.helpers[0].emit('close', 1);
  assert.deepEqual(ui.logged, ['Windows refused the keyboard hook (error 5).']);
});

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createWindowsHelper } = require('../src/windows-helper');

// Crashes, restarts and deadlines are covered through win-key-lock.test.js.
function setup(options = {}) {
  const helpers = [];
  const changes = [];
  const logged = [];
  const timers = [];
  const feature = createWindowsHelper({
    name: 'Test feature',
    script: 'test.ps1',
    states: ['ready'],
    platform: 'win32',
    start() {
      const helper = Object.assign(new EventEmitter(), {
        stdout: new EventEmitter(),
        stderr: new EventEmitter(),
        stdin: Object.assign(new EventEmitter(), { writable: true, lines: [], write(line) { this.lines.push(line); } }),
        kill() {}
      });
      helpers.push(helper);
      return helper;
    },
    onChange: status => changes.push(status),
    logError: (...parts) => logged.push(parts.join(' ')),
    setTimer: callback => timers.push(callback),
    clearTimer() {},
    ...options
  });
  return { feature, helpers, changes, logged, timers };
}

test('the given line is sent as is, and only the listed states are accepted', () => {
  const { feature, helpers, changes } = setup();
  feature.apply(true, 'CONFIG a');
  feature.apply(true, 'CONFIG b');
  assert.deepEqual(helpers[0].stdin.lines, ['CONFIG a\n', 'CONFIG b\n']);
  helpers[0].stdout.emit('data', '{"type":"state","state":"armed"}\n{"type":"state","state":"ready"}\n');
  assert.deepEqual(changes.map(status => status.state), ['starting', 'ready']);
});

test('a restarted helper gets the latest line', () => {
  const { feature, helpers, timers } = setup();
  feature.apply(true, 'CONFIG a');
  feature.apply(true, 'CONFIG b');
  helpers[0].emit('close', 1);
  timers.at(-1)();
  assert.deepEqual(helpers[1].stdin.lines, ['CONFIG b\n']);
});

test('problems are logged under the feature name', () => {
  const { feature, helpers, logged } = setup();
  feature.apply(true, 'CONFIG a');
  helpers[0].stderr.emit('data', 'oops\n');
  helpers[0].stdin.emit('error', new Error('EPIPE'));
  helpers[0].emit('close', 1);
  assert.deepEqual(logged, [
    'Test feature helper: oops',
    'Could not reach the Test feature helper: EPIPE',
    'Test feature helper failed: exited with code 1'
  ]);
});

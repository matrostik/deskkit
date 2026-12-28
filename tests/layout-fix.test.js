const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createLayoutFix } = require('../src/layout-fix');

const ON = { enabled: true, automatic: true, pauseFullscreen: true, hotkey: 'pause', excludedLanguages: ['he'], pausedApps: ['Код.exe'] };
const LANGUAGES = [{ tag: 'en', name: 'English', hasDictionary: true }];

// Crashes, restarts and deadlines are covered through win-key-lock.test.js.
function setup(platform = 'win32') {
  const helpers = [];
  const changes = [];
  const fix = createLayoutFix({
    platform,
    start() {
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
    onChange: status => changes.push(status),
    logError() {},
    setTimer: () => 1,
    clearTimer() {}
  });
  const say = message => helpers[0].stdout.emit('data', `${JSON.stringify(message)}\n`);
  return { fix, helpers, changes, say };
}

test('the helper gets its settings as ASCII JSON, without the main switch', () => {
  const { fix, helpers } = setup();
  fix.apply(ON);
  const [line] = helpers[0].stdin.lines;
  assert.match(line, /^CONFIG [\x20-\x7e]+\n$/);
  const { enabled, ...config } = ON;
  assert.deepEqual(JSON.parse(line.slice('CONFIG '.length)), config);
});

test('status has the app and languages while the helper reports them', () => {
  const { fix, changes, say } = setup();
  fix.apply(ON);
  say({ type: 'state', state: 'active', app: '', languages: LANGUAGES });
  say({ type: 'state', state: 'active', app: '', languages: LANGUAGES });
  say({ type: 'state', state: 'paused', app: 'Code.exe', languages: LANGUAGES });
  assert.deepEqual(changes, [
    { state: 'starting', error: null },
    { state: 'active', error: null, app: '', languages: LANGUAGES },
    { state: 'paused', error: null, app: 'Code.exe', languages: LANGUAGES }
  ]);
  say({ type: 'state', state: 'active' });
  assert.deepEqual(fix.status(), { state: 'active', error: null, app: '', languages: [] });
  fix.stop();
  assert.deepEqual(fix.status(), { state: 'off', error: null });
});

test('turning it off stops the helper, and other platforms never start one', () => {
  const { fix, helpers } = setup();
  fix.apply(ON);
  fix.apply({ ...ON, enabled: false });
  assert.equal(helpers[0].killed, true);

  const linux = setup('linux');
  linux.fix.apply(ON);
  assert.equal(linux.fix.supported, false);
  assert.equal(linux.helpers.length, 0);
});

test('macOS: runs the same way, and reports when it waits for Accessibility', () => {
  const { fix, helpers, changes, say } = setup('darwin');
  assert.equal(fix.supported, true);
  fix.apply({ ...ON, hotkey: 'ctrl-shift-space', pausedApps: ['Terminal'] });
  assert.equal(helpers.length, 1);
  say({ type: 'state', state: 'blocked', app: '', languages: [] });
  say({ type: 'state', state: 'active', app: '', languages: LANGUAGES });
  assert.deepEqual(changes.map(status => status.state), ['starting', 'blocked', 'active']);
});

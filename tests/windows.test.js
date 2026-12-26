const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createWindowsBackend } = require('../src/windows');

function backendReplying(err, stdout = '', stderr = '') {
  const calls = [];
  const backend = createWindowsBackend({ run: (_file, args, _options, done) => { calls.push(args); done(err, stdout, stderr); } });
  return { backend, calls };
}

test('passes the command to the helper and returns its JSON', async () => {
  const { backend, calls } = backendReplying(null, '{"current":40,"muted":false}\n');
  assert.deepEqual(await backend({ feature: 'contrast', operation: 'set', value: 40 }), { current: 40, muted: false });
  assert.deepEqual(calls[0].slice(-6), ['-Operation', 'set', '-Feature', 'contrast', '-Percent', '40']);
});

test('reports helper errors, timeouts and unreadable output', async () => {
  const read = { feature: 'volume', operation: 'read' };
  await assert.rejects(backendReplying(new Error('exit 1'), '', 'Volume read failed').backend(read), /Volume read failed/);
  await assert.rejects(backendReplying(Object.assign(new Error('x'), { killed: true })).backend(read), /did not respond in time/);
  await assert.rejects(backendReplying(null, 'oops').backend(read), /Invalid monitor response/);
});

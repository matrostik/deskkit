const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

function loadBridge() {
  const calls = [];
  let bridge;
  const electron = {
    contextBridge: { exposeInMainWorld: (_name, value) => { bridge = value; } },
    ipcRenderer: { invoke: async (channel, payload) => { calls.push([channel, payload?.operation]); }, on() {} }
  };
  vm.runInNewContext(fs.readFileSync(require.resolve('../src/preload'), 'utf8'), {
    require: () => electron, process: { platform: 'win32' }
  });
  return { bridge, calls };
}

test('mute bridge takes the wanted state and sends the matching operation', async () => {
  const { bridge, calls } = loadBridge();
  await bridge.mute(true);
  await bridge.mute(false);
  assert.deepEqual(calls, [['volume', 'mute'], ['volume', 'unmute']]);
});

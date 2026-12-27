const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { loadBridge } = require('./helpers/bridge');

// Start the real main process against a fake Electron and return the IPC channels it handles.
async function mainChannels(t) {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'deskkit-bridge-'));
  t.after(() => fs.rmSync(userData, { recursive: true, force: true }));
  const channels = new Set();
  class BrowserWindow {
    webContents = { once() {}, send() {} };
    loadFile() {}
    isDestroyed() { return false; }
  }
  const electron = {
    app: { setAppUserModelId() {}, on() {}, whenReady: async () => {}, getPath: () => userData },
    ipcMain: { handle: channel => channels.add(channel) },
    Menu: { setApplicationMenu() {} },
    nativeTheme: { on() {} },
    BrowserWindow
  };
  vm.runInNewContext(fs.readFileSync(require.resolve('../src/main'), 'utf8'), {
    require: name => name === 'electron' ? electron
      : require(name.startsWith('.') ? path.join('../src', name) : name),
    // The smoke-test flag skips OS sync and shortcuts; an unsupported platform skips login items.
    process: { platform: 'linux', argv: ['--smoke-test'], env: {} }, __dirname: path.resolve('src'), console
  });
  await new Promise(resolve => setImmediate(resolve));
  return channels;
}

test('every bridge request has a handler in the main process', async t => {
  const handled = await mainChannels(t);
  const { monitor, calls } = loadBridge(Object.fromEntries([...handled].map(channel => [channel, () => null])));
  // Call everything except the on* subscriptions.
  const requests = target => Object.entries(target).flatMap(([name, value]) => {
    if (name.startsWith('on')) return [];
    if (typeof value === 'function') return [value(1)];
    return value && typeof value === 'object' ? requests(value) : [];
  });
  await Promise.all(requests(monitor));
  assert.deepEqual(new Set(calls.map(([channel]) => channel)), handled);
});

test('mute bridge takes the wanted state and sends the matching operation', async () => {
  const { monitor, calls } = loadBridge({ volume: () => ({ current: 50 }) });
  await monitor.mute(true);
  await monitor.mute(false);
  assert.deepEqual(calls, [['volume', { operation: 'mute' }], ['volume', { operation: 'unmute' }]]);
});

test('push subscriptions pass on the value without the Electron event', () => {
  const { monitor, push } = loadBridge();
  const seen = [];
  monitor.onChanged(value => seen.push(['volume', value]));
  monitor.brightness.onChanged(value => seen.push(['brightness', value]));
  monitor.contrast.onChanged(value => seen.push(['contrast', value]));
  monitor.onLayoutFixChanged(value => seen.push(['layout-fix', value]));
  monitor.onOpenSettings(section => seen.push(['open-settings', section]));
  for (const feature of ['volume', 'brightness', 'contrast']) push(`${feature}-changed`, { current: 10 });
  push('layout-fix-changed', { current: 10 });
  push('open-settings', 'monitorSettings');
  assert.deepEqual(seen.map(([feature, value]) => [feature, value?.current ?? value]), [['volume', 10], ['brightness', 10], ['contrast', 10], ['layout-fix', 10], ['open-settings', 'monitorSettings']]);
});

const fs = require('node:fs');
const vm = require('node:vm');

// Load the real preload script over a fake Electron IPC, so tests use the same bridge as the window.
// `handlers` maps a channel to (payload) => reply, like ipcMain.handle.
function loadBridge(handlers = {}, platform = 'win32') {
  const calls = [];
  const listeners = new Map();
  const exposed = {};
  const ipcRenderer = {
    async invoke(channel, payload) {
      calls.push([channel, structuredClone(payload)]);
      try {
        if (!handlers[channel]) throw new Error(`No handler registered for '${channel}'`);
        return structuredClone(await handlers[channel](structuredClone(payload)));
      } catch (error) {
        throw new Error(`Error invoking remote method '${channel}': ${error}`);
      }
    },
    on(channel, listener) { listeners.set(channel, [...(listeners.get(channel) || []), listener]); }
  };
  vm.runInNewContext(fs.readFileSync(require.resolve('../../src/preload'), 'utf8'), {
    require: name => {
      if (name !== 'electron') throw new Error(`Sandboxed preload cannot require ${name}`);
      return { contextBridge: { exposeInMainWorld: (key, value) => { exposed[key] = value; } }, ipcRenderer };
    },
    process: { platform }
  });
  return {
    monitor: exposed.monitor,
    calls,
    listeners,
    // Send a message from the main process to the window.
    push: (channel, payload) => (listeners.get(channel) || []).forEach(listener => listener({}, structuredClone(payload)))
  };
}

module.exports = { loadBridge };

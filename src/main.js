'use strict';
const { app, BrowserWindow, ipcMain, Tray, Menu, nativeImage, nativeTheme, globalShortcut, dialog, shell, clipboard } = require('electron');
const { execFile } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { FEATURES } = require('./operations');
const { createMacBackend } = require('./macos');
const { createWindowsBackend } = require('./windows');
const { createMonitorController } = require('./monitor-controller');
const { createOsAudioSync } = require('./sync');
const { createSettingsStore, DEFAULT_SHORTCUTS } = require('./settings');

const APP_NAME = 'Monitron';
if (process.platform === 'win32') {
  app.setAppUserModelId('local.monitron.app');
}

const SMOKE_TEST = process.argv.includes('--smoke-test');
const WINDOW_BACKGROUND = { dark: '#15171a', light: '#eceef1' };

let tray;
let window;
let quitting = false;
let osSync;
let settingsStore;
let registeredKeys = [];

function createBackend() {
  if (process.platform === 'win32') return createWindowsBackend();
  if (process.platform === 'darwin') {
    const binary = path.join(__dirname, '..', 'vendor', 'm1ddc', 'm1ddc');
    return createMacBackend(args => new Promise((resolve, reject) => execFile(binary, args, { timeout: 8000 }, (err, stdout, stderr) => err ? reject(new Error(stderr.trim() || stdout.trim() || 'Build the macOS helper with npm run build:mac')) : resolve(stdout))));
  }
  return async () => { throw new Error('Unsupported operating system.'); };
}

const monitor = createMonitorController({
  backend: createBackend(),
  onChange: (feature, result) => sendToWindow(`${feature}-changed`, result)
});

function sendToWindow(channel, payload) {
  if (window && !window.isDestroyed()) window.webContents.send(channel, payload);
}

function showWindow() {
  if (!window || window.isDestroyed()) return;
  window.show();
  window.focus();
}

// ---------------------------------------------------------------------------
// Theme
// ---------------------------------------------------------------------------

function applyTheme(theme) {
  nativeTheme.themeSource = theme;
  if (window && !window.isDestroyed()) window.setBackgroundColor(currentBackground());
}

function currentBackground() {
  return nativeTheme.shouldUseDarkColors ? WINDOW_BACKGROUND.dark : WINDOW_BACKGROUND.light;
}

// ---------------------------------------------------------------------------
// Launch at login
// ---------------------------------------------------------------------------

const loginItemSupported = () => process.platform === 'darwin' || process.platform === 'win32';

// Windows identifies login items by executable path + args, so the same options must be used to read and write.
function loginItemOptions() {
  if (process.platform !== 'win32') return {};
  if (process.env.PORTABLE_EXECUTABLE_FILE) return { path: process.env.PORTABLE_EXECUTABLE_FILE };
  if (process.defaultApp) return { path: process.execPath, args: [path.resolve(process.argv[1] || '.')] };
  return { path: process.execPath };
}

function readLoginItem() {
  if (!loginItemSupported()) return false;
  try {
    return app.getLoginItemSettings(loginItemOptions()).openAtLogin === true;
  } catch {
    return false;
  }
}

function applyLoginItem(enabled) {
  if (!loginItemSupported()) throw new Error('Launch at login is not supported on this platform.');
  app.setLoginItemSettings({ ...loginItemOptions(), openAtLogin: enabled });
}

// ---------------------------------------------------------------------------
// Global shortcuts
// ---------------------------------------------------------------------------

function getActiveShortcuts() {
  const custom = settingsStore ? settingsStore.get().shortcuts : DEFAULT_SHORTCUTS;
  const list = [
    [custom.volumeUp || DEFAULT_SHORTCUTS.volumeUp, 'volume', 1, 'shortcutVolumeStep'],
    [custom.volumeDown || DEFAULT_SHORTCUTS.volumeDown, 'volume', -1, 'shortcutVolumeStep'],
    [custom.brightnessUp || DEFAULT_SHORTCUTS.brightnessUp, 'brightness', 1, 'shortcutBrightnessStep'],
    [custom.brightnessDown || DEFAULT_SHORTCUTS.brightnessDown, 'brightness', -1, 'shortcutBrightnessStep']
  ];
  const fineList = [];
  for (const [key, feature, dir] of list) {
    const stepSetting = feature === 'brightness' ? 'brightnessStep' : 'volumeStep';
    const parts = key.split('+');
    if (!parts.map(p => p.toLowerCase()).includes('shift') && parts.length > 1) {
      const fineKey = [...parts.slice(0, -1), 'Shift', parts[parts.length - 1]].join('+');
      fineList.push([fineKey, feature, dir, stepSetting]);
    }
  }
  return [...list, ...fineList];
}

function unregisterShortcuts() {
  for (const key of registeredKeys) {
    try {
      globalShortcut.unregister(key);
    } catch {
      // ignore
    }
  }
  registeredKeys = [];
}

// Electron returns false for a key that is taken, but throws for an accelerator it cannot parse.
function tryRegister(key, callback) {
  try {
    return globalShortcut.register(key, callback);
  } catch (error) {
    console.error(`Invalid global shortcut "${key}":`, error.message);
    return false;
  }
}

// Presses merged into one burst reject with the same error object, so show each error only once.
const reportedErrors = new WeakSet();
function reportShortcutError(error) {
  if (error.discarded || reportedErrors.has(error)) return;
  reportedErrors.add(error);
  dialog.showErrorBox(APP_NAME, error.message);
}

function registerShortcuts() {
  unregisterShortcuts();
  const shortcuts = getActiveShortcuts();
  const newlyRegistered = [];
  const ok = shortcuts.every(([key, feature, direction, setting]) => {
    const registered = tryRegister(key, async () => {
      try {
        const step = direction * settingsStore.get()[setting];
        await monitor.step(feature, step);
      } catch (error) {
        reportShortcutError(error);
      }
    });
    if (registered) newlyRegistered.push(key);
    return registered;
  });
  if (!ok) {
    for (const key of newlyRegistered) {
      try { globalShortcut.unregister(key); } catch {}
    }
    registeredKeys = [];
    return false;
  }
  registeredKeys = newlyRegistered;
  return true;
}

// ---------------------------------------------------------------------------
// OS audio sync: keeps the monitor volume aligned with the OS volume
// ---------------------------------------------------------------------------

function applyMediaKey(direction) {
  monitor.mediaKey(direction, settingsStore.get().shortcutVolumeStep).catch(error => {
    if (!error.discarded) console.error('Keyboard volume key failed:', error.message);
  });
}

function startOsSync() {
  if (osSync) return;
  osSync = createOsAudioSync({
    onVolumeKey: applyMediaKey,
    onListenerError: message => {
      dialog.showMessageBox({
        type: 'info',
        message: 'Keyboard volume keys are blocked',
        detail: message,
        buttons: ['Open Settings', 'Later']
      }).then(({ response }) => {
        if (response === 0) shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility');
      }).catch(err => console.error('Could not show the accessibility prompt:', err.message));
    },
    onVolumeChange: monitor.osVolumeChanged
  });
  monitor.attachOsAudio(osSync);
}

function stopOsSync() {
  monitor.detachOsAudio();
  if (osSync) osSync.stop();
  osSync = null;
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

// Apply the side effects of changed settings. Returns the settings that actually took effect plus any error.
function applySettings(previous, next) {
  const errors = [];
  const corrections = {};

  if (previous.theme !== next.theme) applyTheme(next.theme);

  if (previous.launchAtLogin !== next.launchAtLogin) {
    try {
      applyLoginItem(next.launchAtLogin);
    } catch (error) {
      corrections.launchAtLogin = previous.launchAtLogin;
      errors.push(error.message);
    }
  }

  const shortcutsChanged = previous.shortcutsEnabled !== next.shortcutsEnabled ||
    JSON.stringify(previous.shortcuts) !== JSON.stringify(next.shortcuts);

  if (shortcutsChanged) {
    if (!next.shortcutsEnabled) unregisterShortcuts();
    else if (!registerShortcuts()) {
      errors.push('Could not register the global shortcuts. A shortcut may be invalid, used twice, or in use by another app.');
      // Go back to the shortcuts that worked; turn the feature off only if there are none.
      if (previous.shortcutsEnabled) {
        corrections.shortcuts = previous.shortcuts;
        settingsStore.update({ shortcuts: previous.shortcuts });
      }
      if (!previous.shortcutsEnabled || !registerShortcuts()) corrections.shortcutsEnabled = false;
    }
  }

  if (previous.syncOsVolume !== next.syncOsVolume) {
    if (next.syncOsVolume) startOsSync();
    else stopOsSync();
  }

  const settings = Object.keys(corrections).length ? settingsStore.update(corrections) : next;
  return { settings, error: errors.join(' ') || null };
}

function updateSettings(patch) {
  const previous = settingsStore.get();
  const next = settingsStore.update(patch);
  const outcome = applySettings(previous, next);
  buildTrayMenu();
  sendToWindow('settings-changed', outcome.settings);
  return outcome;
}

// Load persisted settings and apply them before the window is shown.
function initSettings() {
  settingsStore = createSettingsStore({ file: path.join(app.getPath('userData'), 'settings.json') });
  let settings = settingsStore.load();

  // The OS is the source of truth for login items: the user may have removed it in System Settings.
  const osLoginItem = readLoginItem();
  if (loginItemSupported() && osLoginItem !== settings.launchAtLogin) {
    settings = settingsStore.update({ launchAtLogin: osLoginItem });
  }

  applyTheme(settings.theme);

  if (!SMOKE_TEST) {
    if (settings.shortcutsEnabled && !registerShortcuts()) {
      settings = settingsStore.update({ shortcutsEnabled: false });
      console.error('Global shortcuts could not be registered at startup; disabled.');
    }
    if (settings.syncOsVolume) startOsSync();
  }
  return settings;
}

// ---------------------------------------------------------------------------
// Tray
// ---------------------------------------------------------------------------

function buildTrayMenu() {
  if (!tray) return;
  const settings = settingsStore.get();
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: `Show ${APP_NAME}`, click: showWindow },
    { label: 'Settings…', click: () => { showWindow(); sendToWindow('open-settings'); } },
    { type: 'separator' },
    {
      label: 'Global shortcuts',
      type: 'checkbox',
      checked: settings.shortcutsEnabled,
      click: item => {
        const { error } = updateSettings({ shortcutsEnabled: item.checked });
        if (error) dialog.showErrorBox(APP_NAME, error);
      }
    },
    {
      label: 'Sync with system volume',
      type: 'checkbox',
      checked: settings.syncOsVolume,
      click: item => updateSettings({ syncOsVolume: item.checked })
    },
    {
      label: 'Appearance',
      submenu: [['system', 'System'], ['light', 'Light'], ['dark', 'Dark']].map(([value, label]) => ({
        label,
        type: 'radio',
        checked: settings.theme === value,
        click: () => updateSettings({ theme: value })
      }))
    },
    { type: 'separator' },
    { label: 'Quit', click: () => { quitting = true; app.quit(); } }
  ]));
}

function appIconFile() {
  if (process.platform === 'win32' && fs.existsSync(path.join(__dirname, 'icon.ico'))) {
    return path.join(__dirname, 'icon.ico');
  }
  return path.join(__dirname, 'icon.png');
}

function applyDockIcon() {
  if (process.platform !== 'darwin' || !app.dock) return;
  const image = nativeImage.createFromPath(path.join(__dirname, 'icon.png'));
  if (!image.isEmpty()) app.dock.setIcon(image);
}

function createTray() {
  const trayIconPath = path.join(__dirname, 'tray-icon.png');
  const iconPath = fs.existsSync(trayIconPath) ? trayIconPath : path.join(__dirname, 'icon.png');
  const icon = nativeImage.createFromPath(iconPath).resize({ width: 16, height: 16 });
  tray = new Tray(icon);
  tray.setToolTip(APP_NAME);
  tray.on('click', () => { if (window.isVisible()) window.hide(); else showWindow(); });
  buildTrayMenu();
}

// ---------------------------------------------------------------------------
// App lifecycle
// ---------------------------------------------------------------------------

if (!SMOKE_TEST && !app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', showWindow);
  app.whenReady().then(start);
}

function start() {
  applyDockIcon();
  Menu.setApplicationMenu(null);
  const settings = initSettings();

  // Each channel pins its feature so the renderer cannot address the other one by mistake.
  for (const feature of FEATURES) {
    ipcMain.handle(feature, (_event, operation) => monitor.request({ ...operation, feature }));
  }

  ipcMain.handle('settings-get', () => ({
    settings: settingsStore.get(),
    capabilities: { launchAtLogin: loginItemSupported() }
  }));
  ipcMain.handle('settings-set', (_event, patch) => updateSettings(patch));

  ipcMain.handle('app-info', () => ({
    name: APP_NAME,
    version: app.getVersion(),
    electronVersion: process.versions.electron,
    chromeVersion: process.versions.chrome,
    nodeVersion: process.versions.node,
    platform: process.platform,
    arch: process.arch,
    backend: process.platform === 'win32'
      ? 'Windows DDC/CI (dxva2)'
      : (process.platform === 'darwin' ? 'macOS Apple Silicon (m1ddc)' : 'Unsupported'),
    targetDisplay: 'LG UltraWide 49WQ95C',
    userDataPath: app.getPath('userData')
  }));

  ipcMain.handle('open-user-data', async () => {
    try {
      await shell.openPath(app.getPath('userData'));
      return { success: true };
    } catch (error) {
      return { success: false, error: error.message };
    }
  });

  ipcMain.handle('copy-to-clipboard', (_event, text) => {
    clipboard.writeText(String(text || ''));
    return true;
  });

  window = new BrowserWindow({
    width: 400,
    height: 720,
    show: false,
    resizable: false,
    maximizable: false,
    fullscreenable: false,
    frame: false,
    icon: appIconFile(),
    backgroundColor: currentBackground(),
    title: APP_NAME,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });

  nativeTheme.on('updated', () => {
    if (!window.isDestroyed()) window.setBackgroundColor(currentBackground());
  });

  ipcMain.handle('window-minimize', () => {
    if (!window.isDestroyed()) window.minimize();
  });
  ipcMain.handle('window-close', () => {
    if (!quitting && !window.isDestroyed()) window.hide();
    else app.quit();
  });

  if (SMOKE_TEST) {
    window.webContents.once('did-finish-load', async () => {
      try {
        const result = await monitor.request({ operation: 'read' });
        if (!Number.isInteger(result.current)) throw new Error('Invalid volume result');
        console.log('Electron smoke test passed; monitor volume:', result.current);
        app.exit(0);
      } catch (error) {
        console.error(error.message);
        app.exit(1);
      }
    });
  } else {
    createTray();
    window.on('close', event => { if (!quitting) { event.preventDefault(); window.hide(); } });
    window.once('ready-to-show', () => { if (!settings.startHidden) showWindow(); });
  }

  window.loadFile(path.join(__dirname, 'index.html'));
}

app.on('before-quit', () => { quitting = true; });
app.on('window-all-closed', () => app.quit());
app.on('will-quit', () => {
  stopOsSync();
  globalShortcut.unregisterAll();
});

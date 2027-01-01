'use strict';
const { app, BrowserWindow, ipcMain, Tray, Menu, nativeImage, nativeTheme, globalShortcut, dialog, shell, clipboard } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { isDeepStrictEqual } = require('node:util');
const { FEATURES } = require('./operations');
const { createMonitorBackend } = require('./backend');
const { createMonitorController } = require('./monitor-controller');
const { createVolumeRouter } = require('./volume-router');
const { createOsAudioSync } = require('./sync');
const { createShortcuts } = require('./shortcuts');
const { acceleratorId } = require('./shortcut-bindings');
const { createWinKeyLock } = require('./win-key-lock');
const { createLayoutFix } = require('./layout-fix');
const { createDeviceShortcuts } = require('./device-shortcuts');
const { KIND_LABELS, createAudioDevices, listDevices, customizeDevice } = require('./audio-devices');
const { MAX_DEVICE_LABEL, createSettingsStore, migrateLegacySettings, validatePatch } = require('./settings');

const APP_NAME = 'DeskKit';
const APP_ID = 'local.deskkit.app';
const APP_REPOSITORY = 'https://github.com/matrostik/deskkit';
const IS_MAC = process.platform === 'darwin';
const LEGACY_APP_NAMES = ['Monitron', 'monitron'];
if (process.platform === 'win32') {
  app.setAppUserModelId(APP_ID);
}

const SMOKE_TEST = process.argv.includes('--smoke-test');
const WINDOW_BACKGROUND = { dark: '#15171a', light: '#eceef1' };

let tray;
let window;
let quitting = false;
let osSync;
let settingsStore;

const backend = createMonitorBackend();
const monitor = createMonitorController({
  backend: backend.execute,
  onChange: (feature, result) => volumeRouter.monitorChanged(feature, result)
});
const volumeRouter = createVolumeRouter({
  monitor,
  onChange: reportLevel,
  onTargetChange: () => sendToWindow('volume-target-changed')
});

function reportLevel(feature, result) {
  sendToWindow(`${feature}-changed`, result);
}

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

// Presses merged into one burst reject with the same error object, so show each error only once.
const reportedErrors = new WeakSet();
function reportShortcutError(error) {
  if (error.discarded || reportedErrors.has(error)) return;
  reportedErrors.add(error);
  dialog.showErrorBox(APP_NAME, error.message);
}

const shortcuts = createShortcuts({
  registrar: globalShortcut,
  onPress: async ({ feature, direction, fine }) => {
    const settings = settingsStore.get();
    const size = feature === 'brightness'
      ? (fine ? settings.brightnessStep : settings.shortcutBrightnessStep)
      : (fine ? settings.volumeStep : settings.shortcutVolumeStep);
    try {
      await volumeRouter.step(feature, direction * size);
    } catch (error) {
      reportShortcutError(error);
    }
  }
});

// ---------------------------------------------------------------------------
// Audio devices
// ---------------------------------------------------------------------------

const SOUND_SETTINGS_URL = 'ms-settings:sound';

const audioDevices = createAudioDevices({ onChange: showAudioDevices });
const deviceShortcuts = createDeviceShortcuts({
  registrar: globalShortcut,
  levelShortcuts: shortcuts,
  onPress: ids => switchFromShortcut(ids).catch(error => console.error('Audio device shortcut failed:', error.message))
});

// The devices as the window and tray show them.
function audioDeviceState() {
  const { state, error, devices } = audioDevices.status();
  const shown = listDevices(settingsStore.get().audioDevices, devices);
  return { state, error, maxNameLength: MAX_DEVICE_LABEL, devices: shown.map(device => ({ ...device, shortcutFailed: deviceShortcuts.isUnavailable(device.savedId) })) };
}

function showAudioDevices() {
  buildTrayMenu();
  sendToWindow('audio-devices-changed', audioDeviceState());
}

async function switchAndDescribe({ id, kind, name, connected }) {
  if (!connected) return { ok: false, text: `${name} is not connected` };
  try {
    await audioDevices.switchTo(id);
    return { ok: true, text: `${KIND_LABELS[kind]}: ${name}` };
  } catch (error) {
    return { ok: false, text: `${name}: ${error.message}` };
  }
}

// A balloon rather than an Electron notification, which needs a Start menu shortcut that the portable app lacks.
function notifyFromTray(lines, isProblem) {
  if (!tray) return;
  const [title, ...rest] = lines;
  tray.removeBalloon();
  tray.displayBalloon({ title, content: rest.join('\n') || APP_NAME, iconType: isProblem ? 'warning' : 'info', noSound: true });
}

async function switchFromShortcut(ids) {
  const { state, error, devices } = audioDeviceState();
  if (state !== 'ready') {
    notifyFromTray([error || 'Audio devices are still loading'], true);
    return;
  }
  const results = await Promise.all(devices.filter(({ savedId }) => ids.includes(savedId)).map(switchAndDescribe));
  if (results.length) notifyFromTray(results.map(({ text }) => text), results.some(({ ok }) => !ok));
}

async function switchFromTray(device) {
  const { ok, text } = await switchAndDescribe(device);
  buildTrayMenu(); // A failed switch leaves the clicked device marked.
  if (ok) return;
  const { response } = await dialog.showMessageBox({
    type: 'warning', message: 'Could not switch the audio device', detail: text, buttons: ['Open sound settings', 'Close'], cancelId: 1
  });
  if (response === 0) await shell.openExternal(SOUND_SETTINGS_URL);
}

function customizeAudioDevice({ id, label, shortcut } = {}) {
  const change = Object.fromEntries(Object.entries({ label, shortcut }).filter(([, value]) => typeof value === 'string'));
  return updateSettings({ audioDevices: customizeDevice(settingsStore.get().audioDevices, audioDevices.status().devices, id, change) });
}

// While a shortcut is being recorded, DeskKit's own must not react to the keys or keep them from the window.
let isRecordingShortcut = false;
function setShortcutRecording(isRecording) {
  if (isRecording === isRecordingShortcut) return;
  isRecordingShortcut = isRecording;
  if (isRecording) {
    shortcuts.disable();
    deviceShortcuts.release();
    return;
  }
  const settings = settingsStore.get();
  deviceShortcuts.enable(settings.audioDevices);
  if (settings.shortcutsEnabled) shortcuts.enable(settings.shortcuts);
}

// ---------------------------------------------------------------------------
// OS audio sync: keeps the monitor volume aligned with the OS volume, and the volume control on the output in use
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
    onListenerError: (message, { needsPermission = false } = {}) => {
      if (!needsPermission) {
        dialog.showMessageBox({ type: 'warning', message: 'Keyboard volume keys do not work', detail: message })
          .catch(err => console.error('Could not show the volume key error:', err.message));
        return;
      }
      dialog.showMessageBox({
        type: 'info',
        message: 'Keyboard volume keys are blocked',
        detail: message,
        buttons: ['Open Settings', 'Later']
      }).then(({ response }) => {
        if (response === 0) return shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_ListenEvent');
      }).catch(err => console.error('Could not open Input Monitoring settings:', err.message));
    },
    onVolumeChange: volumeRouter.monitorVolumeChanged,
    onOutputVolumeChange: volumeRouter.outputVolumeChanged,
    onUnavailable: volumeRouter.useMonitor,
    hasMonitor: () => monitor.request({ feature: 'volume', operation: 'read' }).then(() => true, () => false)
  });
  volumeRouter.attach(osSync);
}

function stopOsSync() {
  volumeRouter.detach();
  if (osSync) osSync.stop();
  osSync = null;
}

// ---------------------------------------------------------------------------
// Windows key lock
// ---------------------------------------------------------------------------

const winKeyLock = createWinKeyLock({
  onChange: status => sendToWindow('win-key-lock-changed', status)
});

const WIN_KEY_LOCK_SETTINGS = ['winKeyLockEnabled', 'winKeyLockKeys', 'winKeyLockWhen'];

function applyWinKeyLock(settings) {
  winKeyLock.apply({
    enabled: settings.winKeyLockEnabled,
    keys: settings.winKeyLockKeys,
    when: settings.winKeyLockWhen
  });
}

// ---------------------------------------------------------------------------
// Layout fix
// ---------------------------------------------------------------------------

const layoutFix = createLayoutFix({
  onChange: status => sendToWindow('layout-fix-changed', status)
});

function layoutFixConfig(settings) {
  return {
    enabled: settings.layoutFixEnabled,
    automatic: settings.layoutFixAutomatic,
    pauseFullscreen: settings.layoutFixPauseFullscreen,
    hotkey: settings.layoutFixHotkey,
    excludedLanguages: settings.layoutFixExcludedLanguages,
    pausedApps: settings.layoutFixPausedApps
  };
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

  if (previous.shortcutsEnabled !== next.shortcutsEnabled) {
    if (next.shortcutsEnabled) shortcuts.enable(next.shortcuts);
    else shortcuts.disable();
  }

  if (previous.syncOsVolume !== next.syncOsVolume) {
    if (next.syncOsVolume) startOsSync();
    else stopOsSync();
  }

  if (WIN_KEY_LOCK_SETTINGS.some(key => previous[key] !== next[key])) applyWinKeyLock(next);

  if (!isDeepStrictEqual(layoutFixConfig(previous), layoutFixConfig(next))) layoutFix.apply(layoutFixConfig(next));

  const settings = Object.keys(corrections).length ? settingsStore.update(corrections) : next;
  return { settings, error: errors.join(' ') || null };
}

// "ctrl-alt-space" as an accelerator.
const layoutFixAccelerator = hotkey => hotkey.split('-').join('+');

// Bind the new shortcuts in `accepted`, and remove those that cannot work. Returns why they were refused.
function refuseShortcuts(previous, accepted) {
  const refusals = [];
  const refuse = (key, reason) => {
    if (!reason) return;
    delete accepted[key];
    refusals.push(reason);
  };
  if (accepted.shortcuts) {
    refuse('shortcuts', shortcuts.replace(previous.shortcuts, { ...previous.shortcuts, ...accepted.shortcuts }));
  }
  if (accepted.layoutFixHotkey) {
    const id = acceleratorId(layoutFixAccelerator(accepted.layoutFixHotkey), IS_MAC);
    const isTaken = previous.audioDevices.some(({ shortcut }) => shortcut && acceleratorId(shortcut, IS_MAC) === id);
    refuse('layoutFixHotkey', isTaken && 'That hotkey is already used for an audio device.');
  }
  if (accepted.audioDevices) {
    const levelBindings = { ...previous.shortcuts, ...accepted.shortcuts };
    const layoutFixHotkey = { accelerator: layoutFixAccelerator(accepted.layoutFixHotkey || previous.layoutFixHotkey), label: 'the layout fix' };
    refuse('audioDevices', deviceShortcuts.replace(previous.audioDevices, accepted.audioDevices, levelBindings, [layoutFixHotkey]));
  }
  return refusals;
}

// Check and bind new shortcuts before saving, so a shortcut that cannot work is never stored.
function updateSettings(patch) {
  const previous = settingsStore.get();
  const accepted = validatePatch(patch);
  const refusals = refuseShortcuts(previous, accepted);

  let next = previous;
  try {
    if (Object.keys(accepted).length) next = settingsStore.update(accepted);
  } catch (error) {
    if (accepted.audioDevices) deviceShortcuts.enable(previous.audioDevices);
    if (accepted.shortcuts && previous.shortcutsEnabled) shortcuts.enable(previous.shortcuts);
    throw error;
  }

  const { settings, error } = applySettings(previous, next);
  const state = { settings, shortcutNotice: shortcuts.notice() };
  buildTrayMenu();
  sendToWindow('settings-changed', state);
  if (accepted.audioDevices) sendToWindow('audio-devices-changed', audioDeviceState());
  return { ...state, error: [...refusals, error].filter(Boolean).join(' ') || null };
}

// Load persisted settings and apply them before the window is shown.
function initSettings() {
  const userDataDir = app.getPath('userData');
  const settingsFile = path.join(userDataDir, 'settings.json');
  const appDataDir = path.dirname(userDataDir);
  migrateLegacySettings({
    targetFile: settingsFile,
    legacyFiles: LEGACY_APP_NAMES.map(name => path.join(appDataDir, name, 'settings.json'))
  });
  settingsStore = createSettingsStore({ file: settingsFile });
  let settings = settingsStore.load();

  // The OS is the source of truth for login items: the user may have removed it in System Settings.
  const osLoginItem = readLoginItem();
  if (loginItemSupported() && osLoginItem !== settings.launchAtLogin) {
    settings = settingsStore.update({ launchAtLogin: osLoginItem });
  }

  applyTheme(settings.theme);

  if (!SMOKE_TEST) {
    if (audioDevices.supported) {
      deviceShortcuts.enable(settings.audioDevices);
      audioDevices.start();
    }
    if (settings.shortcutsEnabled) shortcuts.enable(settings.shortcuts);
    if (shortcuts.notice()) console.error(shortcuts.notice());
    if (settings.syncOsVolume) startOsSync();
    applyWinKeyLock(settings);
    layoutFix.apply(layoutFixConfig(settings));
  }
  return settings;
}

// ---------------------------------------------------------------------------
// Tray
// ---------------------------------------------------------------------------

// Tray clicks have no window to report to, so show any problem in a dialog.
function changeSettingFromTray(patch) {
  let message;
  try {
    const { error, shortcutNotice } = updateSettings(patch);
    message = error || ('shortcutsEnabled' in patch && shortcutNotice);
  } catch (error) {
    console.error('Could not save a setting from the tray:', error.message);
    message = 'Could not save the setting.';
    buildTrayMenu(); // Put the clicked checkbox back.
  }
  if (message) dialog.showErrorBox(APP_NAME, message);
}

const WIN_KEY_LOCK_KEY_OPTIONS = [['left', 'Left'], ['right', 'Right'], ['both', 'Both']];
const WIN_KEY_LOCK_WHEN_OPTIONS = [['fullscreen', 'Full-screen apps'], ['always', 'Always']];
const THEME_OPTIONS = [['system', 'System'], ['light', 'Light'], ['dark', 'Dark']];

function openSectionFromTray(section) {
  showWindow();
  sendToWindow('open-settings', section);
}

function radioSubmenu(setting, options, current) {
  return options.map(([value, label]) => ({
    label,
    type: 'radio',
    checked: current === value,
    click: () => changeSettingFromTray({ [setting]: value })
  }));
}

// Only connected devices: the others cannot be chosen.
function deviceSubmenu(devices, kind) {
  const items = devices.filter(device => device.kind === kind && device.connected).map(device => ({
    label: device.name.replaceAll('&', '&&'), // A single & would underline the next letter.
    type: 'radio',
    checked: device.isDefault,
    click: () => switchFromTray(device).catch(error => console.error('Could not switch from the tray:', error.message))
  }));
  return items.length ? items : [{ label: 'None connected', enabled: false }];
}

function soundTrayItems() {
  if (!audioDevices.supported) return [];
  const { devices } = audioDeviceState();
  return [
    { type: 'separator' },
    { label: 'Sound', enabled: false },
    ...Object.entries(KIND_LABELS).map(([kind, label]) => ({ label, submenu: deviceSubmenu(devices, kind) })),
    { label: 'Open Sound', click: () => openSectionFromTray('sound') }
  ];
}

function gamingTrayItems(settings) {
  if (!winKeyLock.supported) return [];
  return [
    { type: 'separator' },
    { label: 'Gaming', enabled: false },
    {
      label: 'Windows key lock',
      type: 'checkbox',
      checked: settings.winKeyLockEnabled,
      click: item => changeSettingFromTray({ winKeyLockEnabled: item.checked })
    },
    { label: 'Keys to block', submenu: radioSubmenu('winKeyLockKeys', WIN_KEY_LOCK_KEY_OPTIONS, settings.winKeyLockKeys) },
    { label: 'When to block', submenu: radioSubmenu('winKeyLockWhen', WIN_KEY_LOCK_WHEN_OPTIONS, settings.winKeyLockWhen) },
    { label: 'Open Gaming', click: () => openSectionFromTray('gaming') }
  ];
}

function keyboardTrayItems(settings) {
  if (!layoutFix.supported) return [];
  return [
    { type: 'separator' },
    { label: 'Keyboard', enabled: false },
    {
      label: 'Fix wrong keyboard layout',
      type: 'checkbox',
      checked: settings.layoutFixEnabled,
      click: item => changeSettingFromTray({ layoutFixEnabled: item.checked })
    },
    { label: 'Open Keyboard', click: () => openSectionFromTray('keyboard') }
  ];
}

function buildTrayMenu() {
  if (!tray) return;
  const settings = settingsStore.get();
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: `Show ${APP_NAME}`, click: showWindow },
    { type: 'separator' },
    { label: 'Monitor', enabled: false },
    {
      label: 'Global shortcuts',
      type: 'checkbox',
      checked: settings.shortcutsEnabled,
      click: item => changeSettingFromTray({ shortcutsEnabled: item.checked })
    },
    {
      label: 'Sync with system volume',
      type: 'checkbox',
      checked: settings.syncOsVolume,
      click: item => changeSettingFromTray({ syncOsVolume: item.checked })
    },
    { label: 'Monitor settings…', click: () => openSectionFromTray('monitorSettings') },
    ...soundTrayItems(),
    ...gamingTrayItems(settings),
    ...keyboardTrayItems(settings),
    { type: 'separator' },
    { label: 'Appearance', submenu: radioSubmenu('theme', THEME_OPTIONS, settings.theme) },
    { label: 'Settings…', click: () => openSectionFromTray('settings') },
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

function trayIcon() {
  // Pass the multi-resolution .ico on Windows so the shell picks the sharp size for the taskbar DPI.
  if (process.platform === 'win32') {
    const icoPath = path.join(__dirname, 'icon.ico');
    if (fs.existsSync(icoPath)) return icoPath;
  }
  const trayIconPath = path.join(__dirname, 'tray-icon.png');
  const iconPath = fs.existsSync(trayIconPath) ? trayIconPath : path.join(__dirname, 'icon.png');
  return nativeImage.createFromPath(iconPath).resize({ width: 16, height: 16 });
}

function createTray() {
  tray = new Tray(trayIcon());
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

function registerMonitorHandlers() {
  // Each channel pins its feature so the renderer cannot address the other one by mistake.
  for (const feature of FEATURES) {
    ipcMain.handle(feature, (_event, operation) => volumeRouter.request({ ...operation, feature }));
  }
}

function registerAppHandlers() {
  ipcMain.handle('settings-get', () => ({
    settings: settingsStore.get(),
    shortcutNotice: shortcuts.notice(),
    winKeyLock: winKeyLock.status(),
    layoutFix: layoutFix.status(),
    audioDevices: audioDeviceState(),
    capabilities: { launchAtLogin: loginItemSupported(), audioDevices: audioDevices.supported, winKeyLock: winKeyLock.supported, layoutFix: layoutFix.supported, ...backend.capabilities }
  }));
  ipcMain.handle('settings-set', (_event, patch) => updateSettings(patch));

  ipcMain.handle('audio-device-switch', (_event, id) => audioDevices.switchTo(id));
  ipcMain.handle('audio-device-customize', (_event, change) => customizeAudioDevice(change));
  ipcMain.handle('shortcut-recording', (_event, isRecording) => setShortcutRecording(isRecording === true));
  ipcMain.handle('open-sound-settings', () => shell.openExternal(SOUND_SETTINGS_URL));

  ipcMain.handle('app-info', () => ({
    name: APP_NAME,
    version: app.getVersion(),
    electronVersion: process.versions.electron,
    chromeVersion: process.versions.chrome,
    nodeVersion: process.versions.node,
    platform: process.platform,
    arch: process.arch,
    backend: backend.name,
    capabilities: { audioDevices: audioDevices.supported, winKeyLock: winKeyLock.supported, layoutFix: layoutFix.supported, ...backend.capabilities },
    targetDisplay: 'LG UltraWide 49WQ95C',
    repository: APP_REPOSITORY,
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
}

function registerWindowHandlers() {
  ipcMain.handle('window-minimize', () => {
    if (!window.isDestroyed()) window.minimize();
  });
  ipcMain.handle('window-close', () => {
    if (!quitting && !window.isDestroyed()) window.hide();
    else app.quit();
  });
}

function createMainWindow() {
  window = new BrowserWindow({
    width: 460, // 400 for the views plus the 60px side rail in style.css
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
}

function quitAfterSmokeTest() {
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
}

function start() {
  applyDockIcon();
  Menu.setApplicationMenu(null);
  const settings = initSettings();
  registerMonitorHandlers();
  registerAppHandlers();
  registerWindowHandlers();
  createMainWindow();

  if (SMOKE_TEST) {
    quitAfterSmokeTest();
  } else {
    createTray();
    window.on('close', event => { if (!quitting) { event.preventDefault(); window.hide(); } });
    window.on('hide', () => setShortcutRecording(false));
    window.once('ready-to-show', () => { if (!settings.startHidden) showWindow(); });
  }

  window.loadFile(path.join(__dirname, 'index.html'));
}

app.on('before-quit', () => { quitting = true; });
app.on('window-all-closed', () => app.quit());
app.on('will-quit', () => {
  stopOsSync();
  winKeyLock.stop();
  layoutFix.stop();
  audioDevices.stop();
  globalShortcut.unregisterAll();
});

'use strict';

const $ = selector => document.querySelector(selector);
const $$ = selector => Array.from(document.querySelectorAll(selector));

const status = $('#status');
const statusBadge = $('#status-badge');
const statusDot = $('#status-dot');
const muteButton = $('#mute');
const volumeLabel = $('#volume-label');
const volumeSlider = $('#volume');
const muteLabel = $('#mute-label');
const speakerIconBtn = $('#speaker-icon-btn');
const speakerSvg = $('#speaker-svg');
const refreshBtn = $('#refresh');
const themeToggle = $('#theme-toggle');
const themeIconSun = $('#theme-icon-sun');
const themeIconMoon = $('#theme-icon-moon');
const shortcutFooter = $('#shortcut-footer');

const inputChips = $$('#input-card .input-chip');
const inputValue = $('#input-value');
const inputNotice = $('#input-notice');
const standbyBtn = $('#standby-btn');

const mainView = $('#main-view');
const monitorSettingsOpen = $('#monitor-settings-open');
const monitorSettingsBack = $('#monitor-settings-back');
const railButtons = $$('.rail-btn');
const railSound = $('#rail-sound');
const railGaming = $('#rail-gaming');
const railKeyboard = $('#rail-keyboard');
const railSettings = $('#rail-settings');
const settingsNotice = $('#settings-notice');
const themeRadios = $$('input[name="theme"]');
const defaultTabRadios = $$('input[name="defaultMainTab"]');
const winKeyLockToggle = $('#win-key-lock-toggle');
const winKeyLockKeyRadios = $$('input[name="winKeyLockKeys"]');
const winKeyLockWhenRadios = $$('input[name="winKeyLockWhen"]');
const layoutFixHotkeyRadios = $$('input[name="layoutFixHotkey"]');
const layoutFixLanguages = $('#layout-fix-languages');
const layoutFixApps = $('#layout-fix-apps');
const layoutFixAppName = $('#layout-fix-app-name');
const settingSwitches = $$('.switch[data-setting]');
const stepInputs = $$('.step-input[data-setting]');

const mainTabs = $$('.main-tab');
const portEnableCbs = $$('.port-enable-cb[data-port-id]');
const portNameInputs = $$('.port-name-input[data-port-id]');
const shortcutKeyInputs = $$('.shortcut-key-input[data-shortcut-key]');

const isMac = window.monitor.platform === 'darwin';
const NOT_AVAILABLE = `Not available on ${isMac ? 'macOS' : 'this system'}`;
const SHIFT_LABEL = isMac ? '⇧' : 'Shift';
const darkSchemeQuery = typeof window.matchMedia === 'function'
  ? window.matchMedia('(prefers-color-scheme: dark)')
  : null;

$('#win-close')?.addEventListener('click', () => window.monitor.close());
$('#win-minimize')?.addEventListener('click', () => window.monitor.minimize());

let currentInput = null;
let inputBusy = false;
let inputConnected = false;
let settings = null;
let capabilities = { launchAtLogin: false, mute: false, power: false, winKeyLock: false, layoutFix: false, audioDevices: false }; // Until the main process reports them.
let shortcutNotice = null;
let winKeyLock = null; // { state, error } from the main process
let layoutFix = null; // { state, error, app, languages } from the main process
let audioDevices = null; // { state, error, devices } from the main process
let appInfo = null;

// ---------------------------------------------------------------------------
// Error formatting
// ---------------------------------------------------------------------------

const IPC_ERROR_PREFIX = /^Error invoking remote method '[^']+':\s*(?:\w*Error:\s*)?/i;

// Messages from the main process are already safe to show; only Electron's own prefix is removed here.
function formatError(error, fallback) {
  return (error?.message || '').replace(IPC_ERROR_PREFIX, '').trim() || fallback;
}

// ---------------------------------------------------------------------------
// Theme quick toggle (titlebar Sun / Moon)
// ---------------------------------------------------------------------------

function isDarkThemeActive() {
  if (settings?.theme === 'dark') return true;
  if (settings?.theme === 'light') return false;
  return !!darkSchemeQuery?.matches;
}

function syncThemeToggle() {
  if (!themeToggle) return;
  const isDark = isDarkThemeActive();
  if (themeIconSun) themeIconSun.hidden = !isDark;
  if (themeIconMoon) themeIconMoon.hidden = isDark;
  const label = isDark ? 'Switch to light theme' : 'Switch to dark theme';
  themeToggle.title = label;
  themeToggle.setAttribute('aria-label', label);
}

themeToggle?.addEventListener('click', () => {
  saveSetting({ theme: isDarkThemeActive() ? 'light' : 'dark' }, themeToggle);
});
darkSchemeQuery?.addEventListener?.('change', syncThemeToggle);

// ---------------------------------------------------------------------------
// Main Category Tabs Navigation (All / Audio / Picture / Inputs)
// ---------------------------------------------------------------------------

function switchMainTab(tabName) {
  const target = mainTabs.some(tab => tab.dataset.mainTab === tabName) ? tabName : 'all';
  mainTabs.forEach(tab => {
    const isActive = tab.dataset.mainTab === target;
    tab.classList.toggle('active', isActive);
    tab.setAttribute('aria-selected', String(isActive));
  });
  if (mainView) {
    mainView.dataset.activeTab = target;
  }
}

mainTabs.forEach((tab, index) => {
  tab.addEventListener('click', () => switchMainTab(tab.dataset.mainTab));
  tab.addEventListener('keydown', e => {
    if (e.key === 'ArrowRight') {
      e.preventDefault();
      const next = mainTabs[(index + 1) % mainTabs.length];
      next.focus();
      next.click();
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      const prev = mainTabs[(index - 1 + mainTabs.length) % mainTabs.length];
      prev.focus();
      prev.click();
    }
  });
});

// ---------------------------------------------------------------------------
// Volume UI
// ---------------------------------------------------------------------------

const SPEAKER = '<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/>';
const WAVE_1 = '<path d="M15.54 8.46a5 5 0 0 1 0 7.07"/>';
const WAVE_2 = '<path d="M19.07 4.93a10 10 0 0 1 0 14.14"/>';
const MUTE_X = '<line x1="23" y1="9" x2="17" y2="15"/><line x1="17" y1="9" x2="23" y2="15"/>';

function updateSpeakerIcon(vol, isMuted) {
  if (isMuted) speakerSvg.innerHTML = SPEAKER + MUTE_X;
  else if (vol === 0) speakerSvg.innerHTML = SPEAKER;
  else if (vol <= 50) speakerSvg.innerHTML = SPEAKER + WAVE_1;
  else speakerSvg.innerHTML = SPEAKER + WAVE_1 + WAVE_2;
}

function setStatus(state, text) {
  statusDot.className = `status-dot ${state}`;
  status.textContent = text;
  statusBadge.title = text;
}

function showNotice(element, message) {
  element.textContent = message || '';
  element.hidden = !message;
}

// If settings could not be loaded, every step is the smallest possible one.
function configuredSteps(fineKey, largeKey) {
  return () => ({ fine: settings?.[fineKey] ?? 1, large: settings?.[largeKey] ?? 1 });
}

function levelElements(id, { valueId = `${id}-value`, noticeId = `${id}-notice` } = {}) {
  return {
    slider: $(`#${id}`),
    value: $(`#${valueId}`),
    notice: $(`#${noticeId}`),
    stepButtons: $$(`#${id}-card .step-btn`),
    presetChips: $$(`#${id}-card .preset-chip`)
  };
}

let muted = null;
let muting = false;
let volumeSource = 'monitor';
let brightnessStatus = 'busy';

// Names what the volume belongs to, so it is clear that a headset's volume is not the monitor's.
function renderVolumeSource() {
  const inUse = audioDevices?.devices.find(({ kind, isDefault }) => kind === 'output' && isDefault);
  const isMonitor = volumeSource === 'monitor';
  const text = isMonitor ? 'Speaker volume' : `Volume · ${inUse?.name || 'Current output'}`;
  volumeLabel.textContent = text;
  volumeLabel.title = text;
  volumeSlider.setAttribute('aria-label', isMonitor ? 'Monitor volume' : text);
}

// The badge is about the monitor. While the volume belongs to another output, brightness tells whether it answers.
function renderMonitorStatus(state, busyText = 'Syncing…') {
  setStatus(state, { busy: busyText, connected: 'DDC/CI ready', disconnected: 'Display unavailable' }[state]);
}

// The volume card adds mute, the speaker icon and the connection status to the shared level control.
function renderVolumeState({ level, muted: nextMuted, source, status: state, busyText }) {
  muted = nextMuted;
  volumeSource = source;
  renderVolumeSource();
  const label = muted ? 'Unmute' : 'Mute';
  muteLabel.textContent = label;
  if (capabilities.mute) speakerIconBtn.title = label;
  muteButton.classList.toggle('active', !!muted);
  muteButton.setAttribute('aria-pressed', String(!!muted));
  document.body.classList.toggle('is-muted', !!muted);
  updateSpeakerIcon(level, muted);

  const busy = state === 'busy';
  muteButton.disabled = speakerIconBtn.disabled = state === 'disconnected' || muting || muted === null;
  refreshBtn.disabled = busy;
  refreshBtn.querySelector('.refresh-icon')?.classList.toggle('spinning', busy);
  if (source === 'monitor') renderMonitorStatus(state, busyText);
  else renderMonitorStatus(brightnessStatus);
}

const volumeControl = createLevelControl({
  name: 'Volume',
  elements: levelElements('volume', { valueId: 'value', noticeId: 'notice' }),
  bridge: window.monitor,
  steps: configuredSteps('volumeStep', 'largeVolumeStep'),
  formatError,
  onState: renderVolumeState
});

const brightnessControl = createLevelControl({
  name: 'Brightness',
  elements: levelElements('brightness'),
  bridge: window.monitor.brightness,
  steps: configuredSteps('brightnessStep', 'largeBrightnessStep'),
  formatError,
  onState: ({ status: state }) => {
    brightnessStatus = state;
    if (volumeSource !== 'monitor') renderMonitorStatus(state);
  }
});

const contrastControl = createLevelControl({
  name: 'Contrast',
  elements: levelElements('contrast'),
  bridge: window.monitor.contrast,
  steps: configuredSteps('contrastStep', 'largeContrastStep'),
  formatError
});

window.monitor.onTargetChanged(() => volumeControl.refresh());

const levelControls = [volumeControl, brightnessControl, contrastControl];

async function toggleMute() {
  if (muting || muted === null) return;
  const next = !muted;
  muting = true;
  await volumeControl.run(async () => {
    try {
      return await window.monitor.mute(next);
    } finally {
      muting = false;
    }
  }, { busyText: next ? 'Muting…' : 'Unmuting…', action: next ? 'mute' : 'unmute' });
}

muteButton.addEventListener('click', toggleMute);
speakerIconBtn.addEventListener('click', toggleMute);

// ---------------------------------------------------------------------------
// Input & Power UI
// ---------------------------------------------------------------------------

function getPortLabel(port) {
  return settings?.ports?.[port]?.label || `Port ${port}`;
}

function updateInputVisuals(port) {
  currentInput = port;
  inputValue.textContent = port ? getPortLabel(port) : '—';
  inputChips.forEach(chip => {
    chip.classList.toggle('current', Number(chip.dataset.port) === port);
  });
}

function syncInputControls() {
  const enabled = inputConnected && !inputBusy;
  inputChips.forEach(chip => { chip.disabled = !enabled; });
  if (standbyBtn) standbyBtn.disabled = !enabled || !capabilities.power;
}

async function performInput(operation, target) {
  if (inputBusy) return;
  inputBusy = true;
  syncInputControls();
  try {
    if (operation === 'read') {
      const result = await window.monitor.input.read();
      inputConnected = true;
      updateInputVisuals(result.current);
      showNotice(inputNotice, '');
    } else if (operation === 'set') {
      const label = getPortLabel(target);
      showNotice(inputNotice, `Switching to ${label}…`);
      const result = await window.monitor.input.set(target);
      inputConnected = true;
      // The monitor may stop answering once it switches away, so only claim what it confirmed.
      updateInputVisuals(result.confirmed ? result.current : null);
      showNotice(inputNotice, result.confirmed ? `Switched to ${label}` : `Switch requested: ${label}`);
    }
  } catch (error) {
    inputConnected = false;
    inputValue.textContent = '—';
    showNotice(inputNotice, `Input unavailable: ${formatError(error, 'the monitor did not respond.')}`);
  } finally {
    inputBusy = false;
    syncInputControls();
  }
}

async function performStandby() {
  if (inputBusy) return;
  inputBusy = true;
  syncInputControls();
  try {
    showNotice(inputNotice, 'Putting display into standby…');
    const { confirmed } = await window.monitor.power.standby();
    showNotice(inputNotice, confirmed ? 'Display in standby mode.' : 'Standby requested.');
  } catch (error) {
    showNotice(inputNotice, `Could not set standby: ${formatError(error, 'no response.')}`);
  } finally {
    inputBusy = false;
    syncInputControls();
  }
}

inputChips.forEach(chip => chip.addEventListener('click', () => {
  const port = Number(chip.dataset.port);
  if (port && port !== currentInput) {
    performInput('set', port);
  }
}));

standbyBtn?.addEventListener('click', performStandby);

// ---------------------------------------------------------------------------
// Footer shortcut hint
// ---------------------------------------------------------------------------

function kbd(text) {
  const el = document.createElement('kbd');
  el.textContent = text;
  return el;
}

function renderFooter() {
  shortcutFooter.replaceChildren();
  if (settings?.shortcutsEnabled) {
    let shown = '';
    describeBindings(settings.shortcuts, isMac, deviceAccelerators()).forEach(({ feature, combos }, index) => {
      if (index > 0) shortcutFooter.append('  ·  ');
      combos.forEach(({ modifiers, keys }, position) => {
        if (position > 0) shortcutFooter.append(' / ');
        // Repeat the modifiers only when they differ from the ones just shown.
        if (modifiers.join() !== shown) shortcutFooter.append(...modifiers.map(kbd));
        shown = modifiers.join();
        shortcutFooter.append(kbd(keys.join(keys.every(key => key.length === 1) ? '' : '/')));
      });
      shortcutFooter.append(` ${feature} ±${shortcutSteps(settings, feature).normal}%`);
    });
  } else {
    const link = document.createElement('button');
    link.className = 'link-btn';
    link.textContent = 'Enable in Monitor settings';
    link.addEventListener('click', () => {
      selectMonitorSettingsTab('shortcuts');
      openMonitorSettings();
    });
    shortcutFooter.append('Global shortcuts are off · ', link);
  }
}

function shortcutSteps(current, feature) {
  return feature === 'brightness'
    ? { normal: current.shortcutBrightnessStep, fine: current.brightnessStep }
    : { normal: current.shortcutVolumeStep, fine: current.volumeStep };
}

function shortcutDescription(current) {
  return describeBindings(current.shortcuts, isMac, deviceAccelerators()).map(({ feature, combos, hasFineStep }) => {
    const keys = combos.map(combo => [...combo.modifiers, combo.keys.join('/')].join('+')).join(' and ');
    const { normal, fine } = shortcutSteps(current, feature);
    return `${keys} ${feature} ±${normal}%${hasFineStep ? ` (${SHIFT_LABEL} ±${fine}%)` : ''}`;
  }).join(', ');
}

// ---------------------------------------------------------------------------
// Windows key lock
// ---------------------------------------------------------------------------

const WIN_KEY_NAMES = { left: 'Left Windows key', right: 'Right Windows key', both: 'Both Windows keys' };
const WIN_KEY_LOCK_HINTS = {
  fullscreen: 'Blocks only while a full-screen app is in front. For windowed games, use Always.',
  always: 'Blocks for as long as the lock is on, including on the desktop.'
};

function winKeyLockText() {
  const keys = WIN_KEY_NAMES[settings?.winKeyLockKeys];
  switch (winKeyLock?.state) {
    case 'starting': return 'Starting…';
    case 'armed': return `${keys}: waiting for a full-screen app`;
    case 'blocking': return `${keys} blocked now`;
    case 'error': return winKeyLock.error;
    default: return 'Off';
  }
}

function renderWinKeyLock() {
  const supported = !!capabilities.winKeyLock;
  winKeyLockToggle.hidden = !supported;
  railGaming.hidden = !supported;
  if (!supported || !settings) return;

  const text = winKeyLockText();
  winKeyLockToggle.dataset.state = winKeyLock?.state || 'off';
  winKeyLockToggle.title = `Windows key lock: ${text}`;
  winKeyLockToggle.setAttribute('aria-pressed', String(settings.winKeyLockEnabled));
  $('#win-key-lock-status').textContent = text;
  $('#win-key-lock-hint').textContent = WIN_KEY_LOCK_HINTS[settings.winKeyLockWhen];
  winKeyLockKeyRadios.forEach(radio => { radio.checked = radio.value === settings.winKeyLockKeys; });
  winKeyLockWhenRadios.forEach(radio => { radio.checked = radio.value === settings.winKeyLockWhen; });
}

winKeyLockToggle.addEventListener('click', () => (
  saveSetting({ winKeyLockEnabled: !settings?.winKeyLockEnabled }, winKeyLockToggle)
));

winKeyLockKeyRadios.forEach(radio => radio.addEventListener('change', () => {
  if (radio.checked) saveSetting({ winKeyLockKeys: radio.value });
}));

winKeyLockWhenRadios.forEach(radio => radio.addEventListener('change', () => {
  if (radio.checked) saveSetting({ winKeyLockWhen: radio.value });
}));

window.monitor.onWinKeyLockChanged(next => {
  winKeyLock = next;
  renderWinKeyLock();
});

// ---------------------------------------------------------------------------
// Layout fix
// ---------------------------------------------------------------------------

// index.html lists the Windows hotkeys. macOS has no Pause key and switches input sources with Ctrl+Option+Space,
// so it offers the hotkeys src/settings.js allows there, in the same order.
const MAC_LAYOUT_FIX_HOTKEYS = [['ctrl-shift-space', '⌃⇧Space'], ['option-shift-space', '⌥⇧Space']];
const SYSTEM_NAME = isMac ? 'macOS' : 'Windows';

if (isMac) {
  layoutFixHotkeyRadios.forEach((radio, index) => {
    const [value, label] = MAC_LAYOUT_FIX_HOTKEYS[index];
    radio.value = value;
    radio.nextElementSibling.textContent = label;
  });
  layoutFixAppName.placeholder = 'App name, such as Slack';
}

function layoutFixText() {
  switch (layoutFix?.state) {
    case 'starting': return 'Starting…';
    case 'active': return settings.layoutFixAutomatic ? 'On' : 'On, with the hotkey only';
    case 'paused': return `Paused in ${layoutFix.app || 'this app'}`;
    case 'blocked': return 'Waiting for permission: in System Settings → Privacy & Security → System & App Protection Override (Accessibility before macOS 27.3), add DeskKit with full access';
    case 'error': return layoutFix.error;
    default: return 'Off';
  }
}

// Names that differ only in case are the same, as in src/settings.js.
const isSameName = (a, b) => a.toLowerCase() === b.toLowerCase();
const without = (list, name) => list.filter(other => !isSameName(other, name));
const isLanguageIncluded = ({ tag }) => !settings.layoutFixExcludedLanguages.some(other => isSameName(other, tag));

// A list is saved as a whole, so make each change to the result of the one before.
let lastListSave = Promise.resolve();
function changeList(setting, change, control) {
  lastListSave = lastListSave.then(() => saveSetting({ [setting]: change(settings[setting]) }, control));
  return lastListSave;
}

function languageRow({ tag, name, hasDictionary }) {
  const row = document.createElement('label');
  row.className = 'toggle-row';
  const text = document.createElement('span');
  text.className = 'toggle-text';
  const title = document.createElement('span');
  title.className = 'toggle-title';
  title.textContent = name;
  text.append(title);
  if (!hasDictionary) {
    const note = document.createElement('span');
    note.className = 'toggle-desc';
    note.textContent = `Hotkey only: ${SYSTEM_NAME} has no dictionary for it`;
    text.append(note);
  }
  const input = document.createElement('input');
  input.type = 'checkbox';
  input.className = 'switch';
  input.setAttribute('role', 'switch');
  input.checked = isLanguageIncluded({ tag });
  input.addEventListener('change', () => {
    const include = input.checked;
    return changeList('layoutFixExcludedLanguages', tags => (include ? without(tags, tag) : [...without(tags, tag), tag]), input);
  });
  row.append(text, input);
  return row;
}

function languagesHint(languages) {
  if (!languages.length) return settings.layoutFixEnabled ? '' : 'Turn on Layout fix to see your languages.';
  return languages.filter(isLanguageIncluded).length < 2 ? 'Layout fix needs at least two languages.' : '';
}

function pausedAppRow(app) {
  const row = document.createElement('li');
  row.className = 'app-row';
  const name = document.createElement('span');
  name.className = 'app-name';
  name.textContent = app;
  const remove = document.createElement('button');
  remove.type = 'button';
  remove.className = 'app-btn';
  remove.textContent = 'Remove';
  remove.setAttribute('aria-label', `Remove ${app}`);
  remove.addEventListener('click', async () => {
    await changeList('layoutFixPausedApps', apps => without(apps, app), remove);
    layoutFixAppName.focus({ preventScroll: true }); // The button is gone.
  });
  row.append(name, remove);
  return row;
}

// Rebuild a list only when what it shows has changed, so the focus stays where it is.
function renderList(container, content, createRow, items) {
  const key = JSON.stringify(content);
  if (container.dataset.content === key) return;
  container.dataset.content = key;
  container.replaceChildren(...items.map(createRow));
}

function renderLayoutFix() {
  const supported = !!capabilities.layoutFix;
  railKeyboard.hidden = !supported;
  if (!supported || !settings) return;

  const languages = layoutFix?.languages || [];
  const apps = settings.layoutFixPausedApps;
  $('#layout-fix-status').textContent = layoutFixText();
  $('#layout-fix-languages-hint').textContent = languagesHint(languages);
  renderList(layoutFixLanguages, [languages, settings.layoutFixExcludedLanguages], languageRow, languages);
  renderList(layoutFixApps, apps, pausedAppRow, apps);
  layoutFixHotkeyRadios.forEach(radio => { radio.checked = radio.value === settings.layoutFixHotkey; });
}

layoutFixHotkeyRadios.forEach(radio => radio.addEventListener('change', () => {
  if (radio.checked) saveSetting({ layoutFixHotkey: radio.value });
}));

$('#layout-fix-add-app').addEventListener('submit', async event => {
  event.preventDefault();
  const typed = layoutFixAppName.value.trim();
  if (!typed) return;
  // Windows names apps by their program file; macOS by the name people see.
  const app = isMac || /\.exe$/i.test(typed) ? typed : `${typed}.exe`;
  if (await changeList('layoutFixPausedApps', apps => [...apps, app])) layoutFixAppName.value = '';
});

window.monitor.onLayoutFixChanged(next => {
  layoutFix = next;
  renderLayoutFix();
});

// ---------------------------------------------------------------------------
// Audio devices
// ---------------------------------------------------------------------------

const soundView = createSoundView({
  document,
  bridge: window.monitor.audioDevices,
  isMac,
  formatError,
  showError: message => showNotice(settingsNotice, message)
});

function renderSound() {
  railSound.hidden = !capabilities.audioDevices;
  if (capabilities.audioDevices && audioDevices) soundView.render(audioDevices);
}

// Shortcuts of audio devices, which take precedence over automatic fine-step ones.
const deviceAccelerators = () => (settings?.audioDevices || []).map(({ shortcut }) => shortcut).filter(Boolean);

window.monitor.audioDevices.onChanged(next => {
  audioDevices = next;
  renderSound();
  renderVolumeSource();
});

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

// Monitor settings and app settings each have their own tabs. Returns a function that selects one by name.
function setupSettingsTabs(viewSelector) {
  const tabs = $$(`${viewSelector} .settings-tab`);
  const panes = $$(`${viewSelector} .settings-pane`);
  const select = tabName => {
    tabs.forEach(tab => {
      const isActive = tab.dataset.tab === tabName;
      tab.classList.toggle('active', isActive);
      tab.setAttribute('aria-selected', String(isActive));
    });
    panes.forEach(pane => {
      const isActive = pane.id === `pane-${tabName}`;
      pane.hidden = !isActive;
      pane.classList.toggle('active', isActive);
    });
  };
  tabs.forEach(tab => tab.addEventListener('click', () => select(tab.dataset.tab)));
  return select;
}

const selectMonitorSettingsTab = setupSettingsTabs('#monitor-settings-view');
setupSettingsTabs('#settings-view');

function renderSettings() {
  if (!settings) return;
  themeRadios.forEach(radio => { radio.checked = radio.value === settings.theme; });
  defaultTabRadios.forEach(radio => { radio.checked = radio.value === settings.defaultMainTab; });
  settingSwitches.forEach(input => { input.checked = !!settings[input.dataset.setting]; });
  stepInputs.forEach(input => { input.value = settings[input.dataset.setting]; });
  levelControls.forEach(control => control.labelSteps());
  syncThemeToggle();
  renderWinKeyLock();
  renderLayoutFix();
  renderSound();

  // Render Port Configuration in Settings & Main view
  if (settings.ports) {
    portEnableCbs.forEach(cb => {
      const pConf = settings.ports[cb.dataset.portId];
      if (pConf) cb.checked = pConf.enabled !== false;
    });
    portNameInputs.forEach(input => {
      const pConf = settings.ports[input.dataset.portId];
      if (pConf && pConf.label) input.value = pConf.label;
    });
    inputChips.forEach(chip => {
      const portId = Number(chip.dataset.port);
      const pConf = settings.ports[portId];
      if (pConf) {
        chip.hidden = !pConf.enabled;
        chip.title = `Switch to ${getPortLabel(portId)}`;
        const textSpan = chip.querySelector('span');
        if (textSpan && pConf.label) textSpan.textContent = pConf.label;
      }
    });
    if (currentInput != null) {
      inputValue.textContent = getPortLabel(currentInput);
    }
  }

  // Render Custom Shortcuts
  if (settings.shortcuts) {
    const fineActions = new Set(expandBindings(settings.shortcuts, isMac, deviceAccelerators()).filter(({ fine }) => fine).map(({ action }) => action));
    shortcutKeyInputs.forEach(input => {
      const key = input.dataset.shortcutKey;
      if (settings.shortcuts[key]) input.value = settings.shortcuts[key];
      const fineHint = input.closest?.('.shortcut-config-row')?.querySelector('.shortcut-action-fine');
      if (fineHint) fineHint.hidden = !fineActions.has(key);
    });
  }

  $('#shortcut-desc').textContent = shortcutDescription(settings);
  showNotice($('#shortcut-notice'), shortcutNotice);
  renderFooter();
}

// Returns whether the settings were saved.
async function saveSetting(patch, control) {
  const wasDisabled = control?.disabled;
  if (control) control.disabled = true;
  try {
    const result = await window.monitor.setSettings(patch);
    ({ settings, shortcutNotice } = result);
    showNotice(settingsNotice, result.error);
    return true;
  } catch (error) {
    showNotice(settingsNotice, formatError(error, 'Could not save settings.'));
    return false;
  } finally {
    if (control) control.disabled = wasDisabled;
    renderSettings();
  }
}

themeRadios.forEach(radio => radio.addEventListener('change', () => {
  if (radio.checked) saveSetting({ theme: radio.value });
}));

defaultTabRadios.forEach(radio => radio.addEventListener('change', () => {
  if (radio.checked) {
    saveSetting({ defaultMainTab: radio.value });
    switchMainTab(radio.value);
  }
}));

settingSwitches.forEach(input => input.addEventListener('change', () => {
  saveSetting({ [input.dataset.setting]: input.checked }, input);
}));

stepInputs.forEach(input => input.addEventListener('change', () => {
  saveSetting({ [input.dataset.setting]: Number(input.value) }, input);
}));

portEnableCbs.forEach(cb => cb.addEventListener('change', () => {
  const portId = cb.dataset.portId;
  saveSetting({ ports: { [portId]: { enabled: cb.checked } } }, cb);
}));

portNameInputs.forEach(input => {
  const commit = () => {
    const portId = input.dataset.portId;
    const label = input.value.trim();
    if (label && label !== settings?.ports?.[portId]?.label) {
      saveSetting({ ports: { [portId]: { label } } }, input);
    } else if (!label) {
      input.value = settings?.ports?.[portId]?.label || '';
    }
  };
  input.addEventListener('change', commit);
  input.addEventListener('keydown', e => {
    if (e.key === 'Enter') input.blur();
  });
});

shortcutKeyInputs.forEach(input => {
  const commit = () => {
    const action = input.dataset.shortcutKey;
    const val = input.value.trim();
    if (val && val !== settings?.shortcuts?.[action]) {
      saveSetting({ shortcuts: { [action]: val } }, input);
    } else if (!val) {
      input.value = settings?.shortcuts?.[action] || '';
    }
  };
  input.addEventListener('change', commit);
  input.addEventListener('keydown', e => {
    if (e.key === 'Enter') input.blur();
  });
});

window.monitor.onSettingsChanged(next => {
  ({ settings, shortcutNotice } = next);
  renderSettings();
});

// ---------------------------------------------------------------------------
// Sections (side rail) and the views inside them
// ---------------------------------------------------------------------------

// Monitor settings belong to the Monitor section, so its rail button stays selected there.
const VIEWS = {
  monitor: { element: mainView, section: 'monitor' },
  monitorSettings: { element: $('#monitor-settings-view'), section: 'monitor' },
  sound: { element: $('#sound-view'), section: 'sound' },
  gaming: { element: $('#gaming-view'), section: 'gaming' },
  keyboard: { element: $('#keyboard-view'), section: 'keyboard' },
  settings: { element: $('#settings-view'), section: 'settings' }
};
let currentView = 'monitor';

function showView(name) {
  currentView = name;
  Object.entries(VIEWS).forEach(([key, { element }]) => { element.hidden = key !== name; });
  railButtons.forEach(button => {
    const isCurrent = button.dataset.section === VIEWS[name].section;
    button.setAttribute('aria-current', isCurrent ? 'page' : 'false');
  });
  showNotice(settingsNotice, '');
}

function openMonitorSettings() {
  showView('monitorSettings');
  monitorSettingsBack.focus({ preventScroll: true });
}

function closeMonitorSettings() {
  showView('monitor');
  monitorSettingsOpen.focus({ preventScroll: true });
}

// Each section's name is also the name of its first view.
railButtons.forEach(button => button.addEventListener('click', () => showView(button.dataset.section)));
monitorSettingsOpen.addEventListener('click', openMonitorSettings);
monitorSettingsBack.addEventListener('click', closeMonitorSettings);
window.monitor.onOpenSettings(section => {
  if (section === 'monitorSettings') openMonitorSettings();
  else if (section === 'sound' && capabilities.audioDevices) {
    showView('sound');
    railSound.focus({ preventScroll: true });
  } else if (section === 'gaming' && capabilities.winKeyLock) {
    showView('gaming');
    railGaming.focus({ preventScroll: true });
  } else if (section === 'keyboard' && capabilities.layoutFix) {
    showView('keyboard');
    railKeyboard.focus({ preventScroll: true });
  } else if (section === 'monitor') {
    showView('monitor');
  } else {
    showView('settings');
    railSettings.focus({ preventScroll: true });
  }
});
document.addEventListener('keydown', e => {
  if (e.key !== 'Escape') return;
  if (currentView === 'monitorSettings') closeMonitorSettings();
  else if (currentView === 'settings') showView('monitor');
});

async function loadSettings() {
  try {
    ({ settings, capabilities, shortcutNotice, winKeyLock, layoutFix, audioDevices } = await window.monitor.getSettings());
    syncInputControls();
    if (standbyBtn && !capabilities.power) standbyBtn.title = NOT_AVAILABLE;
    if (!capabilities.mute) muteButton.title = speakerIconBtn.title = NOT_AVAILABLE;
    if (!capabilities.launchAtLogin) {
      const input = $('.switch[data-setting="launchAtLogin"]');
      input.disabled = true;
      $('#row-launchAtLogin').classList.add('unavailable');
    }
    if (settings?.defaultMainTab) {
      switchMainTab(settings.defaultMainTab);
    }
  } catch (error) {
    showNotice(settingsNotice, `Could not load settings: ${formatError(error, 'unexpected error.')}`);
  }
  renderSettings();
}

// ---------------------------------------------------------------------------
// About section
// ---------------------------------------------------------------------------

function formatSupportedFeatures(caps) {
  const features = ['Volume', 'Brightness', 'Contrast', 'Inputs'];
  if (caps?.mute) features.push('Mute');
  if (caps?.power) features.push('Power');
  if (caps?.winKeyLock) features.push('Windows key lock');
  if (caps?.layoutFix) features.push('Layout fix');
  if (caps?.audioDevices) features.push('Audio devices');
  return features.join(', ');
}

async function loadAbout() {
  try {
    if (!window.monitor.getAppInfo) return;
    appInfo = await window.monitor.getAppInfo();
    if (!appInfo) return;

    const versionEl = $('#about-version');
    if (versionEl && appInfo.version) {
      versionEl.textContent = `v${appInfo.version}`;
    }

    const backendEl = $('#monitor-backend');
    if (backendEl && appInfo.backend) {
      backendEl.textContent = appInfo.backend;
    }

    const featuresEl = $('#about-features');
    if (featuresEl && appInfo.capabilities) {
      featuresEl.textContent = formatSupportedFeatures(appInfo.capabilities);
    }

    const runtimeEl = $('#about-runtime');
    if (runtimeEl && appInfo.electronVersion) {
      runtimeEl.textContent = appInfo.nodeVersion
        ? `Electron ${appInfo.electronVersion} · Node ${appInfo.nodeVersion}`
        : `Electron ${appInfo.electronVersion}`;
    }

    const repoEl = $('#about-repo');
    if (repoEl && appInfo.repository) {
      repoEl.textContent = appInfo.repository.replace(/^https?:\/\//, '');
    }
  } catch (error) {
    console.error('Could not load app info:', error);
  }
}

const openFolderBtn = $('#open-config-folder-btn');
const copyDiagnosticsBtn = $('#copy-diagnostics-btn');
const copyDiagnosticsLabel = $('#copy-diagnostics-label');

openFolderBtn?.addEventListener('click', async () => {
  try {
    if (window.monitor.openUserData) {
      const res = await window.monitor.openUserData();
      if (res && res.error) showNotice(settingsNotice, res.error);
    }
  } catch (error) {
    showNotice(settingsNotice, formatError(error, 'Could not open settings folder.'));
  }
});

copyDiagnosticsBtn?.addEventListener('click', async () => {
  try {
    const text = [
      `DeskKit v${appInfo?.version || 'unknown'}`,
      `Platform: ${appInfo?.platform || window.monitor.platform} (${appInfo?.arch || ''})`,
      `Backend: ${appInfo?.backend || 'DDC/CI'}`,
      `Features: ${formatSupportedFeatures(appInfo?.capabilities)}`,
      `Target: ${appInfo?.targetDisplay || 'LG UltraWide 49WQ95C'}`,
      `Protocol: DDC/CI (VCP 0x10 / 0x12 / 0x60 / 0x62 / 0x8D / 0xD6)`,
      `Electron: ${appInfo?.electronVersion || ''}`,
      `Node: ${appInfo?.nodeVersion || ''}`,
      `Repository: ${appInfo?.repository || 'https://github.com/matrostik/deskkit'}`
    ].join('\n');

    if (window.monitor.copyToClipboard) {
      await window.monitor.copyToClipboard(text);
    } else if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
    }

    if (copyDiagnosticsLabel) {
      const original = copyDiagnosticsLabel.textContent;
      copyDiagnosticsLabel.textContent = 'Copied!';
      setTimeout(() => {
        copyDiagnosticsLabel.textContent = original;
      }, 1500);
    }
  } catch (error) {
    showNotice(settingsNotice, `Failed to copy: ${formatError(error, 'clipboard unavailable.')}`);
  }
});

// ---------------------------------------------------------------------------
// Startup
// ---------------------------------------------------------------------------

// One card at a time: every read shares the same DDC/CI connection.
async function refreshAll() {
  for (const control of levelControls) await control.refresh();
  await performInput('read');
}

refreshBtn.addEventListener('click', refreshAll);

syncInputControls();
syncThemeToggle();
loadAbout();
// Port names and steps come from the settings, so load them before the first readings.
loadSettings().then(refreshAll);

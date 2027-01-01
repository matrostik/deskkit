const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { DEFAULTS, createSettingsModel } = require('../src/settings');
const { loadBridge } = require('./helpers/bridge');
const { element } = require('./helpers/element');

async function loadRenderer({ brightnessError = null, contrastError = null, inputError = null, initialSettings = {}, prefersDark = null, initialMuted = false, capabilities = {}, unconfirmed = false, platform = 'win32' } = {}) {
  const nodes = new Map();
  const get = selector => {
    if (!nodes.has(selector)) nodes.set(selector, element({}, selector.replace('#', '')));
    return nodes.get(selector);
  };
  const buttons = [-5, -1, 1, 5].map(step => element({ step: String(step) }));
  const brightnessButtons = [-10, -1, 1, 10].map(step => element({ step: String(step) }));
  const contrastButtons = [-10, -1, 1, 10].map(step => element({ step: String(step) }));
  const inputChips = [15, 16, 17, 18].map(port => element({ port: String(port) }));
  const inputs = ['volumeStep', 'largeVolumeStep', 'shortcutVolumeStep', 'contrastStep', 'largeContrastStep'].map(key => element({ setting: key }));
  const mainTabs = ['all', 'audio', 'picture', 'inputs'].map(mainTab => element({ mainTab }));
  const defaultTabRadios = ['all', 'audio', 'picture', 'inputs'].map(val => {
    const el = element();
    el.value = val;
    return el;
  });
  const settingsTabs = names => ({ tabs: names.map(tab => element({ tab })), panes: names.map(name => element({}, `pane-${name}`)) });
  const monitorSettings = settingsTabs(['monitor-general', 'steps', 'ports', 'shortcuts']);
  const appSettings = settingsTabs(['general', 'about']);
  const railButtons = ['monitor', 'sound', 'gaming', 'keyboard', 'settings'].map(section => element({ section }));
  const documentListeners = {};
  const portEnableCbs = [15, 16, 17, 18].map(pId => element({ portId: String(pId) }));
  const portNameInputs = [15, 16, 17, 18].map(pId => element({ portId: String(pId) }));
  const shortcutKeyInputs = ['volumeUp', 'volumeDown', 'brightnessUp', 'brightnessDown'].map(sKey => element({ shortcutKey: sKey }));
  // As in index.html: the Windows hotkeys, each followed by its label.
  const hotkeyRadios = [['ctrl-alt-space', 'Ctrl+Alt+Space'], ['pause', 'Pause']].map(([value, label]) => (
    Object.assign(element(), { value, nextElementSibling: { textContent: label } })
  ));

  let settings = { ...DEFAULTS, volumeStep: 3, largeVolumeStep: 9, shortcutVolumeStep: 7, brightnessStep: 2, largeBrightnessStep: 20, contrastStep: 2, largeContrastStep: 15, shortcutsEnabled: true, ...initialSettings };
  const writes = [];
  const muteWrites = [];
  const brightnessWrites = [];
  const contrastWrites = [];
  const inputWrites = [];
  const powerWrites = [];
  const settingPatches = [];
  let failSave = false;
  let wheelCallback;
  // Answer one feature channel the way the main process does.
  const feature = (readResult, setWrites, { error = null, reply = {} } = {}) => ({ operation, value }) => {
    if (error) throw new Error(error);
    if (operation === 'read') return readResult;
    if (operation === 'set') { setWrites.push(value); return { current: value, requested: value, confirmed: true, ...reply }; }
    muteWrites.push(operation === 'mute');
    return { ...readResult, muted: operation === 'mute' };
  };
  const bridge = loadBridge({
    volume: feature({ current: 50, muted: initialMuted }, writes, { reply: { muted: false } }),
    brightness: feature({ current: 75, requested: null }, brightnessWrites, { error: brightnessError }),
    contrast: feature({ current: 70, requested: null }, contrastWrites, { error: contrastError }),
    input: feature({ current: 15, maximum: 18 }, inputWrites, { error: inputError, reply: unconfirmed ? { current: null, confirmed: false } : {} }),
    power: feature({ current: 1, maximum: 5 }, powerWrites, { reply: unconfirmed ? { current: null, confirmed: false } : {} }),
    'settings-get': () => ({ settings, capabilities: { launchAtLogin: true, mute: true, power: true, ...capabilities } }),
    'settings-set': patch => {
      if (failSave) throw new Error('Could not save settings');
      settingPatches.push(patch);
      // The settings store merges shortcuts and ports one entry at a time.
      settings = { ...settings, ...patch, shortcuts: { ...settings.shortcuts, ...patch.shortcuts } };
      return { settings };
    },
    'app-info': () => ({ name: 'DeskKit', version: '0.0.0', platform })
  }, platform);
  const document = {
    querySelector: get,
    querySelectorAll: selector => ({
      '#volume-card .step-btn': buttons,
      '#brightness-card .step-btn': brightnessButtons,
      '#contrast-card .step-btn': contrastButtons,
      '#input-card .input-chip': inputChips,
      '.step-input[data-setting]': inputs,
      '.main-tab': mainTabs,
      'input[name="defaultMainTab"]': defaultTabRadios,
      '#monitor-settings-view .settings-tab': monitorSettings.tabs,
      '#monitor-settings-view .settings-pane': monitorSettings.panes,
      '#settings-view .settings-tab': appSettings.tabs,
      '#settings-view .settings-pane': appSettings.panes,
      '.rail-btn': railButtons,
      '.port-enable-cb[data-port-id]': portEnableCbs,
      '.port-name-input[data-port-id]': portNameInputs,
      '.shortcut-key-input[data-shortcut-key]': shortcutKeyInputs,
      'input[name="layoutFixHotkey"]': hotkeyRadios
    })[selector] || [],
    createElement: () => element(), documentElement: element(), body: element(),
    addEventListener(name, callback) { documentListeners[name] = callback; }
  };
  const mockWindow = { monitor: bridge.monitor };
  if (prefersDark !== null) {
    mockWindow.matchMedia = () => ({ matches: prefersDark, addEventListener() {} });
  }
  const context = vm.createContext({
    window: mockWindow, document, console, clearTimeout() {},
    setTimeout(callback) { wheelCallback = callback; }
  });
  // Same scripts, in the same order, as index.html.
  for (const [, script] of fs.readFileSync(require.resolve('../src/index.html'), 'utf8').matchAll(/<script src="([^"]+)"/g)) {
    vm.runInContext(fs.readFileSync(require.resolve(`../src/${script}`), 'utf8'), context);
  }
  await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setImmediate(resolve));
  return {
    get, buttons, brightnessButtons, contrastButtons, inputChips, inputs, hotkeyRadios,
    mainTabs, defaultTabRadios, monitorSettings, appSettings, railButtons,
    pressKey: key => documentListeners.keydown({ key }), portEnableCbs, portNameInputs, shortcutKeyInputs,
    writes, muteWrites, brightnessWrites, contrastWrites, inputWrites, powerWrites, settingPatches,
    push: bridge.push, changeSettings: (next, shortcutNotice = null) => bridge.push('settings-changed', { settings: next, shortcutNotice }), flushWheel: () => wheelCallback(), failSave: () => { failSave = true; }
  };
}

test('titlebar button toggles the Windows key lock and shows its live state', async () => {
  const ui = await loadRenderer({ capabilities: { winKeyLock: true } });
  const button = ui.get('#win-key-lock-toggle');
  assert.equal(button.hidden, false);
  assert.equal(button.attributes['aria-pressed'], 'false');
  await button.listeners.click();
  assert.deepEqual(ui.settingPatches, [{ winKeyLockEnabled: true }]);
  assert.equal(button.attributes['aria-pressed'], 'true');

  ui.push('win-key-lock-changed', { state: 'armed', error: null });
  assert.equal(ui.get('#win-key-lock-status').textContent, 'Left Windows key: waiting for a full-screen app');
  ui.push('win-key-lock-changed', { state: 'blocking', error: null });
  assert.equal(button.dataset.state, 'blocking');
  assert.equal(button.title, 'Windows key lock: Left Windows key blocked now');
  ui.push('win-key-lock-changed', { state: 'error', error: 'It broke' });
  assert.equal(ui.get('#win-key-lock-status').textContent, 'It broke');
});

test('Windows key lock controls are hidden where it is not supported', async () => {
  const ui = await loadRenderer();
  assert.equal(ui.get('#win-key-lock-toggle').hidden, true);
  assert.equal(ui.get('#rail-gaming').hidden, true);
});

const LANGUAGES = [
  { tag: 'en', name: 'English', hasDictionary: true },
  { tag: 'he', name: 'Hebrew', hasDictionary: false }
];
const texts = node => [node.textContent, ...node.children.flatMap(texts)].filter(Boolean);

test('the Keyboard section shows the live state and the installed languages', async () => {
  const ui = await loadRenderer({ capabilities: { layoutFix: true } });
  const languages = ui.get('#layout-fix-languages');
  const hint = ui.get('#layout-fix-languages-hint');
  const state = () => ui.get('#layout-fix-status').textContent;
  assert.equal(ui.get('#rail-keyboard').hidden, false);
  assert.equal(state(), 'Off');
  assert.match(hint.textContent, /Turn on Layout fix/);

  ui.push('layout-fix-changed', { state: 'paused', error: null, app: 'Code.exe', languages: LANGUAGES });
  assert.equal(state(), 'Paused in Code.exe');
  assert.deepEqual(languages.children.map(texts), [['English'], ['Hebrew', 'Hotkey only: Windows has no dictionary for it']]);
  const rows = languages.children;
  ui.push('layout-fix-changed', { state: 'active', error: null, app: '', languages: LANGUAGES });
  assert.equal(state(), 'On');
  assert.equal(languages.children, rows, 'unchanged rows keep the focus');

  const hebrew = languages.children[1].children[1];
  hebrew.checked = false;
  await hebrew.listeners.change();
  assert.deepEqual(ui.settingPatches, [{ layoutFixExcludedLanguages: ['he'] }]);
  assert.match(hint.textContent, /at least two/);
  ui.push('layout-fix-changed', { state: 'error', error: 'It broke' });
  assert.equal(state(), 'It broke');
});

test('paused apps can be added and removed, and a refused name stays in the box', async () => {
  const ui = await loadRenderer({ capabilities: { layoutFix: true }, initialSettings: { layoutFixPausedApps: ['A.exe'] } });
  const box = ui.get('#layout-fix-app-name');
  const list = ui.get('#layout-fix-apps');
  const submit = () => ui.get('#layout-fix-add-app').listeners.submit({ preventDefault() {} });
  box.value = '  ';
  await submit();
  box.value = ' Slack ';
  await submit();
  assert.equal(box.value, '');
  assert.deepEqual(list.children.map(row => texts(row)[0]), ['A.exe', 'Slack.exe']);
  await list.children[0].children[1].listeners.click();
  assert.deepEqual(ui.settingPatches, [{ layoutFixPausedApps: ['A.exe', 'Slack.exe'] }, { layoutFixPausedApps: ['Slack.exe'] }]);

  ui.failSave();
  box.value = 'other';
  await submit();
  assert.equal(box.value, 'other');
  assert.equal(ui.get('#settings-notice').hidden, false);
});

test('macOS: the Keyboard section offers macOS hotkeys, app names and the permission state', async () => {
  const mac = createSettingsModel('darwin');
  const ui = await loadRenderer({
    platform: 'darwin', capabilities: { layoutFix: true },
    initialSettings: { layoutFixHotkey: mac.DEFAULTS.layoutFixHotkey, layoutFixPausedApps: ['Terminal'] }
  });
  assert.deepEqual(ui.hotkeyRadios.map(radio => radio.value), [...mac.LAYOUT_FIX_HOTKEYS]);
  assert.deepEqual(ui.hotkeyRadios.map(radio => radio.nextElementSibling.textContent), ['⌃⇧Space', '⌥⇧Space']);
  assert.deepEqual(ui.hotkeyRadios.map(radio => radio.checked), [true, false]);
  ui.hotkeyRadios[1].checked = true;
  await ui.hotkeyRadios[1].listeners.change();

  const box = ui.get('#layout-fix-app-name');
  box.value = ' Visual Studio Code ';
  await ui.get('#layout-fix-add-app').listeners.submit({ preventDefault() {} });
  assert.deepEqual(ui.settingPatches, [{ layoutFixHotkey: 'option-shift-space' }, { layoutFixPausedApps: ['Terminal', 'Visual Studio Code'] }]);

  ui.push('layout-fix-changed', { state: 'blocked', error: null, app: '', languages: [] });
  assert.match(ui.get('#layout-fix-status').textContent, /Privacy & Security → System & App Protection Override/);
  ui.push('layout-fix-changed', { state: 'active', error: null, app: '', languages: LANGUAGES });
  assert.deepEqual(texts(ui.get('#layout-fix-languages').children[1]), ['Hebrew', 'Hotkey only: macOS has no dictionary for it']);
});

test('quick changes to a list do not overwrite each other', async () => {
  const ui = await loadRenderer({ capabilities: { layoutFix: true }, initialSettings: { layoutFixPausedApps: ['A.exe', 'B.exe', 'C.exe'] } });
  const [first, second] = ui.get('#layout-fix-apps').children;
  await Promise.all([first.children[1].listeners.click(), second.children[1].listeners.click()]);
  assert.deepEqual(ui.settingPatches.at(-1), { layoutFixPausedApps: ['C.exe'] });
});

test('a stored language tag in another case is the same language', async () => {
  const ui = await loadRenderer({ capabilities: { layoutFix: true }, initialSettings: { layoutFixExcludedLanguages: ['HE'] } });
  ui.push('layout-fix-changed', { state: 'active', error: null, app: '', languages: LANGUAGES });
  const hebrew = ui.get('#layout-fix-languages').children[1].children[1];
  assert.equal(hebrew.checked, false);
  hebrew.checked = true;
  await hebrew.listeners.change();
  assert.deepEqual(ui.settingPatches, [{ layoutFixExcludedLanguages: [] }]);
});

test('the Keyboard section opens from the tray only where it is supported', async () => {
  const ui = await loadRenderer({ capabilities: { layoutFix: true } });
  ui.push('open-settings', 'keyboard');
  assert.deepEqual(visibleViews(ui), ['keyboard-view']);
  assert.deepEqual(currentSections(ui), ['keyboard']);
  const mac = await loadRenderer();
  assert.equal(mac.get('#rail-keyboard').hidden, true);
  mac.push('open-settings', 'keyboard');
  assert.deepEqual(visibleViews(mac), ['settings-view']);
});

// The views that are showing, and the rail section marked as current.
const VIEW_IDS = ['main-view', 'monitor-settings-view', 'gaming-view', 'keyboard-view', 'settings-view'];
const visibleViews = ui => VIEW_IDS.filter(id => !ui.get(`#${id}`).hidden);
const currentSections = ui => ui.railButtons.filter(button => button.attributes['aria-current'] === 'page').map(button => button.dataset.section);

test('side rail shows one section at a time', async () => {
  const ui = await loadRenderer({ capabilities: { winKeyLock: true } });
  assert.equal(ui.get('#rail-gaming').hidden, false);
  const [monitor, , gaming, , settings] = ui.railButtons;
  for (const [button, view] of [[gaming, 'gaming-view'], [settings, 'settings-view'], [monitor, 'main-view']]) {
    button.click();
    assert.deepEqual(visibleViews(ui), [view]);
    assert.deepEqual(currentSections(ui), [button.dataset.section]);
  }
});

test('monitor settings open from the monitor and stay in its section', async () => {
  const ui = await loadRenderer();
  ui.get('#monitor-settings-open').click();
  assert.deepEqual(visibleViews(ui), ['monitor-settings-view']);
  assert.deepEqual(currentSections(ui), ['monitor']);
  ui.get('#monitor-settings-back').click();
  assert.deepEqual(visibleViews(ui), ['main-view']);
});

test('tray Settings opens app settings, and Escape returns to the monitor from either settings view', async () => {
  const ui = await loadRenderer();
  ui.push('open-settings');
  assert.deepEqual(visibleViews(ui), ['settings-view']);
  assert.deepEqual(currentSections(ui), ['settings']);
  ui.pressKey('Escape');
  assert.deepEqual(visibleViews(ui), ['main-view']);

  ui.get('#monitor-settings-open').click();
  ui.pressKey('Enter');
  assert.deepEqual(visibleViews(ui), ['monitor-settings-view']);
  ui.pressKey('Escape');
  assert.deepEqual(visibleViews(ui), ['main-view']);
});

test('tray section actions open Monitor settings and Gaming', async () => {
  const ui = await loadRenderer({ capabilities: { winKeyLock: true } });
  ui.push('open-settings', 'monitorSettings');
  assert.deepEqual(visibleViews(ui), ['monitor-settings-view']);
  assert.deepEqual(currentSections(ui), ['monitor']);

  ui.push('open-settings', 'gaming');
  assert.deepEqual(visibleViews(ui), ['gaming-view']);
  assert.deepEqual(currentSections(ui), ['gaming']);

  const mac = await loadRenderer({ capabilities: { winKeyLock: false } });
  mac.push('open-settings', 'gaming');
  assert.deepEqual(visibleViews(mac), ['settings-view']);
});

test('Escape does not leave the Gaming section', async () => {
  const ui = await loadRenderer({ capabilities: { winKeyLock: true } });
  ui.railButtons[2].click();
  ui.pressKey('Escape');
  assert.deepEqual(visibleViews(ui), ['gaming-view']);
});

test('footer link opens the monitor shortcut settings while shortcuts are off', async () => {
  const ui = await loadRenderer({ initialSettings: { shortcutsEnabled: false } });
  const link = ui.get('#shortcut-footer').children.at(-1);
  assert.equal(link.textContent, 'Enable in Monitor settings');
  link.click();
  assert.deepEqual(visibleViews(ui), ['monitor-settings-view']);
  assert.deepEqual(ui.monitorSettings.panes.filter(pane => !pane.hidden).map(pane => pane.id), ['pane-shortcuts']);
});

test('renderer applies configured fine and large steps to buttons, arrows and wheel', async () => {
  const ui = await loadRenderer();
  assert.deepEqual(ui.buttons.map(button => button.textContent), ['−9', '−3', '+3', '+9']);
  await ui.buttons[2].listeners.click();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(ui.writes.at(-1), 53);
  const slider = ui.get('#volume');
  slider.listeners.keydown({ key: 'ArrowUp', shiftKey: true, preventDefault() {} });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(ui.writes.at(-1), 62);
  slider.listeners.wheel({ deltaY: 1, shiftKey: false, preventDefault() {} });
  ui.flushWheel();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(ui.writes.at(-1), 59);
  slider.value = 99;
  await ui.buttons[3].listeners.click();
  assert.equal(ui.writes.at(-1), 100);
  assert.match(ui.get('#shortcut-desc').textContent, /volume ±7%.*±3%/);
});

test('renderer saves numeric steps, updates live and restores values after save failure', async () => {
  const ui = await loadRenderer();
  const input = ui.inputs[0];
  input.value = '4';
  input.listeners.change();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(ui.buttons[2].textContent, '+4');
  ui.failSave();
  input.value = '8';
  input.listeners.change();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(Number(input.value), 4);
  assert.match(ui.get('#settings-notice').textContent, /Could not save/);
  assert.equal(input.disabled, false);
  ui.changeSettings({ ...DEFAULTS, volumeStep: 6 });
  assert.equal(ui.buttons[2].textContent, '+6');
});

test('brightness card reads the monitor and writes through the brightness bridge', async () => {
  const ui = await loadRenderer();
  assert.equal(ui.get('#brightness-value').textContent, '75%');
  assert.equal(ui.get('#brightness').disabled, false);
  assert.deepEqual(ui.brightnessButtons.map(button => button.textContent), ['−20', '−2', '+2', '+20']);
  const slider = ui.get('#brightness');
  slider.value = '40';
  await slider.listeners.change();
  assert.deepEqual(ui.brightnessWrites, [40]);
  ui.brightnessButtons[3].listeners.click();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(ui.brightnessWrites, [40, 60]);
  slider.listeners.keydown({ key: 'ArrowDown', shiftKey: false, preventDefault() {} });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(ui.brightnessWrites, [40, 60, 58]);
  assert.deepEqual(ui.writes, []);
});

test('brightness failure stays in its card and leaves volume usable', async () => {
  const ui = await loadRenderer({ brightnessError: 'VCP feature unsupported' });
  assert.equal(ui.get('#brightness-value').textContent, '—');
  assert.equal(ui.get('#brightness').disabled, true);
  assert.match(ui.get('#brightness-notice').textContent, /Brightness unavailable: VCP feature unsupported/);
  assert.equal(ui.get('#volume').disabled, false);
  assert.equal(ui.get('#notice').hidden, true);
});

test('contrast card reads the monitor and writes through the contrast bridge', async () => {
  const ui = await loadRenderer();
  assert.equal(ui.get('#contrast-value').textContent, '70%');
  assert.equal(ui.get('#contrast').disabled, false);
  assert.deepEqual(ui.contrastButtons.map(button => button.textContent), ['−15', '−2', '+2', '+15']);
  const slider = ui.get('#contrast');
  slider.value = '65';
  await slider.listeners.change();
  assert.deepEqual(ui.contrastWrites, [65]);
  ui.contrastButtons[3].listeners.click();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(ui.contrastWrites, [65, 80]);
  slider.listeners.keydown({ key: 'ArrowDown', shiftKey: false, preventDefault() {} });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(ui.contrastWrites, [65, 80, 78]);
  assert.deepEqual(ui.writes, []);
});

test('contrast failure stays in its card and leaves other controls usable', async () => {
  const ui = await loadRenderer({ contrastError: 'VCP feature unsupported' });
  assert.equal(ui.get('#contrast-value').textContent, '—');
  assert.equal(ui.get('#contrast').disabled, true);
  assert.match(ui.get('#contrast-notice').textContent, /Contrast unavailable: VCP feature unsupported/);
  assert.equal(ui.get('#volume').disabled, false);
  assert.equal(ui.get('#brightness').disabled, false);
});

test("renderer removes Electron's prefix from error notices", async () => {
  const ui = await loadRenderer({ contrastError: 'Contrast read failed' });
  assert.equal(ui.get('#contrast-notice').textContent, 'Contrast unavailable: Contrast read failed');
});

test('input card reads active input and allows switching port', async () => {
  const ui = await loadRenderer();
  assert.equal(ui.get('#input-value').textContent, 'DisplayPort 1');
  assert.equal(ui.inputChips[0].classList.contains('current'), true);
  await ui.inputChips[2].listeners.click();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(ui.inputWrites, [17]);
  assert.equal(ui.get('#input-value').textContent, 'HDMI 1');
});

test('standby button triggers display power standby mode', async () => {
  const ui = await loadRenderer();
  const standby = ui.get('#standby-btn');
  await standby.listeners.click();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(ui.powerWrites, [4]);
  assert.match(ui.get('#input-notice').textContent, /standby/i);
});

test('main screen category tabs switch and set data-active-tab on main-view', async () => {
  const ui = await loadRenderer();
  const mainView = ui.get('#main-view');

  // Initial state should be 'all'
  assert.equal(mainView.dataset.activeTab, 'all');
  assert.equal(ui.mainTabs[0].classList.contains('active'), true);

  // Switch to audio
  await ui.mainTabs[1].listeners.click();
  assert.equal(mainView.dataset.activeTab, 'audio');
  assert.equal(ui.mainTabs[1].classList.contains('active'), true);
  assert.equal(ui.mainTabs[0].classList.contains('active'), false);

  // Switch to picture
  await ui.mainTabs[2].listeners.click();
  assert.equal(mainView.dataset.activeTab, 'picture');
  assert.equal(ui.mainTabs[2].classList.contains('active'), true);

  // Switch to inputs
  await ui.mainTabs[3].listeners.click();
  assert.equal(mainView.dataset.activeTab, 'inputs');
  assert.equal(ui.mainTabs[3].classList.contains('active'), true);

  // Switch back to all
  await ui.mainTabs[0].listeners.click();
  assert.equal(mainView.dataset.activeTab, 'all');
  assert.equal(ui.mainTabs[0].classList.contains('active'), true);
});

test('main screen category tabs support arrow key navigation', async () => {
  const ui = await loadRenderer();
  const mainView = ui.get('#main-view');

  // From all (index 0), press ArrowRight -> audio (index 1)
  ui.mainTabs[0].listeners.keydown({ key: 'ArrowRight', preventDefault() {} });
  assert.equal(mainView.dataset.activeTab, 'audio');

  // Press ArrowRight -> picture (index 2)
  ui.mainTabs[1].listeners.keydown({ key: 'ArrowRight', preventDefault() {} });
  assert.equal(mainView.dataset.activeTab, 'picture');

  // Press ArrowLeft -> audio (index 1)
  ui.mainTabs[2].listeners.keydown({ key: 'ArrowLeft', preventDefault() {} });
  assert.equal(mainView.dataset.activeTab, 'audio');
});

test('defaultMainTab setting loads configured startup tab', async () => {
  const ui = await loadRenderer({ initialSettings: { defaultMainTab: 'picture' } });
  const mainView = ui.get('#main-view');
  assert.equal(mainView.dataset.activeTab, 'picture');
  assert.equal(ui.mainTabs[2].classList.contains('active'), true);
});

test('monitor and app settings tabs switch independently', async () => {
  const ui = await loadRenderer();
  const active = ({ tabs, panes }) => [
    tabs.filter(tab => tab.classList.contains('active')).map(tab => tab.dataset.tab),
    panes.filter(pane => !pane.hidden).map(pane => pane.id)
  ];
  ui.monitorSettings.tabs[1].click();
  ui.appSettings.tabs[1].click();
  assert.deepEqual(active(ui.monitorSettings), [['steps'], ['pane-steps']]);
  assert.deepEqual(active(ui.appSettings), [['about'], ['pane-about']]);

  ui.monitorSettings.tabs[3].click();
  assert.deepEqual(active(ui.monitorSettings), [['shortcuts'], ['pane-shortcuts']]);
  assert.deepEqual(active(ui.appSettings), [['about'], ['pane-about']]);
});

test('port configuration updates chip visibility, custom names and persists settings', async () => {
  const ui = await loadRenderer();

  // Disable port 16
  const cb16 = ui.portEnableCbs[1];
  cb16.checked = false;
  await cb16.listeners.change();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(ui.inputChips[1].hidden, true);

  // Rename port 15
  const name15 = ui.portNameInputs[0];
  name15.value = 'Gaming PC';
  await name15.listeners.change();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(name15.value, 'Gaming PC');
  assert.equal(ui.get('#input-value').textContent, 'Gaming PC');
});

test('custom shortcuts inputs save new key bindings', async () => {
  const ui = await loadRenderer();
  const inputVolUp = ui.shortcutKeyInputs[0];
  inputVolUp.value = 'Alt+PageUp';
  await inputVolUp.listeners.change();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(inputVolUp.value, 'Alt+PageUp');
});

test('titlebar theme toggle respects system theme and switches between light and dark', async () => {
  const ui = await loadRenderer({ initialSettings: { theme: 'system' }, prefersDark: true });
  const toggle = ui.get('#theme-toggle');
  const sun = ui.get('#theme-icon-sun');
  const moon = ui.get('#theme-icon-moon');

  // System dark -> show sun icon to switch to light
  assert.equal(sun.hidden, false);
  assert.equal(moon.hidden, true);
  assert.equal(toggle.attributes['aria-label'], 'Switch to light theme');

  // Click toggles to light
  await toggle.listeners.click();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(ui.settingPatches.at(-1), { theme: 'light' });
  assert.equal(sun.hidden, true);
  assert.equal(moon.hidden, false);
  assert.equal(toggle.attributes['aria-label'], 'Switch to dark theme');
  assert.equal(toggle.disabled, false);

  // Click again toggles to dark
  await toggle.listeners.click();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(ui.settingPatches.at(-1), { theme: 'dark' });
  assert.equal(sun.hidden, false);
  assert.equal(moon.hidden, true);

  // External settings update syncs icons
  ui.changeSettings({ ...DEFAULTS, theme: 'light' });
  assert.equal(sun.hidden, true);
  assert.equal(moon.hidden, false);
});

test('mute button mutes an unmuted monitor and then unmutes it', async () => {
  const ui = await loadRenderer();
  await ui.get('#mute').listeners.click();
  assert.equal(ui.get('#mute-label').textContent, 'Unmute');
  await ui.get('#mute').listeners.click();
  assert.equal(ui.get('#mute-label').textContent, 'Mute');
  assert.deepEqual(ui.muteWrites, [true, false]);
});

test('mute button unmutes a monitor that was already muted', async () => {
  const ui = await loadRenderer({ initialMuted: true });
  await ui.get('#mute').listeners.click();
  assert.deepEqual(ui.muteWrites, [false]);
  assert.equal(ui.get('#status').textContent, 'DDC/CI ready');
});

test('level changes made outside the window update their cards', async () => {
  const ui = await loadRenderer();
  ui.push('volume-changed', { current: 33, muted: true });
  ui.push('brightness-changed', { current: 44 });
  ui.push('contrast-changed', { current: 55 });
  assert.deepEqual(['#value', '#brightness-value', '#contrast-value'].map(id => ui.get(id).textContent), ['33%', '44%', '55%']);
  assert.equal(ui.get('#mute-label').textContent, 'Unmute');
});

test('unconfirmed input and standby changes are shown as requested', async () => {
  const ui = await loadRenderer({ unconfirmed: true });
  await ui.inputChips[2].listeners.click();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(ui.get('#input-notice').textContent, 'Switch requested: HDMI 1');
  assert.equal(ui.get('#input-value').textContent, '—');
  assert.equal(ui.inputChips.some(chip => chip.classList.contains('current')), false);
  await ui.get('#standby-btn').listeners.click();
  assert.equal(ui.get('#input-notice').textContent, 'Standby requested.');
});

test('features the system does not support are disabled and say why', async () => {
  const ui = await loadRenderer({ initialMuted: null, capabilities: { mute: false, power: false } });
  for (const id of ['#standby-btn', '#mute']) {
    assert.equal(ui.get(id).disabled, true);
    assert.match(ui.get(id).title, /Not available on/);
  }
  assert.equal(ui.inputChips[0].disabled, false);
});

const footerText = ui => ui.get('#shortcut-footer').children.map(child => child.textContent ?? child).join('');

test('shortcut hints follow the configured keys', async () => {
  const ui = await loadRenderer();
  assert.equal(footerText(ui), 'CtrlAlt↑↓ volume ±7%  ·  ←→ brightness ±5%');
  const custom = { volumeUp: 'Alt+PageUp', volumeDown: 'Alt+PageDown', brightnessUp: 'Alt+Shift+PageUp', brightnessDown: 'Ctrl+B' };
  ui.changeSettings({ ...DEFAULTS, shortcutsEnabled: true, shortcuts: custom });
  assert.equal(footerText(ui), 'AltPageUp/PageDown volume ±2%  ·  AltShiftPageUp / CtrlB brightness ±5%');
  assert.equal(ui.get('#shortcut-desc').textContent, 'Alt+PageUp/PageDown volume ±2%, Alt+Shift+PageUp and Ctrl+B brightness ±5%');
});

test('settings name shortcuts that are not working', async () => {
  const ui = await loadRenderer();
  assert.equal(ui.get('#shortcut-notice').hidden, true);
  ui.changeSettings(DEFAULTS, 'Not working: Ctrl+Alt+↑');
  assert.equal(ui.get('#shortcut-notice').hidden, false);
  assert.match(ui.get('#shortcut-notice').textContent, /Ctrl\+Alt\+↑/);
});

test('input buttons use the configured port name in their tooltip', async () => {
  const ui = await loadRenderer();
  assert.equal(ui.inputChips[3].title, 'Switch to USB-C');
  ui.changeSettings({ ...DEFAULTS, ports: { ...DEFAULTS.ports, 18: { enabled: true, label: 'MacBook' } } });
  assert.equal(ui.inputChips[3].title, 'Switch to MacBook');
});

test('the volume card names another output, and the badge keeps describing the monitor', async () => {
  const ui = await loadRenderer({ capabilities: { audioDevices: true } });
  assert.equal(ui.get('#volume-label').textContent, 'Speaker volume');
  ui.push('audio-devices-changed', { state: 'ready', error: null, devices: [
    { id: 'hx', kind: 'output', name: 'Headset', windowsName: 'Speakers', shortcut: '', connected: true, isDefault: true }
  ] });
  ui.push('volume-changed', { current: 24, muted: false, source: 'output' });
  assert.equal(ui.get('#volume-label').textContent, 'Volume · Headset');
  assert.equal(ui.get('#value').textContent, '24%');
  assert.equal(ui.get('#status').textContent, 'DDC/CI ready');
  ui.push('volume-target-changed'); // Back on the monitor: read it again.
  await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(ui.get('#volume-label').textContent, 'Speaker volume');
  assert.equal(ui.get('#value').textContent, '50%');
});

test('without a monitor, the badge says so while the volume of another output works', async () => {
  const ui = await loadRenderer({ brightnessError: 'No display' });
  ui.push('volume-changed', { current: 24, muted: false, source: 'output' });
  assert.equal(ui.get('#status').textContent, 'Display unavailable');
  assert.equal(ui.get('#volume').disabled, false);
});

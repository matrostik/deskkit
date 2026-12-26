const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createLevelControl } = require('../src/level-control');
const { element } = require('./helpers/element');

const settle = () => new Promise(resolve => setImmediate(resolve));

// With `manual`, each bridge call waits until its entry in `calls` is resolved or rejected.
async function setup({ level = 50, connect = true } = {}) {
  const calls = [];
  const states = [];
  let push;
  const call = operation => value => new Promise((resolve, reject) => {
    calls.push({
      operation, value,
      reply: async result => { resolve(result); await settle(); },
      fail: async (message = 'No reply') => { reject(new Error(message)); await settle(); }
    });
  });
  const elements = {
    slider: element(), value: element(), notice: element(),
    stepButtons: [-10, -1, 1, 10].map(step => element({ step: String(step) })),
    presetChips: [25, 50].map(val => element({ val: String(val) }))
  };
  const control = createLevelControl({
    name: 'Brightness', elements,
    bridge: { read: call('read'), set: call('set'), onChanged: callback => { push = callback; } },
    steps: () => ({ fine: 2, large: 20 }),
    formatError: error => error.message,
    onState: state => states.push(state)
  });
  control.refresh();
  if (connect) await calls.shift().reply({ current: level });
  return {
    control, calls, states, push: result => push(result), ...elements,
    drag: value => { elements.slider.value = value; elements.slider.listeners.input(); },
    drop: () => elements.slider.listeners.change(),
    wheel: deltaY => elements.slider.listeners.wheel({ deltaY, preventDefault() {} })
  };
}

test('is disabled until the first reading, then shows it', async () => {
  const ui = await setup({ connect: false });
  assert.equal(ui.states.at(-1).status, 'busy');
  assert.equal(ui.slider.disabled, true);
  await ui.calls[0].reply({ current: 50 });
  assert.equal(ui.value.textContent, '50%');
  assert.equal(ui.slider.disabled, false);
  assert.equal(ui.presetChips[1].classList.contains('current'), true);
});

test('quick clicks all count, and an older result does not move the slider back', async () => {
  const ui = await setup();
  for (let i = 0; i < 3; i++) ui.stepButtons[2].click();
  assert.equal(ui.value.textContent, '53%');
  assert.equal(ui.stepButtons[2].disabled, false);
  assert.deepEqual(ui.calls.map(call => call.value), [51, 52, 53]);
  await ui.calls[0].reply({ current: 51, requested: 51 });
  assert.equal(ui.value.textContent, '53%');
  assert.equal(ui.states.at(-1).status, 'busy');
  await ui.calls[1].reply({ current: 53, requested: 53 });
  await ui.calls[2].reply({ current: 53, requested: 53 });
  assert.equal(ui.states.at(-1).status, 'connected');
});

test('shows the confirmed value when it differs from the target', async () => {
  const ui = await setup();
  ui.presetChips[0].click();
  await ui.calls[0].reply({ current: 30, requested: 25 });
  assert.equal(ui.value.textContent, '30%');
  assert.match(ui.notice.textContent, /Requested 25%.*reports 30%/);
});

test('a failed change reads again and stays usable if the monitor answers', async () => {
  const ui = await setup();
  ui.presetChips[0].click();
  await ui.calls[0].fail('Write failed');
  assert.equal(ui.calls[1].operation, 'read');
  await ui.calls[1].reply({ current: 50 });
  assert.equal(ui.value.textContent, '50%');
  assert.equal(ui.slider.disabled, false);
  assert.equal(ui.notice.textContent, 'Could not change brightness: Write failed');
});

test('a failed change disables the card if the monitor does not answer', async () => {
  const ui = await setup();
  ui.presetChips[0].click();
  await ui.calls[0].fail('Write failed');
  await ui.calls[1].fail();
  assert.equal(ui.value.textContent, '—');
  assert.equal(ui.slider.disabled, true);
  assert.equal(ui.notice.textContent, 'Brightness unavailable: Write failed');
  assert.equal(ui.states.at(-1).status, 'disconnected');
  ui.push({ current: 40 });
  assert.equal(ui.slider.disabled, false);
});

test('a new change during recovery wins over the recovery reading', async () => {
  const ui = await setup();
  ui.presetChips[0].click();
  await ui.calls[0].fail();
  ui.stepButtons[3].click();
  await ui.calls[1].reply({ current: 50 });
  assert.equal(ui.value.textContent, '35%');
  await ui.calls[2].reply({ current: 35, requested: 35 });
  assert.equal(ui.notice.textContent, '');
});

test('outside changes update the card, except over a pending command or a drag', async () => {
  const ui = await setup();
  ui.push({ current: 60 });
  assert.equal(ui.value.textContent, '60%');
  ui.drag(70);
  ui.push({ current: 10 });
  assert.equal(ui.value.textContent, '70%');
  ui.drop();
  ui.push({ current: 10 });
  assert.equal(ui.value.textContent, '70%');
  assert.deepEqual(ui.calls.map(call => call.value), [70]);
});

test('arrow keys use the fine step and Shift uses the large one', async () => {
  const ui = await setup();
  const press = (key, shiftKey) => ui.slider.listeners.keydown({ key, shiftKey, preventDefault() {} });
  press('ArrowUp', false);
  press('ArrowLeft', true);
  press('Tab', false);
  assert.deepEqual(ui.calls.map(call => call.value), [52, 32]);
});

test('scrolling sends only the final level, and a click replaces it', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const ui = await setup();
  ui.wheel(-1);
  ui.wheel(-1);
  t.mock.timers.tick(80);
  assert.deepEqual(ui.calls.map(call => call.value), [54]);
  ui.wheel(-1);
  ui.presetChips[0].click();
  t.mock.timers.tick(80);
  assert.deepEqual(ui.calls.map(call => call.value), [54, 25]);
});

test('an extra command such as mute reports mute but never moves the slider', async () => {
  const ui = await setup();
  ui.presetChips[0].click();
  let finish;
  ui.control.run(() => new Promise(resolve => { finish = resolve; }), { busyText: 'Muting…', action: 'mute' });
  assert.equal(ui.states.at(-1).busyText, 'Muting…');
  finish({ current: 50, muted: true });
  await settle();
  assert.equal(ui.value.textContent, '25%');
  assert.equal(ui.states.at(-1).muted, true);
});

test('an outside change during a mute updates the level, so the next step starts from it', async () => {
  const ui = await setup();
  let finish;
  ui.control.run(() => new Promise(resolve => { finish = resolve; }), { busyText: 'Muting…', action: 'mute' });
  ui.push({ current: 20, muted: false });
  assert.equal(ui.value.textContent, '20%');
  finish({ current: 20, muted: true });
  await settle();
  assert.equal(ui.value.textContent, '20%');
  ui.stepButtons[2].click();
  assert.equal(ui.calls.at(-1).value, 21);
});

for (const order of ['before', 'after']) {
  test(`a mute failure is named and leaves a level change started ${order} it alone`, async () => {
    const ui = await setup();
    let fail;
    const mute = () => ui.control.run(() => new Promise((_resolve, reject) => { fail = reject; }), { busyText: 'Muting…', action: 'mute' });
    if (order === 'after') mute();
    ui.presetChips[0].click();
    if (order === 'before') mute();
    fail(new Error('No reply'));
    await settle();
    assert.equal(ui.value.textContent, '25%');
    assert.deepEqual(ui.calls.map(call => call.operation), ['set']);
    await ui.calls[0].reply({ current: 25, requested: 25 });
    assert.equal(ui.value.textContent, '25%');
    assert.equal(ui.notice.textContent, 'Could not mute: No reply');
  });
}

test('a mute failure on its own reads the monitor again', async () => {
  const ui = await setup();
  ui.control.run(async () => { throw new Error('No reply'); }, { busyText: 'Muting…', action: 'mute' });
  await settle();
  await ui.calls[0].reply({ current: 45 });
  assert.equal(ui.value.textContent, '45%');
  assert.equal(ui.notice.textContent, 'Could not mute: No reply');
  assert.equal(ui.slider.disabled, false);
});

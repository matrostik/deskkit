'use strict';

const WHEEL_SETTLE_MS = 80;
const clampLevel = level => Math.max(0, Math.min(100, level));

/**
 * One card that shows and changes a monitor level (volume, brightness or contrast).
 *
 * The card shows a new target at once and stays usable while it is sent; the main process merges quick changes.
 * Only the newest level command decides what is shown. If a change fails, the monitor is read once more:
 * the card shows the real value if it answers, and is disabled if it does not.
 *
 * - elements: { slider, value, notice, stepButtons, presetChips }
 * - bridge: { read, set, onChanged }
 * - steps: () => ({ fine, large })
 * - onState: called after every update with { level, muted, status, busyText },
 *   where status is 'busy', 'connected' or 'disconnected' and `muted` is null when unknown.
 */
function createLevelControl({ name, elements, bridge, steps, formatError, onState = () => {} }) {
  const { slider, value, notice, stepButtons, presetChips } = elements;
  let connected = false;
  let muted = null;
  let pending = 0;
  let busyText = '';
  let newest = 0; // Identifies the newest level command; results of older ones must not move the slider back.
  let drafting = false; // The user is still dragging or scrolling, so the shown level is not sent yet.
  let wheelTimer = null;

  function showLevel(level) {
    slider.value = level;
    value.textContent = `${level}%`;
    slider.style.setProperty('--vol-percent', `${level}%`);
    presetChips.forEach(chip => chip.classList.toggle('current', Number(chip.dataset.val) === level));
  }

  function showNotice(message) {
    notice.textContent = message || '';
    notice.hidden = !message;
  }

  function update() {
    [slider, ...stepButtons, ...presetChips].forEach(control => { control.disabled = !connected; });
    const status = pending ? 'busy' : (connected ? 'connected' : 'disconnected');
    onState({ level: Number(slider.value), muted, status, busyText });
  }

  function accept(result, { showsLevel }) {
    connected = true;
    muted = typeof result.muted === 'boolean' ? result.muted : null;
    if (showsLevel && !drafting) showLevel(result.current);
  }

  function disconnect(error) {
    connected = false;
    drafting = false;
    clearTimeout(wheelTimer);
    value.textContent = '—';
    showNotice(`${name} unavailable: ${formatError(error, 'the monitor did not respond.')}`);
  }

  async function recover(error, id) {
    try {
      const reading = await bridge.read();
      if (id !== newest) return;
      accept(reading, { showsLevel: true });
      showNotice(`Could not change ${name.toLowerCase()}: ${formatError(error, 'the monitor did not respond.')}`);
    } catch {
      if (id === newest) disconnect(error);
    }
  }

  async function run(command, { changesLevel = false, isRead = false, text = 'Syncing…' } = {}) {
    if (changesLevel || isRead) newest += 1;
    const id = newest;
    pending += 1;
    busyText = text;
    update();
    try {
      const result = await command();
      accept(result, { showsLevel: (changesLevel || isRead) && id === newest });
      if (id === newest) {
        const mismatch = changesLevel && result.requested != null && result.current !== result.requested;
        showNotice(mismatch ? `Requested ${result.requested}%, but the monitor reports ${result.current}%.` : '');
      }
    } catch (error) {
      if (id === newest) {
        if (isRead) disconnect(error);
        else await recover(error, id);
      }
    } finally {
      pending -= 1;
      update();
    }
  }

  // Show a level that has not been sent yet.
  function draft(level) {
    drafting = true;
    showLevel(level);
    update();
  }

  function commit(level) {
    clearTimeout(wheelTimer);
    drafting = false;
    showLevel(level);
    return run(() => bridge.set(level), { changesLevel: true });
  }

  const shifted = delta => clampLevel(Number(slider.value) + delta);
  const stepSize = event => (event.shiftKey ? steps().large : steps().fine);

  stepButtons.forEach(button => button.addEventListener('click', () => commit(shifted(Number(button.dataset.step)))));
  presetChips.forEach(chip => chip.addEventListener('click', () => commit(Number(chip.dataset.val))));

  slider.addEventListener('input', () => draft(Number(slider.value)));
  slider.addEventListener('change', () => commit(Number(slider.value)));
  // A drag that ends where it started sends no change event.
  slider.addEventListener('pointerup', () => { drafting = false; });
  slider.addEventListener('pointercancel', () => { drafting = false; });

  slider.addEventListener('keydown', event => {
    const direction = { ArrowUp: 1, ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1 }[event.key];
    if (!direction) return;
    event.preventDefault();
    commit(shifted(direction * stepSize(event)));
  });

  slider.addEventListener('wheel', event => {
    event.preventDefault();
    if (!connected) return;
    const target = shifted((event.deltaY < 0 ? 1 : -1) * stepSize(event));
    draft(target);
    clearTimeout(wheelTimer);
    wheelTimer = setTimeout(() => commit(target), WHEEL_SETTLE_MS);
  }, { passive: false });

  // Changes made by shortcuts or the system volume. While a command is pending, its own result is newer.
  bridge.onChanged(result => {
    if (pending) return;
    accept(result, { showsLevel: true });
    showNotice('');
    update();
  });

  return {
    refresh: () => run(bridge.read, { isRead: true }),

    // Run another command on the same feature, such as mute. It never moves the slider.
    run: (command, text) => run(command, { text }),

    // Show the configured fine and large step on each ± button.
    labelSteps() {
      const { fine, large } = steps();
      stepButtons.forEach(button => {
        const direction = Math.sign(Number(button.dataset.step));
        const step = button.classList.contains('step-fine') ? fine : large;
        button.dataset.step = String(direction * step);
        button.textContent = `${direction < 0 ? '−' : '+'}${step}`;
        button.title = `${direction < 0 ? 'Decrease' : 'Increase'} by ${step}%`;
      });
    }
  };
}

if (typeof module !== 'undefined') module.exports = { createLevelControl };

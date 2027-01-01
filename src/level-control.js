'use strict';

const WHEEL_SETTLE_MS = 80;
const ARROW_DIRECTIONS = Object.freeze({ ArrowUp: 1, ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1 });

// What the card shows. Knows nothing about commands.
function createLevelView({ slider, value, notice, stepButtons, presetChips }) {
  return {
    level: () => Number(slider.value),
    showLevel(level) {
      slider.value = level;
      value.textContent = `${level}%`;
      slider.style.setProperty('--vol-percent', `${level}%`);
      presetChips.forEach(chip => chip.classList.toggle('current', Number(chip.dataset.val) === level));
    },
    showUnknown() {
      value.textContent = '—';
    },
    showNotice(message) {
      notice.textContent = message || '';
      notice.hidden = !message;
    },
    setEnabled(enabled) {
      [slider, ...stepButtons, ...presetChips].forEach(control => { control.disabled = !enabled; });
    }
  };
}

/**
 * Turn buttons, chips, slider, arrow keys and wheel into levels.
 * `onDraft(level)` shows a level that is not sent yet, `onCommit(level)` sends one, and `onDraftEnd()` follows a drag
 * that may not send anything. Returns { cancelScroll } to drop a scroll that has not been sent.
 */
function bindLevelInputs({ slider, stepButtons, presetChips }, { steps, isEnabled, onDraft, onCommit, onDraftEnd }) {
  let wheelTimer = null;
  const cancelScroll = () => clearTimeout(wheelTimer);
  const commit = level => {
    cancelScroll();
    onCommit(level);
  };
  const shifted = delta => Math.max(0, Math.min(100, Number(slider.value) + delta));
  const stepSize = event => (event.shiftKey ? steps().large : steps().fine);

  stepButtons.forEach(button => button.addEventListener('click', () => commit(shifted(Number(button.dataset.step)))));
  presetChips.forEach(chip => chip.addEventListener('click', () => commit(Number(chip.dataset.val))));

  slider.addEventListener('input', () => onDraft(Number(slider.value)));
  slider.addEventListener('change', () => commit(Number(slider.value)));
  // A drag that ends where it started sends no change event.
  slider.addEventListener('pointerup', onDraftEnd);
  slider.addEventListener('pointercancel', onDraftEnd);

  slider.addEventListener('keydown', event => {
    const direction = ARROW_DIRECTIONS[event.key];
    if (!direction) return;
    event.preventDefault();
    commit(shifted(direction * stepSize(event)));
  });

  slider.addEventListener('wheel', event => {
    event.preventDefault();
    if (!isEnabled()) return;
    const target = shifted((event.deltaY < 0 ? 1 : -1) * stepSize(event));
    onDraft(target);
    cancelScroll();
    wheelTimer = setTimeout(() => commit(target), WHEEL_SETTLE_MS);
  }, { passive: false });

  return { cancelScroll };
}

// Show the configured fine and large step on each ± button.
function labelStepButtons(stepButtons, { fine, large }) {
  stepButtons.forEach(button => {
    const direction = Math.sign(Number(button.dataset.step));
    const step = button.classList.contains('step-fine') ? fine : large;
    button.dataset.step = String(direction * step);
    button.textContent = `${direction < 0 ? '−' : '+'}${step}`;
    button.title = `${direction < 0 ? 'Decrease' : 'Increase'} by ${step}%`;
  });
}

/**
 * One card that shows and changes a monitor level (volume, brightness or contrast).
 *
 * The card shows a new target at once and stays usable while it is sent; the main process merges quick changes.
 * Only the newest level command decides what is shown. If a command fails, the monitor is read once more:
 * the card shows the real value if it answers, and is disabled if it does not.
 *
 * - elements: { slider, value, notice, stepButtons, presetChips }
 * - bridge: { read, set, onChanged }
 * - steps: () => ({ fine, large })
 * - onState: called after every update with { level, muted, source, status, busyText },
 *   where status is 'busy', 'connected' or 'disconnected' and `muted` is null when unknown.
 *   `source` is 'monitor', or 'output' when the level belongs to another sound output.
 */
function createLevelControl({ name, elements, bridge, steps, formatError, onState = () => {} }) {
  const view = createLevelView(elements);
  let connected = false;
  let muted = null;
  let source = 'monitor';
  let pending = 0;
  let pendingLevels = 0; // Of `pending`, how many read or set the level.
  let busyText = '';
  let newest = 0; // Identifies the newest level command; results of older ones must not move the slider back.
  let drafting = false; // The user is still dragging or scrolling, so the shown level is not sent yet.
  let extraError = ''; // Why an extra command failed. Kept when a level command around it succeeds.

  const reason = error => formatError(error, 'the monitor did not respond.');

  function update() {
    view.setEnabled(connected);
    const status = pending ? 'busy' : (connected ? 'connected' : 'disconnected');
    onState({ level: view.level(), muted, source, status, busyText });
  }

  function accept(result, { showsLevel }) {
    connected = true;
    muted = typeof result.muted === 'boolean' ? result.muted : null;
    source = result.source ?? 'monitor';
    if (showsLevel && !drafting) view.showLevel(result.current);
  }

  function disconnect(error) {
    connected = false;
    source = 'monitor'; // Other outputs always answer.
    drafting = false;
    inputs.cancelScroll();
    view.showUnknown();
    view.showNotice(`${name} unavailable: ${reason(error)}`);
  }

  // Track a command from start to finish, so the card is busy exactly while something is pending.
  async function track(text, isLevel, work) {
    pending += 1;
    if (isLevel) pendingLevels += 1;
    busyText = text;
    extraError = '';
    update();
    try {
      await work();
    } finally {
      pending -= 1;
      if (isLevel) pendingLevels -= 1;
      update();
    }
  }

  // After a failure, show what the monitor really reports unless a newer level command has started.
  async function readAgain(error, notice) {
    const id = newest;
    try {
      const reading = await bridge.read();
      if (id !== newest) return;
      accept(reading, { showsLevel: true });
      view.showNotice(notice);
    } catch {
      if (id === newest) disconnect(error);
    }
  }

  function runLevel(command, { isRead = false } = {}) {
    const id = ++newest;
    return track('Syncing…', true, async () => {
      try {
        const result = await command();
        accept(result, { showsLevel: id === newest });
        if (id !== newest) return;
        const mismatch = !isRead && result.requested != null && result.current !== result.requested;
        view.showNotice(mismatch ? `Requested ${result.requested}%, but the monitor reports ${result.current}%.` : extraError);
      } catch (error) {
        if (id !== newest) return;
        if (isRead) disconnect(error);
        else await readAgain(error, `Could not change ${name.toLowerCase()}: ${reason(error)}`);
      }
    });
  }

  function runExtra(command, { busyText: text, action }) {
    return track(text, false, async () => {
      try {
        accept(await command(), { showsLevel: false });
        if (!pendingLevels) view.showNotice('');
      } catch (error) {
        extraError = `Could not ${action}: ${reason(error)}`;
        view.showNotice(extraError);
        // A pending level command will report the real value itself.
        if (!pendingLevels) await readAgain(error, extraError);
      }
    });
  }

  const inputs = bindLevelInputs(elements, {
    steps,
    isEnabled: () => connected,
    onDraft(level) {
      drafting = true;
      view.showLevel(level);
      update();
    },
    onDraftEnd() { drafting = false; },
    onCommit(level) {
      drafting = false;
      view.showLevel(level);
      return runLevel(() => bridge.set(level));
    }
  });

  // Changes made by shortcuts or the system volume. While a level command is pending, its own result is newer.
  bridge.onChanged(result => {
    if (pendingLevels) return;
    accept(result, { showsLevel: true });
    if (!pending) view.showNotice('');
    update();
  });

  return {
    refresh: () => runLevel(bridge.read, { isRead: true }),

    // Run another command on the same feature, such as mute: run(command, { busyText, action: 'mute' }).
    // Its result never moves the slider.
    run: runExtra,

    labelSteps: () => labelStepButtons(elements.stepButtons, steps())
  };
}

if (typeof module !== 'undefined') module.exports = { createLevelControl };

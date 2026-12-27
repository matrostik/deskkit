'use strict';
const { createWindowsHelper } = require('./windows-helper');

/**
 * Blocks the Windows keys through a helper process that runs only while the lock is on.
 *
 * `apply({ enabled, keys, when })` starts, reconfigures or stops it.
 * `status()` is { state, error }, where state is:
 * - off, or starting until the helper answers
 * - armed: on, but waiting for a full-screen app
 * - blocking: the chosen keys do nothing right now
 * - error: the helper kept failing; error is safe to show
 *
 * `options` are the platform, process and timer options of createWindowsHelper.
 */
function createWinKeyLock(options = {}) {
  const helper = createWindowsHelper({
    ...options,
    name: 'Windows key lock',
    script: 'windows-key-lock.ps1',
    states: ['armed', 'blocking']
  });
  return {
    ...helper,
    apply: ({ enabled, keys, when }) => helper.apply(enabled, `CONFIG ${keys} ${when}`)
  };
}

module.exports = { createWinKeyLock };

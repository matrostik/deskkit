'use strict';
const { createWindowsHelper } = require('./windows-helper');

// The helper reads its input in the console's own encoding, so send only ASCII.
function toAsciiJson(value) {
  return JSON.stringify(value).replace(/[\u0080-\uffff]/g, c => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
}

function readDetails({ app, languages }) {
  return {
    app: typeof app === 'string' ? app : '',
    languages: Array.isArray(languages) ? languages : []
  };
}

/**
 * Fixes text typed in the wrong keyboard layout, through a helper process that runs only while this is on.
 * What people type stays in the helper.
 *
 * `apply({ enabled, automatic, pauseFullscreen, hotkey, excludedLanguages, pausedApps })` starts, reconfigures or stops it.
 * `status()` is { state, error, app, languages }, where state is:
 * - off, or starting until the helper answers
 * - active: watching for text in the wrong layout
 * - paused: not fixing automatically, because of `app`, the app in front
 * - blocked (macOS): waiting for DeskKit to be allowed under Accessibility; it starts by itself once allowed
 * - error: the helper kept failing; error is safe to show
 * `languages` are the installed ones, as { tag, name, hasDictionary }. Only active and paused have it and `app`.
 *
 * `options` are the platform, process and timer options of createWindowsHelper.
 */
function createLayoutFix(options = {}) {
  const helper = createWindowsHelper({
    ...options,
    name: 'Layout fix',
    script: 'windows-layout-fix.ps1',
    macProgram: 'mac-layout-fix',
    states: ['active', 'paused', 'blocked'],
    readDetails
  });
  return {
    ...helper,
    apply: ({ enabled, ...config }) => helper.apply(enabled, `CONFIG ${toAsciiJson(config)}`)
  };
}

module.exports = { createLayoutFix };

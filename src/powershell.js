'use strict';
const path = require('node:path');

// An absolute path, so a powershell.exe in the working directory or PATH is never run instead.
function powershellPath(env = process.env) {
  return path.win32.join(env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
}

module.exports = { powershellPath };

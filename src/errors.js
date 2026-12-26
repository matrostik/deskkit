'use strict';

const PS_METHOD_CALL = /Exception calling "[^"]+" with "\d+" argument\(s\):\s*"([^"]+)"/;
const PS_TRACE_TAIL = /\s+(?:At\s+(?:[A-Za-z]:\\|\/|line:\d+)|\+\s+CategoryInfo\b)[\s\S]*$/i;

// Strip PowerShell ErrorRecord wrappers so user-facing notices
// stay concise and never leak local script paths or stack details.
function sanitizeErrorMessage(raw, fallback = 'The display did not respond.') {
  const input = typeof raw === 'string'
    ? raw
    : (raw && typeof raw.message === 'string' ? raw.message : '');
  let text = input.trim();
  if (!text) return fallback;

  const methodMatch = text.match(PS_METHOD_CALL);
  if (methodMatch && methodMatch[1].trim()) {
    text = methodMatch[1].trim();
  } else {
    text = text.replace(PS_TRACE_TAIL, '').trim();
  }

  return text.replace(/\s+/g, ' ').trim() || fallback;
}

module.exports = { sanitizeErrorMessage };

const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { powershellPath } = require('../src/powershell');

// The same keys in each layout, including those that are letters in one and punctuation in another.
const MAPS = {
  en: 'qwertyuiop[]asdfghjkl;\'zxcvbnm,./1',
  he: '/\'קראטוןםפ][שדגכעיחלךף,זסבהנמצתץ.1',
  uk: 'йцукенгшщзхїфівапролджєячсмитьбю.1'
};
const WORDS = {
  en: 'hello keyboard we need to have elm want',
  he: 'שלום מקלדת אם צריך זה עבודה',
  uk: 'привіт будь люди я хочу знає'
};
const convert = (text, from, to) => [...text].map(c => {
  const index = MAPS[from].indexOf(c);
  return index < 0 ? c : MAPS[to][index];
}).join('');

// Each case: the text meant, the language it was meant in, and the layout it was typed in.
const wrongLayout = (meant, language, layout, expected = `${language}|${convert(meant, language, layout)}|${meant}`, options = {}) => ({
  name: options.name || `"${meant}" typed in ${layout}`, layout, typed: convert(meant, language, layout), expected, ...options
});
const asTyped = (name, layout, typed, expected, options = {}) => ({ name, layout, typed, expected, ...options });

const CASES = [
  wrongLayout('hello', 'en', 'he'),
  wrongLayout('hello', 'en', 'uk'),
  wrongLayout('שלום', 'he', 'en'),
  wrongLayout('שלום', 'he', 'uk'),
  wrongLayout('привіт', 'uk', 'en'),
  wrongLayout('привіт', 'uk', 'he'),
  wrongLayout('люди', 'uk', 'en', undefined, { name: 'a letter that is punctuation in the middle of the typed text' }),
  wrongLayout('будь', 'uk', 'en', undefined, { name: 'a leading comma means the rest is not a word, even if it looks like one' }),
  wrongLayout('מקלדת', 'he', 'en', undefined, { name: 'a letter that is punctuation at the end of the typed text' }),
  wrongLayout('привіт.', 'uk', 'en', undefined, { name: 'punctuation around the word is converted with it' }),
  asTyped('capitals are kept', 'en', 'Ghbdsn', 'uk|Ghbdsn|Привіт'),
  asTyped('a word in capitals is looked up in lower case', 'en', 'GHBDSN', 'uk|GHBDSN|ПРИВІТ'),

  asTyped('a correct word is left alone', 'en', 'hello', 'none'),
  asTyped('an unknown word is left alone', 'en', 'kubectl', 'none'),
  wrongLayout('זה', 'he', 'en', 'none', { name: 'a short word alone is left alone' }),
  asTyped('a word with a digit is left alone', 'en', 'ghbdsn1', 'none'),
  asTyped('a word in two other languages is left alone', 'en', 'ghbdsn', 'none', { extra: { he: convert('ghbdsn', 'en', 'he') } }),
  asTyped('an undone word is left alone', 'en', 'ghbdsn', 'none', { ignored: 'ghbdsn' }),
  asTyped('a word converted by hotkey is left alone', 'en', 'ghbdsn', 'none', { mark: 'forced' }),
  asTyped('a word of uncertain length is left alone', 'en', 'ghbdsn', 'none', { mark: 'unknown' }),
  asTyped('a dead key makes the length uncertain', 'en', "pyf'", 'none', { deadKeys: "'" }),
  asTyped('an apostrophe key on an ordinary layout does not', 'en', "pyf'", "uk|pyf'|знає"),
  asTyped('no fix from a language without a dictionary', 'en', 'ghbdsn', 'none', { without: 'en' }),
  asTyped('no fix to a language without a dictionary', 'en', 'ghbdsn', 'none', { without: 'uk' }),

  wrongLayout('we need', 'en', 'he', undefined, { name: 'a short word before it is fixed too' }),
  wrongLayout('to need', 'en', 'he', undefined, { name: 'a word in both languages is fixed if typing began with it' }),
  wrongLayout('to need', 'en', 'he', 'en|מקקג|need', { name: 'a word in both languages is otherwise kept', startsTyping: false }),
  asTyped('an earlier correct word is kept', 'en', 'hello z [jxe', 'uk|z [jxe|я хочу'),
  asTyped('at most three earlier words are fixed', 'en', 'z z z z [jxe', 'uk|z z z [jxe|я я я хочу'),

  asTyped('the hotkey converts any word', 'en', 'src', 'he|src|דרב', { mark: 'convert' }),
  asTyped('the hotkey cannot convert a dead key', 'en', "do'", 'none', { mark: 'convert', deadKeys: "'" })
];

function toHarnessCase({ layout, typed, startsTyping = true, ignored = '', mark = '', deadKeys = '', without, extra = {} }) {
  const tags = [layout, ...Object.keys(MAPS).filter(tag => tag !== layout)];
  return {
    tags, typed, startsTyping, ignored, mark, deadKeys,
    maps: tags.map(tag => MAPS[tag]),
    dictionaries: tags.map(tag => tag === without ? '-' : `${WORDS[tag]} ${extra[tag] || ''}`.trim())
  };
}

// PowerShell takes most of the time to start, so it decides every case in one run.
function runHarness() {
  const input = JSON.stringify(CASES.map(toHarnessCase)).replace(/[\u0080-\uffff]/g, c => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
  const script = path.join(__dirname, 'helpers', 'layout-decider-harness.ps1');
  const result = spawnSync(powershellPath(), ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script], { input, encoding: 'utf8', windowsHide: true });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

test('layout decider', { skip: process.platform !== 'win32' && 'needs Windows PowerShell' }, async t => {
  const results = runHarness();
  assert.equal(results.length, CASES.length);
  for (const [index, { name, expected }] of CASES.entries()) {
    await t.test(name, () => assert.equal(results[index], expected));
  }
});
